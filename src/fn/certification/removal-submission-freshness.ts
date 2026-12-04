import { DomainError } from "@/lib/domain-errors";
import { EMISSION_ENTRIES_CHANGED } from "@/lib/certification/emission-entry-messages";
import { productionSourceManifestsEqual, readProductionSourceManifest } from "@/lib/certification/production-source-manifest";
import type { CertificationSubmissionRow } from "@/data-access/certification";
import type { OrgContext } from "@/lib/auth/server";
import { InterruptedRemovalChangedError } from "@/lib/certification/interrupted-removal-copy";
import { readRemovalSubmissionExternalMutation } from "./removal-submission-failure";
import { SafeError } from "@/lib/errors";
import { payloadHash } from "@/lib/isometric";
import { loadRemovalSubmissionContext } from "@/lib/certification/certify-context-core";
import { retireClaimedRemovalDraftForDrift } from "./production-claim-gate";
import { buildRemovalSubmissionBuild } from "@/lib/certification/removal-submission-build";
import { prepareRemovalSubmission } from "@/lib/certification/removal-submission-prepare";
import { readRemovalEntrySnapshot, removalEntrySetsMatch, type ObservedEntryRevision } from "@/lib/certification/removal-entry-snapshot";

// These blockers do not prove the Removal's data or settings changed. Read
// failures can make other blockers reflect an unread template, and build
// refusals stay retryable just as they do after the claim (#1114).
const RECHECK_FAILURE_BLOCKERS: ReadonlySet<string> = new Set([
  "templateNotFullyRead",
  "noCredentials",
  "noProject",
  "buildRefused",
  "reviewIncomplete",
  "durabilityUnresolved",
]);

/** An incomplete recheck cannot prove drift, even when other blockers accompany it. */
export function hasRemovalRecheckFailure(blockers: readonly { code: string }[]): boolean {
  return blockers.some((blocker) => RECHECK_FAILURE_BLOCKERS.has(blocker.code));
}

/** Refuse before claiming anything; a possibly sent draft must stay intact for deletion. */
export function assertRemovalPreflightBlockers(
  latest: Pick<CertificationSubmissionRow, "status" | "externalId" | "metadata"> | null | undefined,
  blockers: readonly { code: string; message: string }[],
): void {
  if (!blockers.length) return;
  const possiblySentDraft = latest?.status === "draft" &&
    (latest.externalId || readRemovalSubmissionExternalMutation(latest.metadata) !== "none");
  if (possiblySentDraft && !hasRemovalRecheckFailure(blockers)) {
    throw new InterruptedRemovalChangedError();
  }
  throw new SafeError(blockers[0].message);
}

/** Returns the observed member entry fingerprints for callers to pass to the reservation. */
export async function assertClaimedRemovalPayloadFresh(args: {
  orgCtx: OrgContext;
  removalId: string;
  row: CertificationSubmissionRow;
  preserveForReconciliation: boolean;
  liveEntrySelection?: boolean;
}): Promise<ObservedEntryRevision[]> {
  const { orgCtx, removalId, row } = args;
  const retireForDrift = (reason: string, changed: boolean) =>
    retireClaimedRemovalDraftForDrift({
      orgCtx,
      submissionId: row.id,
      expectedLockedAt: row.lockedAt,
      reason,
      preserveForReconciliation: args.preserveForReconciliation,
      changed,
    });
  const freshCtx = await loadRemovalSubmissionContext(orgCtx, removalId, { refreshEnrichment: true, claimedSubmissionId: row.id, liveEntrySelection: args.liveEntrySelection });
  // An unread entry context is a recheck failure, handled by the blocker path below.
  const liveEntrySet = freshCtx.removalEntryContext?.contributions.entrySet;
  if (args.liveEntrySelection && liveEntrySet && !removalEntrySetsMatch(
    readRemovalEntrySnapshot(row).frozenEntrySet,
    liveEntrySet,
  )) {
    await retireForDrift("emissions entry selection changed after reservation", true);
    throw new DomainError("conflict", EMISSION_ENTRIES_CHANGED, { retryable: true });
  }
  const { prepared, blockers } = prepareRemovalSubmission(freshCtx);
  if (blockers.length > 0 || !prepared) {
    const durabilityOnly = blockers.length > 0 && blockers.every(
      (blocker) => blocker.code === "durabilityUnavailable",
    );
    if (durabilityOnly) {
      await retireForDrift(
        "durability measurement-sample gate changed after draft claim",
        true,
      );
      throw new SafeError(
        "Removal template configuration changed while preparing this submission. The draft was retired; reload and submit again.",
      );
    }
    const recheckIncomplete = blockers.length === 0 || hasRemovalRecheckFailure(blockers);
    await retireForDrift("semantic payload rebuild failed after draft claim", !recheckIncomplete);
    throw new SafeError(
      "Removal source data or template configuration changed while preparing this submission. The draft was retired; reload and submit again.",
    );
  }

  let freshBuild: Awaited<ReturnType<typeof buildRemovalSubmissionBuild>>;
  try {
    freshBuild = await buildRemovalSubmissionBuild({
      orgCtx,
      removalId,
      ctx: freshCtx,
      prepared,
    });
  } catch (error) {
    await retireForDrift("semantic payload rebuild failed after draft claim", false);
    throw error;
  }
  const freshHash = payloadHash(freshBuild.semanticPayload);
  const sourcesMatch = productionSourceManifestsEqual(
    readProductionSourceManifest(row.payloadSnapshot),
    readProductionSourceManifest(freshBuild.semanticPayload),
  );
  if (freshHash === row.payloadHash && sourcesMatch) return freshCtx.observedMemberEntries ?? [];

  await retireForDrift(
    `semantic payload drift: snapshot ${String(row.payloadHash)} != current ${freshHash}`,
    true,
  );
  throw new SafeError(
    "Removal source data changed while preparing this submission. The stale draft was retired; reload and submit again.",
  );
}
