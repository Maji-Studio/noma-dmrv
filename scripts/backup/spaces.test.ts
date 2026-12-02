import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HeadObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runSpaces } from "./spaces-commands";

const prefix = "noma-dmrv/postgres/production/";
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
    throw new Error("Unexpected operation");
  });
  try {
    await expect(runSpaces(["upload", file, prefix + "archive.dump"])).rejects.toThrow("size mismatch");
    expect(send).toHaveBeenCalledTimes(2);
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
