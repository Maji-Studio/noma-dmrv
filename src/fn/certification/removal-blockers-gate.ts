import { batchHealthFixLinkFor } from "@/lib/certification/batch-health-links";
import { getProductionBatchRegistryInputs } from "@/data-access/certifier-production-batches";
import { getCreditBatchUndeletableRemovalCodes } from "@/data-access/credit-batch-removal-holders";
import { getCreditBatchProductionSpanIssue } from "@/lib/credit-batch-production-span";
import type { OrgContext } from "@/lib/auth/server";
import { SafeError } from "@/lib/errors";
import { describeFeedstockTypeMappingGap } from "@/lib/certification/feedstock-type-mapping";
import { legacyBlocker, type RemovalBlocker } from "@/lib/certification/removal-blockers";
import { REMOVAL_TEMPLATE_BLOCKERS, removalTemplateBlockerDestination, type RemovalTemplateBlockerCode } from "@/lib/certification/removal-template-blockers";
import { durabilityConfigurationBlockers } from "@/lib/certification/submission-readiness";
import { removalTemplateTierCompatibilityBlocker } from "@/lib/certification/removal-template-tier";
import type { RemovalSubmissionContext } from "@/lib/certification/certify-context-types";
import { prepareRemovalSubmission, REMOVAL_PREPARATION_BLOCKERS, type RemovalPreparationBlocker } from "@/lib/certification/removal-submission-prepare";
import { assertEntityReadinessGapsResolved, buildRemovalSubmissionBuild, SubmissionLineageError } from "@/lib/certification/removal-submission-build";

function preparationBlocker(blocker: RemovalPreparationBlocker): RemovalBlocker {
  if (blocker.code === "noTemplate") {
    return { code: "unpinnedTemplate", message: blocker.message, fixTarget: "templateSetup" };
  }
  if (Object.hasOwn(REMOVAL_TEMPLATE_BLOCKERS, blocker.code)) {
    const code = blocker.code as RemovalTemplateBlockerCode;
    return { ...blocker, code, fixTarget: removalTemplateBlockerDestination(code) };
  }
  return legacyBlocker(blocker.message);
}

/** Pure over loaded facts. The prefix ends at submit's user-confirmation boundary. */
export function collectContextRemovalBlockers(
  ctx: RemovalSubmissionContext,
  options: { beforeConfirmation?: boolean } = {},
): RemovalBlocker[] {
  const blockers: RemovalBlocker[] = ctx.removalEntryContext ? [
    ...ctx.removalEntryContext.contributions.blockers,
    ...Object.entries(ctx.emissionLinesByBatchId && Object.keys(ctx.emissionLinesByBatchId).length ? ctx.emissionLinesByBatchId : { "": ctx.emissionLines ?? [] }).flatMap(([creditBatchId, lines]) => lines.flatMap((line) => line.blocker ? [{ ...line.blocker, creditBatchId }] : [])),
  ].filter((blocker, index, all) => all.findIndex((other) => other.code === blocker.code && other.creditBatchId === blocker.creditBatchId && other.lineRef?.componentId === blocker.lineRef?.componentId) === index) : [];
  // Submit checks these before recovery. Review needs the same connection refusal.
  const preparation = prepareRemovalSubmission(ctx);
  if (!ctx.mapping || !ctx.hasOrgCredentials) return preparation.blockers.map(preparationBlocker);
  if (ctx.feedstockTypeMappingGaps.length) {
    blockers.push({ code: "feedstockTypeMapping", message: ctx.feedstockTypeMappingGaps.map(describeFeedstockTypeMappingGap).join(" "), fixTarget: "feedstockTypes" });
  }
  try {
    assertEntityReadinessGapsResolved(ctx.entityReadinessGaps);
  } catch (error) {
    if (!(error instanceof SafeError)) throw error;
    const targets = new Set(ctx.entityReadinessIssues?.map((issue) => issue.fixTarget));
    blockers.push({ code: ctx.entityReadinessGaps === undefined ? "reviewIncomplete" : "entityReadiness", message: error.message, fixTarget: targets.size === 1 ? [...targets][0] : null });
  }
  const { prepared } = preparation;
  if (!prepared) {
    blockers.push(...(preparation.blockers.length ? preparation.blockers.map(preparationBlocker) : [legacyBlocker(REMOVAL_PREPARATION_BLOCKERS.noTemplate, "templateSetup")]));
  } else {
    blockers.push(...preparation.blockers.filter((blocker) => blocker.code !== "durabilityUnavailable").map(preparationBlocker));
    const tierBlocker = removalTemplateTierCompatibilityBlocker(ctx, prepared.removalTemplate);
    if (tierBlocker) blockers.push({ code: "durabilityTier", message: tierBlocker, fixTarget: "templateSetup" });
    blockers.push(...preparation.blockers.filter((blocker) => blocker.code === "durabilityUnavailable").map(preparationBlocker));
    if (prepared.hasDurabilityComponents) {
      blockers.push(...durabilityConfigurationBlockers(ctx.batchesWithSamples).map((message) => ({ code: "durabilityConfiguration" as const, message, fixTarget: "batchDetails" as const })));
    }
  }
  if (options.beforeConfirmation) return blockers;
  if (!ctx.memberBatches.length) blockers.push(legacyBlocker("This Removal has no credit batches.", "batchDetails"));
  if (!ctx.batchesWithSamples[0]?.durabilityOption) blockers.push({ code: "durabilityUnresolved", message: "Facility durability tier could not be resolved. Reload and retry.", fixTarget: "certificationTemplates" });
  return blockers;
}

/** No mutation: the build gets an explicit empty Source set and is discarded. */
export async function evaluateRemovalBlockers(args: {
  orgCtx: OrgContext;
  removalId: string;
  ctx: RemovalSubmissionContext;
}): Promise<RemovalBlocker[]> {
  const blockers = collectContextRemovalBlockers(args.ctx);
  // Earlier failures invalidate the build's prerequisites or already refuse
  // this attempt. Keep its existing first-failure semantics only on a clear prefix.
  if (blockers.length) return blockers;
  const { prepared } = prepareRemovalSubmission(args.ctx);
  if (!prepared) return [legacyBlocker(REMOVAL_PREPARATION_BLOCKERS.noTemplate, "templateSetup")];
  const inputs = await getProductionBatchRegistryInputs(args.orgCtx, args.ctx.memberBatches.map(batch => batch.id));
  const undeletableHolders = await getCreditBatchUndeletableRemovalCodes(
    args.orgCtx, inputs.map(input => input.creditBatchId),
  );
  for (const input of inputs) {
    const issue = getCreditBatchProductionSpanIssue({
      ...input, undeletableRemovalCodes: undeletableHolders.get(input.creditBatchId),
    });
    if (issue) blockers.push(legacyBlocker(issue, "batchDetails"));
  }
  if (blockers.length) return blockers;
  try {
    await buildRemovalSubmissionBuild({ ...args, prepared, sourceIds: [] });
  } catch (error) {
    if (!(error instanceof SafeError)) throw error;
    // Other build errors must never inherit an unrelated lineage repair target.
    const lineage = error instanceof SubmissionLineageError ? error.blockers : [];
    const first = lineage[0];
    const fixTarget = first?.fixTarget ?? null;
    const useFirstRecord = first && (fixTarget === "certificationTemplates" ||
      lineage.some(blocker => blocker.fixTarget !== fixTarget) ||
      lineage.every(blocker => blocker.record.id === first.record.id));
    const link = useFirstRecord && first.record.href
      ? batchHealthFixLinkFor({ key: "transport", fixTarget, affectedRecords: [{ ...first.record, missing: [first.detail] }] }, args.ctx.facilityId)
      : undefined;
    blockers.push({ code: "buildRefused", message: error.message, fixTarget, ...(link && { fixHref: first.record.href, fixLabel: link.label }) });
  }
  return blockers;
}
