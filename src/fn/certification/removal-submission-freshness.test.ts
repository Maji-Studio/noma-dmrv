import { SUBMISSION_LOCK_CHANGED_MESSAGE } from "@/lib/certification/submission-lock-message";
import { SafeError } from "@/lib/errors";
import { EMISSION_ENTRIES_CHANGED } from "@/lib/certification/emission-entry-messages";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CertificationSubmissionRow } from "@/data-access/certification";
import type { OrgContext } from "@/lib/auth/server";
import type { ObservedEntryRevision } from "@/lib/certification/removal-entry-snapshot";

vi.mock("@/lib/certification/certify-context-core", () => ({
  loadRemovalSubmissionContext: vi.fn(),
}));
vi.mock("./production-claim-gate", () => ({
  retireClaimedRemovalDraftForDrift: vi.fn(),
}));
vi.mock("@/lib/certification/removal-submission-build", () => ({
  buildRemovalSubmissionBuild: vi.fn(),
}));
vi.mock("@/lib/certification/removal-submission-prepare", () => ({
  prepareRemovalSubmission: vi.fn(),
}));
vi.mock("@/lib/isometric", () => ({
  payloadHash: (payload: { hash: string }) => payload.hash,
}));

import { loadRemovalSubmissionContext } from "@/lib/certification/certify-context-core";
import { retireClaimedRemovalDraftForDrift } from "./production-claim-gate";
import { buildRemovalSubmissionBuild } from "@/lib/certification/removal-submission-build";
import { assertClaimedRemovalPayloadFresh } from "./removal-submission-freshness";
import {
  prepareRemovalSubmission,
  type PreparedRemovalSubmission,
} from "@/lib/certification/removal-submission-prepare";

const ORG_CTX = {
  userId: "user-1",
  organizationId: "org-1",
  orgRole: "admin",
  isPlatformAdmin: false,
} as OrgContext;
const ROW = {
  id: "sub-1", lockedAt: new Date("2026-10-15T10:00:00Z"), payloadHash: "hash-claimed",
} as CertificationSubmissionRow;
const PREPARED = { externalProjectId: "prj-1" } as PreparedRemovalSubmission;

function assertFresh(liveEntrySelection?: boolean) {
  return assertClaimedRemovalPayloadFresh({
    orgCtx: ORG_CTX,
    removalId: "rem-1",
    row: ROW,
    preserveForReconciliation: false,
    liveEntrySelection,
  });
}

function retiredReason() {
  return vi.mocked(retireClaimedRemovalDraftForDrift).mock.calls[0]?.[0].reason;
}

/** Whether the retire call claimed a proven change, which a possibly sent draft turns into Delete Removal (#1114). */
function retiredAsChanged() {
  return vi.mocked(retireClaimedRemovalDraftForDrift).mock.calls[0]?.[0].changed;
}

describe("assertClaimedRemovalPayloadFresh", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(loadRemovalSubmissionContext).mockResolvedValue({} as never);
  });

  it("passes when the rebuilt payload matches the claimed draft", async () => {
    vi.mocked(prepareRemovalSubmission).mockReturnValue({
      prepared: PREPARED,
      blockers: [],
    });
    vi.mocked(buildRemovalSubmissionBuild).mockResolvedValue({
      semanticPayload: { hash: "hash-claimed" },
    } as never);

    const observedMemberEntries: ObservedEntryRevision[] = [{
      entryId: "unselected-member-entry", contentRevision: 2, version: 3, heldForRemovalId: null,
    }];
    vi.mocked(loadRemovalSubmissionContext).mockResolvedValue({ observedMemberEntries } as never);
    await expect(assertFresh()).resolves.toEqual(observedMemberEntries);
    expect(buildRemovalSubmissionBuild).toHaveBeenCalledWith(
      expect.objectContaining({ prepared: PREPARED }),
    );
    expect(retireClaimedRemovalDraftForDrift).not.toHaveBeenCalled();
    expect(loadRemovalSubmissionContext).toHaveBeenCalledWith(ORG_CTX, "rem-1", { refreshEnrichment: true, claimedSubmissionId: ROW.id, liveEntrySelection: undefined });
  });

  it.each([false, true])("retires an equal-number payload when failed source identities drift (live selection %s)", async liveEntrySelection => {
    vi.mocked(prepareRemovalSubmission).mockReturnValue({ prepared: PREPARED, blockers: [] });
    vi.mocked(buildRemovalSubmissionBuild).mockResolvedValue({ semanticPayload: {
      hash: "hash-claimed", productionSourceManifest: { version: 1, failedContributors: [{
        runId: "failed-new", version: 1, facilityId: "facility", endDay: "2026-03-01",
        feedstockTypeId: "type", feedstockIds: ["stock"], creditBatchId: "batch",
        creditBatchCode: "CB-1", kind: "failed", unresolvedReason: null,
      }], countedTransportFeedstockIds: ["stock"] },
    } } as never);
    await expect(assertFresh(liveEntrySelection)).rejects.toThrow(/Removal source data changed/);
    expect(retiredAsChanged()).toBe(true);
    expect(retireClaimedRemovalDraftForDrift).toHaveBeenCalledWith(expect.objectContaining({
      submissionId: ROW.id, expectedLockedAt: ROW.lockedAt,
    }));
  });

  it("reports a newly eligible entry even when preparation would block on template line review", async () => {
    vi.mocked(loadRemovalSubmissionContext).mockResolvedValue({
      removalEntryContext: { contributions: { entrySet: [{ entryId: "new", contentRevision: 1 }] } },
    } as never);
    vi.mocked(prepareRemovalSubmission).mockReturnValue({
      prepared: null, blockers: [{ code: "templateLinesNeedReview", message: "Review template lines" }],
    });

    await expect(assertFresh(true)).rejects.toMatchObject({ code: "conflict", message: EMISSION_ENTRIES_CHANGED, retryable: true });
    expect(retiredAsChanged()).toBe(true);
    expect(prepareRemovalSubmission).not.toHaveBeenCalled();
    expect(buildRemovalSubmissionBuild).not.toHaveBeenCalled();
  });

  it("propagates a lost lease during drift retirement", async () => {
    vi.mocked(prepareRemovalSubmission).mockReturnValue({
      prepared: null, blockers: [{ code: "durabilityUnavailable", message: "unavailable" }],
    });
    const lockChanged = new SafeError(SUBMISSION_LOCK_CHANGED_MESSAGE);
    vi.mocked(retireClaimedRemovalDraftForDrift).mockRejectedValueOnce(lockChanged);
    await expect(assertFresh()).rejects.toBe(lockChanged);
  });

  it("retires the draft when the template stopped being a REMOVAL template", async () => {
    vi.mocked(prepareRemovalSubmission).mockReturnValue({
      prepared: PREPARED,
      blockers: [{ code: "notRemovalTemplate", message: "not a removal template" }],
    });

    await expect(assertFresh()).rejects.toThrow(
      /template configuration changed while preparing this submission/,
    );
    expect(retiredReason()).toBe(
      "semantic payload rebuild failed after draft claim",
    );
    expect(retiredAsChanged()).toBe(true);
    expect(buildRemovalSubmissionBuild).not.toHaveBeenCalled();
  });

  it("does not call a template that could not be read a change (#1114)", async () => {
    vi.mocked(prepareRemovalSubmission).mockReturnValue({
      prepared: null,
      // An unread template also yields derived blockers; together they prove nothing.
      blockers: [
        { code: "templateNotFullyRead", message: "not fully read" },
        { code: "templateLinesNeedReview", message: "lines to decide" },
      ],
    });

    await expect(assertFresh()).rejects.toThrow();
    expect(retiredAsChanged()).toBe(false);
  });

  it("names the durability gate when it is the only change", async () => {
    vi.mocked(prepareRemovalSubmission).mockReturnValue({
      prepared: PREPARED,
      blockers: [{ code: "durabilityUnavailable", message: "unavailable" }],
    });

    await expect(assertFresh()).rejects.toThrow(
      "Removal template configuration changed while preparing this submission. The draft was retired; reload and submit again.",
    );
    expect(retiredReason()).toBe(
      "durability measurement-sample gate changed after draft claim",
    );
  });

  it("retires the draft and rethrows when the rebuild fails", async () => {
    vi.mocked(prepareRemovalSubmission).mockReturnValue({
      prepared: PREPARED,
      blockers: [],
    });
    vi.mocked(buildRemovalSubmissionBuild).mockRejectedValue(
      new Error("lineage broke"),
    );

    await expect(assertFresh()).rejects.toThrow("lineage broke");
    expect(retiredAsChanged()).toBe(false);
    expect(retiredReason()).toBe(
      "semantic payload rebuild failed after draft claim",
    );
  });

  it("retires the draft when the rebuilt payload drifted", async () => {
    vi.mocked(prepareRemovalSubmission).mockReturnValue({
      prepared: PREPARED,
      blockers: [],
    });
    vi.mocked(buildRemovalSubmissionBuild).mockResolvedValue({
      semanticPayload: { hash: "hash-current" },
    } as never);

    await expect(assertFresh()).rejects.toThrow(
      /Removal source data changed while preparing this submission/,
    );
    expect(retiredReason()).toBe(
      "semantic payload drift: snapshot hash-claimed != current hash-current",
    );
    expect(retiredAsChanged()).toBe(true);
  });
});
