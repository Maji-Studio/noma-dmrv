/**
 * Generation of every Source-mirrored evidence ledger for a removal
 * (transport + tier-specific durability), run at submit time before the
 * candidate-document walk so the current ledgers ride into `source_ids` and
 * supersede any prior ones. While the latest submission is a plain draft the
 * ledger core does nothing, because the retry resends its stored snapshot.
 *
 * Each ledger is regenerated from the live submission context and mirrored as a
 * Source. The flow owns a per-removal artifact lock for its list/create/retire
 * sequence and is idempotent on ledger content (an unchanged resubmit is a
 * no-op). Generation and retirement both fail closed: submission must not
 * proceed with a missing or stale generated Source. Each ledger skips itself
 * cleanly when it has nothing to evidence.
 */
import type { OrgContext } from "@/lib/auth/server";
import { SafeError } from "@/lib/errors";
import type { Logger } from "@/lib/log";
import type { RemovalSubmissionContext } from "@/lib/certification/certify-context-core";
import { draftResendsStoredSnapshot } from "@/lib/certification/removal-source-freeze";
import { SUBMISSION_CHANGED_WHILE_PREPARING } from "@/lib/certification/interrupted-removal-copy";
import { DRAFT_RESENDS_SNAPSHOT_REASON } from "./evidence-ledger-core";
import { ensureDurabilityEvidenceLedgerSourceFromContext } from "./durability-evidence-ledger";
import { ensureTransportEvidenceLedgerSourceFromContext } from "./evidence-ledger";

const LEDGERS = [
  { name: "transport", run: ensureTransportEvidenceLedgerSourceFromContext },
  { name: "durability", run: ensureDurabilityEvidenceLedgerSourceFromContext },
] as const;

export async function ensureEvidenceLedgersFromContext(
  orgCtx: OrgContext,
  removalId: string,
  ctx: RemovalSubmissionContext,
  log: Logger,
): Promise<void> {
  for (const ledger of LEDGERS) {
    try {
      const result = await ledger.run(orgCtx, removalId, ctx);
      const statuses = Array.isArray(result) ? result : [result];
      // The core found a plain draft under its lock that this send did not prepare from.
      if (!draftResendsStoredSnapshot(ctx.latestSubmission) &&
        statuses.some(item => item.status === "skipped" && item.reason === DRAFT_RESENDS_SNAPSHOT_REASON)) {
        throw new SafeError(SUBMISSION_CHANGED_WHILE_PREPARING);
      }
      log.info(
        { ledger: ledger.name, ledgerStatuses: statuses.map(item => item.status) },
        "evidence ledger ensured",
      );
    } catch (err) {
      log.warn(
        {
          ledger: ledger.name,
          errorName: err instanceof Error ? err.name : typeof err,
        },
        "evidence ledger generation failed; submission blocked",
      );
      if (err instanceof SafeError) throw err;
      throw new SafeError(
        `Unable to prepare the ${ledger.name} evidence ledger. Submit the Removal again.`,
      );
    }
  }
}
