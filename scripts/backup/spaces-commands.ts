import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, rename, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, paginateListObjectsV2,
  PutObjectCommand, S3Client,
} from "@aws-sdk/client-s3";
import { planMirror, type ListedObject } from "./mirror-core";
import { parseDumpTimestamp, planRetention } from "./retention-core";

// Only our own diagnostics may be printed. SDK and filesystem errors can include keys or credentials.
export class BackupError extends Error {}
function required(key: string) {
  const value = process.env[key];
  if (!value?.trim()) throw new BackupError(`Missing ${key}`);
  return value;
}

function store(source = false) {
  const region = required(source ? "STORAGE_REGION" : "DO_BACKUP_SPACE_REGION");
  const endpoint = source ? required("STORAGE_ENDPOINT") : `https://${region}.digitaloceanspaces.com`;
  if (!/^[a-z0-9-]+$/.test(region) || new URL(endpoint).protocol !== "https:") {
    throw new BackupError("Invalid Spaces region or HTTPS endpoint");
  }
  const bucket = required(source ? "STORAGE_BUCKET" : "DO_BACKUP_SPACE_NAME");
  const client = new S3Client({
    region, endpoint, forcePathStyle: false,
    requestChecksumCalculation: "WHEN_REQUIRED",
    credentials: {
      accessKeyId: required(source ? "STORAGE_ACCESS_KEY_ID" : "DO_BACKUP_SPACE_KEY"),
      secretAccessKey: required(source ? "STORAGE_SECRET_ACCESS_KEY" : "DO_BACKUP_SPACE_SECRET"),
    },
  });
  return { client, bucket };
}

type Store = ReturnType<typeof store>;
async function list({ client, bucket }: Store, prefix: string, direct = false) {
  const objects: ListedObject[] = [];
  const pages = paginateListObjectsV2({ client }, {
    Bucket: bucket, Prefix: prefix, Delimiter: direct ? "/" : undefined,
  });
  for await (const page of pages) {
    if (page.IsTruncated && !page.NextContinuationToken) throw new BackupError("Incomplete Spaces listing");
    for (const { Key, Size } of page.Contents ?? []) {
      if (!Key?.startsWith(prefix) || Size === undefined) throw new BackupError("Invalid Spaces listing");
      const key = Key.slice(prefix.length);
      if (key && (!direct || !key.includes("/"))) objects.push({ key, size: Size });
    }
  }
  return objects;
}

async function put(store: Store, key: string, body: Readable, size: number) {
  const location = { Bucket: store.bucket, Key: key };
  try {
    await store.client.send(new PutObjectCommand({
      ...location, Body: body, ContentLength: size,
    }));
    const head = await store.client.send(new HeadObjectCommand(location));
    if (head.ContentLength !== size) throw new BackupError("Uploaded object size mismatch");
  } finally {
    body.destroy();
  }
}

async function get(store: Store, key: string) {
  const result = await store.client.send(new GetObjectCommand({ Bucket: store.bucket, Key: key }));
  if (!(result.Body instanceof Readable) || result.ContentLength === undefined) {
    throw new BackupError("Missing object body or length");
  }
  return { body: result.Body, size: result.ContentLength };
}

async function download(store: Store, key: string, file: string) {
  const dir = await mkdtemp(join(dirname(file), ".download-"));
  const part = join(dir, "archive");
  try {
    const { body, size } = await get(store, key);
    await pipeline(body, createWriteStream(part, { mode: 0o600 }));
    if (!size || (await stat(part)).size !== size) throw new BackupError("Incomplete dump download");
    await rename(part, file);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function mirror(destination: Store, env: string) {
  const source = store(true);
  const prefix = required("STORAGE_PREFIX");
  if (prefix.split("/").some(segment => !segment || segment === "." || segment === "..")) {
    throw new BackupError("Invalid STORAGE_PREFIX");
  }
  const target = `noma-dmrv/uploads/${env}/`;
  const [from, to] = await Promise.all([list(source, prefix + "/"), list(destination, target)]);
  if (from.some(({ key }) => key.split("/").some(segment => segment === "." || segment === ".."))) {
    throw new BackupError("Unsafe source object path");
  }
  const planned = planMirror(from, to);
  let bytes = 0;
  for (const { key, size } of planned) {
    const { body, size: actual } = await get(source, prefix + "/" + key);
    if (actual !== size) {
      body.destroy();
      throw new BackupError("Source object size changed");
    }
    await put(destination, target + key, body, size);
    bytes += size;
  }
  console.log(`Listed ${from.length} source objects. Copied ${planned.length} objects, ${bytes} bytes.`);
}

export async function runSpaces([command, first, second, ...extra]: string[]) {
  const destination = store();
  if (!first || extra.length) throw new BackupError("Invalid Spaces arguments");
  if (command === "upload" && second) {
    const file = await stat(first);
    if (!file.isFile() || !file.size) throw new BackupError("Empty or invalid dump");
    return put(destination, second, createReadStream(first), file.size);
  }
  if (command === "download" && second) return download(destination, first, second);
  if (command === "mirror" && first === "--env" && ["staging", "production"].includes(second)) {
    return mirror(destination, second);
  }
  const match = /^noma-dmrv\/postgres\/(production|staging)\/$/.exec(first);
  if (!match || !["latest", "prune"].includes(command) || (second && !(command === "prune" && second === "--apply"))) {
    throw new BackupError("Invalid command or nightly dump prefix");
  }
  const objects = await list(destination, first, true);
  const names = objects.filter(({ key, size }) =>
    size > 0 && key.startsWith(`noma-${match[1]}-`) && parseDumpTimestamp(key) !== null
  ).map(({ key }) => key);
  if (command === "latest") {
    const newest = names.sort().at(-1);
    if (!newest) throw new BackupError("No valid nightly dump");
    console.log(first + newest);
    return;
  }
  const valid = new Set(names);
  for (const { key } of objects) {
    if (!valid.has(key)) console.log("KEEP", JSON.stringify(key), "unknown, empty or different environment");
  }
  const plan = planRetention(names, new Date());
  for (const { name, reason } of plan.keep) console.log("KEEP", name, reason);
  for (const name of plan.delete) {
    console.log("DELETE", name);
    if (second === "--apply") {
      await destination.client.send(new DeleteObjectCommand({ Bucket: destination.bucket, Key: first + name }));
    }
  }
}
