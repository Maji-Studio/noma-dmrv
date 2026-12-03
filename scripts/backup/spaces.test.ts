import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runSpaces } from "./spaces-commands";

const prefix = "noma-dmrv/postgres/production/";
const DUMP = "noma-production-20261203-011700.dump";
beforeEach(() => {
  for (const field of ["KEY", "SECRET", "NAME", "REGION"]) vi.stubEnv("DO_BACKUP_SPACE_" + field, "test");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("rejects the upload when the destination length differs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "spaces-test-"));
  const file = join(dir, "archive.dump");
  writeFileSync(file, "archive");
  const send = vi.spyOn(S3Client.prototype, "send").mockImplementation(async command => {
    if (command instanceof PutObjectCommand) {
      expect(command.input.ContentLength).toBe(7);
      for await (const chunk of command.input.Body as NodeJS.ReadableStream) expect(chunk.length).toBe(7);
      return {};
    }
    if (command instanceof HeadObjectCommand) return { ContentLength: 1 };
    if (command instanceof DeleteObjectCommand) {
      expect(command.input.Key).toBe(prefix + DUMP);
      return {};
    }
    throw new Error("Unexpected operation");
  });
  try {
    await expect(runSpaces(["upload", file, prefix + DUMP])).rejects.toThrow("size mismatch");
    // The rejected object is removed so latest and prune never pick it.
    expect(send).toHaveBeenCalledTimes(3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("says so when a rejected upload cannot be removed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "spaces-test-"));
  const file = join(dir, "archive.dump");
  writeFileSync(file, "archive");
  vi.spyOn(S3Client.prototype, "send").mockImplementation(async command => {
    if (command instanceof PutObjectCommand) {
      await Readable.from(command.input.Body as NodeJS.ReadableStream).toArray();
      return {};
    }
    if (command instanceof HeadObjectCommand) return { ContentLength: 1 };
    if (command instanceof DeleteObjectCommand) throw new Error("denied");
    throw new Error("Unexpected operation");
  });
  try {
    await expect(runSpaces(["upload", file, prefix + DUMP])).rejects.toThrow("removing it failed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("uses every listing page and ignores empty, nested and wrong-environment archives", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const send = vi.spyOn(S3Client.prototype, "send").mockImplementation(async command => {
    if (!(command instanceof ListObjectsV2Command)) throw new Error("Unexpected operation");
    expect(command.input.Delimiter).toBe("/");
    const first = !command.input.ContinuationToken;
    return {
      Contents: (first ? ["noma-production-20250601-000000.dump"] : [
        "noma-production-20250602-000000.dump", "noma-staging-20250603-000000.dump",
        "pre-reset/noma-production-20250604-000000.dump", "noma-production-20250605-000000.dump",
      ]).map(key => ({ Key: prefix + key, Size: key.includes("0605") ? 0 : 42 })),
      IsTruncated: first, NextContinuationToken: first ? "page2" : undefined,
    };
  });
  await runSpaces(["latest", prefix]);
  expect(log).toHaveBeenCalledWith(prefix + "noma-production-20250602-000000.dump");
  await runSpaces(["prune", prefix]);
  expect(send).toHaveBeenCalledTimes(4);
  await expect(runSpaces(["prune", prefix + "pre-reset/", "--apply"])).rejects.toThrow("Invalid");
  expect(send).toHaveBeenCalledTimes(4);
});

it("mirrors only missing uploads and keeps their content type and metadata", async () => {
  for (const [key, value] of Object.entries({
    STORAGE_REGION: "fra1", STORAGE_ENDPOINT: "https://fra1.digitaloceanspaces.com", STORAGE_BUCKET: "app",
    STORAGE_PREFIX: "noma-dmrv/staging", STORAGE_ACCESS_KEY_ID: "id", STORAGE_SECRET_ACCESS_KEY: "secret",
  })) vi.stubEnv(key, value);
  vi.spyOn(console, "log").mockImplementation(() => {});
  const puts: PutObjectCommand["input"][] = [];
  vi.spyOn(S3Client.prototype, "send").mockImplementation(async command => {
    if (command instanceof ListObjectsV2Command) {
      const source = command.input.Bucket === "app";
      const keys = source ? ["org/o/report.pdf", "org/o/photo.jpg"] : ["org/o/photo.jpg"];
      const base = source ? "noma-dmrv/staging/" : "noma-dmrv/uploads/staging/";
      return { Contents: keys.map(key => ({ Key: base + key, Size: 3 })), IsTruncated: false };
    }
    if (command instanceof GetObjectCommand) {
      expect(command.input.Key).toBe("noma-dmrv/staging/org/o/report.pdf");
      return { Body: Readable.from([Buffer.from("pdf")]), ContentLength: 3,
        ContentType: "application/pdf", Metadata: { sha256: "abc" } };
    }
    if (command instanceof PutObjectCommand) {
      puts.push(command.input);
      await Readable.from(command.input.Body as NodeJS.ReadableStream).toArray();
      return {};
    }
    if (command instanceof HeadObjectCommand) return { ContentLength: 3, ContentType: "application/pdf" };
    throw new Error("Unexpected operation");
  });
  await runSpaces(["mirror", "--env", "staging"]);
  expect(puts).toHaveLength(1);
  expect(puts[0]).toMatchObject({
    Key: "noma-dmrv/uploads/staging/org/o/report.pdf", ContentType: "application/pdf", Metadata: { sha256: "abc" },
  });
});

it("skips an upload deleted between listing and copying and copies the rest", async () => {
  for (const [key, value] of Object.entries({
    STORAGE_REGION: "fra1", STORAGE_ENDPOINT: "https://fra1.digitaloceanspaces.com", STORAGE_BUCKET: "app",
    STORAGE_PREFIX: "noma-dmrv/staging", STORAGE_ACCESS_KEY_ID: "id", STORAGE_SECRET_ACCESS_KEY: "secret",
  })) vi.stubEnv(key, value);
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const puts: string[] = [];
  vi.spyOn(S3Client.prototype, "send").mockImplementation(async command => {
    if (command instanceof ListObjectsV2Command) {
      const source = command.input.Bucket === "app";
      return { Contents: source ? ["org/o/gone.pdf", "org/o/kept.pdf"].map(key => ({ Key: "noma-dmrv/staging/" + key, Size: 3 })) : [],
        IsTruncated: false };
    }
    if (command instanceof GetObjectCommand) {
      if (command.input.Key?.endsWith("gone.pdf")) throw Object.assign(new Error("missing"), { name: "NoSuchKey" });
      return { Body: Readable.from([Buffer.from("pdf")]), ContentLength: 3, ContentType: "application/pdf" };
    }
    if (command instanceof PutObjectCommand) {
      puts.push(command.input.Key!);
      await Readable.from(command.input.Body as NodeJS.ReadableStream).toArray();
      return {};
    }
    if (command instanceof HeadObjectCommand) return { ContentLength: 3, ContentType: "application/pdf" };
    throw new Error("Unexpected operation");
  });
  await runSpaces(["mirror", "--env", "staging"]);
  expect(puts).toEqual(["noma-dmrv/uploads/staging/org/o/kept.pdf"]);
  expect(log).toHaveBeenCalledWith(expect.stringContaining("1 were deleted before they could be copied"));
});

it("refuses to mirror when the app prefix overlaps the backup folder in the same Space", async () => {
  const send = vi.spyOn(S3Client.prototype, "send").mockImplementation(async () => {
    throw new Error("Unexpected operation");
  });
  for (const appPrefix of ["noma-dmrv", "noma-dmrv/uploads/production"]) {
    for (const [key, value] of Object.entries({
      STORAGE_REGION: "fra1", STORAGE_ENDPOINT: "https://fra1.digitaloceanspaces.com", STORAGE_BUCKET: "test",
      STORAGE_PREFIX: appPrefix, STORAGE_ACCESS_KEY_ID: "id", STORAGE_SECRET_ACCESS_KEY: "secret",
    })) vi.stubEnv(key, value);
    await expect(runSpaces(["mirror", "--env", "production"])).rejects.toThrow("overlaps the backup folder");
  }
  expect(send).not.toHaveBeenCalled();
});

it("uploads only to dump names, never to another key in a shared Space", async () => {
  const send = vi.spyOn(S3Client.prototype, "send");
  for (const key of ["noma-dmrv/staging/org/o/report.pdf", prefix + "archive.dump", "noma-dmrv/postgres/staging/noma-production-20261203-011700.dump"]) {
    await expect(runSpaces(["upload", "/nonexistent", key])).rejects.toThrow("not a dump name");
  }
  expect(send).not.toHaveBeenCalled();
});
