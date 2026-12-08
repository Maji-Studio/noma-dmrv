import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeTestOrgContext } from "./helpers/test-org";
import type { RemovalSubmissionContext } from "@/lib/certification/certify-context-core";

vi.mock("@/fn/certification/evidence-ledger", () => ({
  ensureTransportEvidenceLedgerSourceFromContext: vi.fn(),
}));
vi.mock("@/fn/certification/durability-evidence-ledger", () => ({
  ensureDurabilityEvidenceLedgerSourceFromContext: vi.fn(),
}));

import { ensureDurabilityEvidenceLedgerSourceFromContext } from "@/fn/certification/durability-evidence-ledger";
import { ensureTransportEvidenceLedgerSourceFromContext } from "@/fn/certification/evidence-ledger";
import { ensureEvidenceLedgersFromContext } from "@/fn/certification/ensure-evidence-ledgers";
import { DRAFT_RESENDS_SNAPSHOT_REASON, EvidenceLedgerRetirementError } from "@/fn/certification/evidence-ledger-core";
import { SafeError } from "@/lib/errors";

const orgCtx = makeTestOrgContext("user-1");
const ctx = { facilityTimezone: "UTC" } as RemovalSubmissionContext;
const log = { info: vi.fn(), warn: vi.fn() };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(ensureTransportEvidenceLedgerSourceFromContext).mockResolvedValue([{
    status: "skipped",
    reason: "no-legs",
  }]);
  vi.mocked(ensureDurabilityEvidenceLedgerSourceFromContext).mockResolvedValue({
    status: "skipped",
    reason: "no-samples",
  });
});

describe("ensureEvidenceLedgersFromContext", () => {
  it("fails closed when an inapplicable ledger cannot be retired", async () => {
    const failure = new EvidenceLedgerRetirementError(
      "durability_evidence_ledger",
      new Error("delete failed"),
    );
    vi.mocked(
      ensureDurabilityEvidenceLedgerSourceFromContext,
    ).mockRejectedValue(failure);

    await expect(
      ensureEvidenceLedgersFromContext(orgCtx, "removal-1", ctx, log as never),
    ).rejects.toBe(failure);
    expect(failure).toBeInstanceOf(SafeError);
    expect(failure.message).toBe(
      "Old certification evidence could not be replaced. Submit the Removal again.",
    );
    expect(log.warn).toHaveBeenCalledOnce();
  });

  // #1775: the ledger core found a plain draft this send did not prepare from.
  it.each([
    { latestSubmission: null, rejects: true },
    { latestSubmission: { status: "draft", externalId: null, metadata: {} }, rejects: false },
  ])("asks for a reload only when the skipped draft is not the one this send read ($latestSubmission)", async ({ latestSubmission, rejects }) => {
    vi.mocked(ensureTransportEvidenceLedgerSourceFromContext).mockResolvedValue([
      { status: "skipped", reason: DRAFT_RESENDS_SNAPSHOT_REASON },
    ]);
    const run = ensureEvidenceLedgersFromContext(orgCtx, "removal-1", { ...ctx, latestSubmission } as RemovalSubmissionContext, log as never);

    if (rejects) await expect(run).rejects.toThrow("Reload and try again.");
    else await expect(run).resolves.toBeUndefined();
  });

  it("fails closed when ordinary ledger generation fails", async () => {
    const failure = new Error("render failed");
    vi.mocked(
      ensureTransportEvidenceLedgerSourceFromContext,
    ).mockRejectedValue(failure);

    await expect(
      ensureEvidenceLedgersFromContext(orgCtx, "removal-1", ctx, log as never),
    ).rejects.toThrow(
      "Unable to prepare the transport evidence ledger. Submit the Removal again.",
    );
    expect(log.warn).toHaveBeenCalledOnce();
    expect(
      ensureDurabilityEvidenceLedgerSourceFromContext,
    ).not.toHaveBeenCalled();
  });
});
