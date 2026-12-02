import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { CLI_OPERATION_DEADLINE_MS } from "@/config/operations";
import { cliOrgContextStore } from "@/lib/auth/cli-org-context-store";
import type { OrgContext } from "@/lib/auth/server";
import { DomainError } from "@/lib/domain-errors";
import { cascadeChanged } from "@/lib/party-domain-errors";
import type { Operation } from "./runner";
const run = vi.hoisted(() => vi.fn());
vi.mock("./runner", () => ({ runOperation: run }));
import { runWithCascadePreview } from "./cascade-preview";
const ctx = { organizationId: "org" } as OrgContext;
const cascade = { orders: [{ id: "order", code: "ORD-0001", facilityId: "f1" }], cascadeFingerprint: "fresh" };
const operation: Operation<z.ZodType, { cascade: typeof cascade }> = { id: "delete_customer", input: z.object({}), supportsDryRun: true, execute: vi.fn() };
beforeEach(() => run.mockReset());
afterEach(() => vi.restoreAllMocks());
it("returns a fresh dry run without a key, audit or stale fingerprint, preserving the issue", async () => {
  run.mockRejectedValueOnce(cascadeChanged()).mockResolvedValueOnce({ data: { cascade } });
  await expect(runWithCascadePreview(operation, ctx, { customerId: "customer", cascadeFingerprint: "old" }, {
    idempotency: { credentialId: "credential", key: "key" },
  })).rejects.toMatchObject({ code: "cascade_changed", issues: [{ path: ["cascadeFingerprint"] }], preview: cascade });
  expect(run.mock.calls[1][2]).toEqual({ customerId: "customer" });
  expect(run.mock.calls[1][3]).toEqual({ pool: undefined, dryRun: true, deadlineMs: expect.any(Number) });
});
it("omits the preview if the fallback fails", async () => {
  const error = cascadeChanged();
  run.mockRejectedValueOnce(error).mockRejectedValueOnce(new Error("failed"));
  await expect(runWithCascadePreview(operation, ctx, {})).rejects.toBe(error);
  expect(error).not.toHaveProperty("preview");
});
it("does not preview a successful replay", async () => {
  const result = { replayed: true, data: { cascade } };
  run.mockResolvedValueOnce(result);
  expect(await runWithCascadePreview(operation, ctx, {})).toBe(result);
  expect(run).toHaveBeenCalledTimes(1);
});
it("does not rerun a version refusal", async () => {
  const error = new DomainError("stale_version", "Stale version");
  run.mockRejectedValueOnce(error);
  await expect(runWithCascadePreview(operation, ctx, {})).rejects.toBe(error);
  expect(run).toHaveBeenCalledTimes(1);
});
it("does not extend an expired deadline", async () => {
  const error = cascadeChanged();
  run.mockRejectedValueOnce(error);
  await expect(runWithCascadePreview(operation, ctx, {}, { deadlineMs: 0 })).rejects.toBe(error);
  expect(run).toHaveBeenCalledTimes(1);
});
it("previews with the remaining CLI budget inside the CLI org context", async () => {
  const elapsedMs = 11_000;
  const start = Date.now();
  const now = vi.spyOn(Date, "now").mockReturnValue(start);
  run.mockImplementationOnce(async () => {
    now.mockReturnValue(start + elapsedMs);
    throw cascadeChanged();
  }).mockResolvedValueOnce({ data: { cascade } });
  await expect(cliOrgContextStore.run(ctx, () => runWithCascadePreview(operation, ctx, {}))).rejects.toMatchObject({ preview: cascade });
  expect(run.mock.calls[1][3]).toMatchObject({ deadlineMs: CLI_OPERATION_DEADLINE_MS - elapsedMs });
});
