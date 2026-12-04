/**
 * Transport evidence-ledger generation, storage, and Source mirroring.
 *
 * One ledger per transport component line (feedstock, each delivery vehicle
 * line, sample) that counts trips for the Removal. Each model is hashed and
 * handed to `ensureComponentLedgerSources`, which reuses, renders, stores,
 * mirrors and retires per (Removal, component) and retires ledgers of
 * components that no longer count trips, including legacy combined ledgers.
 *
 * Server-internal core (no "use server": it takes an explicit `orgCtx` and is
 * called from the submit pipeline, which already resolved the caller). Each
 * Source binds only to its own component's mass-distance input.
 */
import { transportLedgerModels, stableLedgerContentHash } from "@/lib/certification/evidence-ledger-models";
import { readRemovalCandidateSources } from "@/lib/certification/removal-snapshot-readers";
import { getActiveOrganization } from "@/data-access/organizations";
import { SafeError } from "@/lib/errors";
import { getFacilityById } from "@/data-access/facilities";
import type { OrgContext } from "@/lib/auth/server";
import { renderEvidenceLedgerPdf } from "@/lib/certification/evidence-ledger/pdf";
import {
  TRANSPORT_EVIDENCE_LEDGER_KIND,
  type TransportEvidenceLedgerDocMetadata,
} from "@/lib/certification/evidence-ledger/types";
import { logger } from "@/lib/log";
import {
  type RemovalSubmissionContext,
} from "@/lib/certification/certify-context-core";
import {
  ensureComponentLedgerSources,
  type EnsureLedgerResult,
} from "./evidence-ledger-core";

export type { EnsureLedgerResult } from "./evidence-ledger-core";

/** Generate the current component ledgers and retire obsolete Removal evidence. */
export async function ensureTransportEvidenceLedgerSourceFromContext(
  orgCtx: OrgContext,
  removalId: string,
  ctx: RemovalSubmissionContext,
): Promise<EnsureLedgerResult[]> {
  const log = logger.child({ op: "removal:evidence-ledger", removalId });

  if (!ctx.mapping) {
    // No Isometric project linked → nothing to mirror into.
    return [{ status: "skipped", reason: "no-mapping" }];
  }
  if (ctx.memberBatches.length === 0) {
    // No credit batch to attach the document to.
    return [{ status: "skipped", reason: "no-batches" }];
  }
  if (ctx.latestSubmission?.status === "draft" && readRemovalCandidateSources(ctx.latestSubmission).some(
    ({ binding }) => binding?.nomaRole === TRANSPORT_EVIDENCE_LEDGER_KIND && !binding.transportComponentId,
  )) {
    // Resuming must retain the Source IDs frozen by the original attempt.
    return [{ status: "skipped", reason: "legacy-draft" }];
  }

  const [facility, organization] = await Promise.all([
    getFacilityById(orgCtx, ctx.facilityId),
    getActiveOrganization(orgCtx),
  ]);
  if (!organization) throw new SafeError("Organization not found.");
  const ledgers = transportLedgerModels(ctx, facility?.name ?? null, new Date().toISOString(), organization.name);
  const set = { kind: TRANSPORT_EVIDENCE_LEDGER_KIND, removalId, log } as const;
  return ensureComponentLedgerSources(orgCtx, set, ledgers.map(({ component, groupKey, model }) => {
    const metadata: TransportEvidenceLedgerDocMetadata = {
      kind: set.kind, removalId, componentId: component.id, groupKey, contentHash: stableLedgerContentHash({ ...model, groupKey }),
    };
    const slug = component.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || component.id;
    return {
      ...set,
      componentId: component.id,
      facilityId: ctx.facilityId,
      attachBatchId: ctx.memberBatches[0].id,
      contentHash: metadata.contentHash,
      isEmpty: false,
      emptyReason: "no-legs",
      storageKeyPrefix: "transport-evidence",
      fileName: `transport-evidence-ledger-${model.memberBatchCodes ?? removalId}-${slug}.pdf`,
      buildMetadata: () => ({ ...metadata }),
      render: () => renderEvidenceLedgerPdf(model),
    };
  }));
}
