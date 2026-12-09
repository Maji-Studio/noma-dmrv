import { countedTransportLedgerLegs } from "./certify-transport-coverage";
import { TRANSPORT_LEDGER_INPUT_KEY, transportLedgerLines, type TransportLedgerLine } from "./transport-ledger-lines";
import { createHash } from "node:crypto";
import type { RemovalSubmissionContext } from "./certify-context-types";
import { buildLedgerModel, type BuildLedgerModelArgs } from "@/lib/certification/evidence-ledger/build-model";
import { buildDurabilityLedgerModel } from "@/lib/certification/evidence-ledger/durability-build-model";
import { buildThousandYearDurabilityLedgerModel } from "@/lib/certification/evidence-ledger/durability-1000-build-model";
import { CURRENT_SEQUESTRATION_BLUEPRINT_1000_YEAR } from "@/lib/isometric/storage-blueprints";
import { withTemplateOrder } from "@/lib/isometric/template-observations/template-order";
import { deliveryComponentFigures, lookupDeliveryComponentFromFigures } from "./delivery-component-figures";
import { effectiveContract } from "@/lib/isometric/template-observations/line-sources";

/** Pin the render timestamp to a constant so identical models hash identically. */
export function stableLedgerContentHash<M extends { generatedAtIso: string }>(
  model: M,
): string {
  const stable = { ...model, generatedAtIso: "" };
  return createHash("sha256").update(JSON.stringify(stable)).digest("hex");
}

function memberCodes(ctx: RemovalSubmissionContext) {
  return [...ctx.memberBatches].sort((a, b) => a.id.localeCompare(b.id)).map(b => b.code).join(" · ") || null;
}

/** Deterministic render inputs; correction reads compare source facts separately. */
export function transportLedgerModel(ctx: RemovalSubmissionContext, facilityName: string | null, generatedAtIso: string, organizationName: string, line?: TransportLedgerLine & NonNullable<BuildLedgerModelArgs["componentLine"]>) {
  const memberBatchCodes = memberCodes(ctx);

  return buildLedgerModel({
    legsByCategory: line?.legs ?? countedTransportLedgerLegs(ctx),
    componentLine: line,
    rowOrder: "canonical",
    organizationName,
    memberBatchCodes,
    facilityName,
    externalProjectId: ctx.mapping!.externalProjectId,
    generatedAtIso,
  });
}

export function transportLedgerModels(ctx: RemovalSubmissionContext, facilityName: string | null, generatedAtIso: string, organizationName: string) {
  if (!ctx.removalTemplate) return [];
  const sources = withTemplateOrder(ctx.removalTemplate, ctx.lineSources);
  const deliveryFigures = deliveryComponentFigures(sources, ctx.transportLegs.biochar);
  const entries = ctx.removalEntryContext?.contributions;
  return transportLedgerLines(ctx).map(line => {
    const { component, groupKey } = line;
    const stored = sources[component.id];
    const { figure } = lookupDeliveryComponentFromFigures(component.id, stored, deliveryFigures);
    const automaticMagnitude = figure?.magnitude ?? undefined;
    const isInput = (input: { componentId: string; inputKey: string }) =>
      input.componentId === component.id && input.inputKey === TRANSPORT_LEDGER_INPUT_KEY;
    const contribution = effectiveContract(stored).entryPolicy === "additive" && entries?.inputs.find(isInput);
    const manualContribution = contribution ? {
      value: contribution.value, count: entries?.manifest.find(isInput)?.entries.length ?? 0,
    } : undefined;
    return {
      component, groupKey,
      model: transportLedgerModel(ctx, facilityName, generatedAtIso, organizationName, { ...line, automaticMagnitude, manualContribution }),
    };
  });
}

export function durabilityLedgerModel(ctx: RemovalSubmissionContext, facilityName: string | null, generatedAtIso: string, organizationName: string) {
  const memberBatchCodes = memberCodes(ctx);

  const commonModelArgs = {
    batches: ctx.batchesWithSamples,
    rowOrder: "canonical" as const,
    attributionByRunId: ctx.attributionByRunId,
    organizationName,
    memberBatchCodes,
    facilityName,
    externalProjectId: ctx.mapping!.externalProjectId,
    generatedAtIso,
  };
  return ctx.batchesWithSamples[0]?.durabilityOption === "1000_year"
    // Submission uses the current blueprint; legacy templates are blocked upstream.
    ? { option: "1000_year" as const, model: buildThousandYearDurabilityLedgerModel({ ...commonModelArgs, componentKey: CURRENT_SEQUESTRATION_BLUEPRINT_1000_YEAR }) }
    : { option: "200_year" as const, model: buildDurabilityLedgerModel({ ...commonModelArgs, facilityReferenceSoilTemperature: ctx.facilityReferenceSoilTemperature! }) };
}
