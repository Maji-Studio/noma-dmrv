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

const BACKUP_ROOTS = ["noma-dmrv/postgres/", "noma-dmrv/uploads/"];
const DUMP_KEY = /^noma-dmrv\/postgres\/(production|staging)\/(pre-reset\/)?noma-\1-\d{8}-\d{6}\.dump$/;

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

// Object headers the app relies on when it serves a document (MIME checks on
// restored evidence). A recovery copy must carry them back unchanged.
interface ObjectHeaders {
  ContentType?: string;
  ContentDisposition?: string;
  CacheControl?: string;
  Metadata?: Record<string, string>;
}

async function put(store: Store, key: string, body: Readable, size: number, headers: ObjectHeaders = {}) {
  const location = { Bucket: store.bucket, Key: key };
  try {
    await store.client.send(new PutObjectCommand({
      ...location, ...headers, Body: body, ContentLength: size,
    }));
    const head = await store.client.send(new HeadObjectCommand(location));
    const problem = head.ContentLength !== size ? "size" :
      headers.ContentType && head.ContentType !== headers.ContentType ? "content type" : null;
    if (problem) {
      // Remove the rejected object so latest and prune never treat it as a
      // restore point. If removal fails too, the run still fails loudly.
      const removed = await store.client.send(new DeleteObjectCommand(location)).then(() => true, () => false);
      // Dump keys are generated names, safe to print; file keys may name people.
      const where = key.startsWith("noma-dmrv/postgres/") ? `delete ${key} by hand`
        : "find the rejected copy in the backup Space before deleting anything";
      throw new BackupError(removed ? `Uploaded object ${problem} mismatch; the rejected object was removed`
        : `Uploaded object ${problem} mismatch and removing it failed: ${where}`);
    }
  } finally {
    body.destroy();
  }
}

async function get(store: Store, key: string) {
  const result = await store.client.send(new GetObjectCommand({ Bucket: store.bucket, Key: key }));
  if (!(result.Body instanceof Readable) || result.ContentLength === undefined) {
    throw new BackupError("Missing object body or length");
  }
  const headers: ObjectHeaders = {
    ContentType: result.ContentType,
    ContentDisposition: result.ContentDisposition,
    CacheControl: result.CacheControl,
    Metadata: result.Metadata && Object.keys(result.Metadata).length ? result.Metadata : undefined,
  };
  return { body: result.Body, size: result.ContentLength, headers };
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
  // Backups may share the app's bucket. A source prefix that contains the
  // backup folder, or sits inside it, would copy backups into themselves.
  const sourceRoot = prefix + "/";
  if (source.bucket === destination.bucket && BACKUP_ROOTS.some(root =>
    sourceRoot.startsWith(root) || root.startsWith(sourceRoot))) {
    throw new BackupError("STORAGE_PREFIX overlaps the backup folder in the same Space");
  }
  const [from, to] = await Promise.all([list(source, prefix + "/"), list(destination, target)]);
  if (from.some(({ key }) => key.split("/").some(segment => segment === "." || segment === ".."))) {
    throw new BackupError("Unsafe source object path");
  }
  const planned = planMirror(from, to);
  let bytes = 0;
  let vanished = 0;
  for (const { key, size } of planned) {
    let object: Awaited<ReturnType<typeof get>>;
    try {
      object = await get(source, prefix + "/" + key);
    } catch (error) {
      // Deleted in the app between listing and copying: nothing to back up.
      if (error instanceof Error && error.name === "NoSuchKey") { vanished++; continue; }
      throw error;
    }
    const { body, size: actual, headers } = object;
    if (actual !== size) {
      body.destroy();
      throw new BackupError("Source object size changed");
    }
    await put(destination, target + key, body, size, headers);
    bytes += size;
  }
  console.log(`Listed ${from.length} source objects. Copied ${planned.length - vanished} objects, ${bytes} bytes.` +
    (vanished ? ` ${vanished} were deleted before they could be copied.` : ""));
}

export async function runSpaces([command, first, second, ...extra]: string[]) {
  const destination = store();
  if (!first || extra.length) throw new BackupError("Invalid Spaces arguments");
  if (command === "upload" && second) {
    // The backup Space may hold the app's files too: only dump names are writable.
    if (!DUMP_KEY.test(second)) throw new BackupError("Upload key is not a dump name");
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
  // Names outside the dump pattern are kept and only counted: a hand-placed
  // file name could identify a person, and these logs are public to the repo.
  const others = objects.length - names.length;
  if (others) console.log(`KEEP ${others} other object(s): unknown name, empty or different environment`);
  const plan = planRetention(names, new Date());
  for (const { name, reason } of plan.keep) console.log("KEEP", name, reason);
  for (const name of plan.delete) {
    console.log("DELETE", name);
    if (second === "--apply") {
      await destination.client.send(new DeleteObjectCommand({ Bucket: destination.bucket, Key: first + name }));
    }
  }
}
