import { countedTransportLedgerLegs } from "./certify-transport-coverage";
import { createHash } from "node:crypto";
import type { RemovalSubmissionContext } from "./certify-context-types";
import { buildLedgerModel } from "@/lib/certification/evidence-ledger/build-model";
import { buildDurabilityLedgerModel } from "@/lib/certification/evidence-ledger/durability-build-model";
import { buildThousandYearDurabilityLedgerModel } from "@/lib/certification/evidence-ledger/durability-1000-build-model";
import { CURRENT_SEQUESTRATION_BLUEPRINT_1000_YEAR } from "@/lib/isometric/storage-blueprints";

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
export function transportLedgerModel(ctx: RemovalSubmissionContext, facilityName: string | null, generatedAtIso: string, organizationName: string) {
  const memberBatchCodes = memberCodes(ctx);

  return buildLedgerModel({
    legsByCategory: countedTransportLedgerLegs(ctx),
    rowOrder: "canonical",
    organizationName,
    memberBatchCodes,
    facilityName,
    externalProjectId: ctx.mapping!.externalProjectId,
    generatedAtIso,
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
