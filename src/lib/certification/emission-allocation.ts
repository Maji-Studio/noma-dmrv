import { allocationProductionOwner } from "./emission-allocation-production";
import { massGrams } from "@/lib/calculations/gram-allocation";
import { kgToTonnes } from "@/lib/calculations/unit-conversions";
import { NOT_YET, type AllocationRecord, type EmissionAllocation, type Part, type PartBasis } from "@/types/emission-allocation";
import type { AllocationDeliveryFact, AllocationFeedstockFact, AllocationManualFact, EmissionAllocationFacts } from "./emission-allocation-facts";

function wholePart(creditBatchId: string | null, basis: PartBasis): Part[] {
  return [{ key: creditBatchId ?? NOT_YET, fraction: 1, basis: [basis] }];
}

function claimedPart(removalId: string | null | undefined, label: string, pending = false): Part[] {
  return wholePart(removalId ?? null, { kind: removalId ? pending ? "wouldClaim" : "claim" : "notYet", label, kg: null });
}

function productionParts(facts: EmissionAllocationFacts, batchId: string | null, label: string): Part[] {
  const owner = allocationProductionOwner(facts, batchId);
  return claimedPart(owner.removalId, label, owner.pending);
}

/**
 * Split a delivery's whole load over its holders in grams, the remainder not yet
 * allocated. Ordered fractions sum to exactly 1: the floating point remainder goes
 * to the last positive part while the physical shares keep their precision.
 */
function loadShareParts(fact: AllocationDeliveryFact, loads: { key: string; kg: number | null; basis: PartBasis }[], overflow: string): Part[] {
  const totalGrams = fact.wetKg === null ? 0 : massGrams(fact.wetKg);
  const knownMass = totalGrams > 0;
  const parts: Part[] = [];
  let assignedGrams = 0;
  for (const load of loads) {
    const grams = knownMass && load.kg !== null ? massGrams(load.kg) : 0;
    if (grams < 0 || assignedGrams + grams > totalGrams) throw new Error(overflow);
    parts.push({ key: load.key, fraction: knownMass ? grams / totalGrams : 0, basis: [load.basis] });
    assignedGrams += grams;
  }
  if (assignedGrams < totalGrams || !knownMass || !parts.length) parts.push({ key: NOT_YET,
    fraction: knownMass ? (totalGrams - assignedGrams) / totalGrams : 1,
    basis: [{ kind: "notYet", label: fact.code, kg: knownMass ? fact.wetKg! * (totalGrams - assignedGrams) / totalGrams : null }] });
  const last = parts.findLastIndex(part => part.fraction > 0);
  if (last >= 0) parts[last].fraction = 1 - parts.slice(0, last).reduce((sum, part) => sum + part.fraction, 0);
  return parts;
}

function feedstockRecord(fact: AllocationFeedstockFact, facts: EmissionAllocationFacts): AllocationRecord {
  const { usage } = fact;
  const owner = fact.firstRun?.creditBatchId ?? null;
  const tonneKm = !fact.legs.length || fact.legs.some(leg => leg.loadKg === null || leg.loadKg <= 0 || leg.oneWayKm <= 0)
    ? null : fact.legs.reduce((sum, leg) => sum + kgToTonnes(leg.loadKg!) * leg.oneWayKm, 0);
  const parts = wholePart(owner, owner && fact.firstRun
    ? { kind: "firstRun", label: fact.firstRun.code, recordId: fact.firstRun.id, kg: null }
    : { kind: "notYet", label: fact.binName, kg: usage.intakeWetKg });
  // A later touching batch carries zero transport, but keeps its hint-A usage.
  for (const batch of usage.creditBatches) {
    if (batch.creditBatchId !== owner) parts.push({ key: batch.creditBatchId, fraction: 0,
      basis: [{ kind: "run", label: batch.code, kg: batch.wetKg }] });
  }
  const removalParts = fact.countedOwner === undefined
    ? productionParts(facts, owner, fact.code)
    : claimedPart(fact.countedOwner?.removalId, fact.code, fact.countedOwner?.pending);
  return {
    id: fact.id, code: fact.code, group: "feedstockTransport", date: fact.date,
    detail: { kind: "feedstockTransport", binId: fact.binId, binName: fact.binName, wetKg: usage.intakeWetKg, legs: fact.legs },
    quantities: [{ value: tonneKm, unit: "t·km", label: "Transport" }], parts,
    removalParts,
    basisWord: "the earliest complete or failed run attached to a credit batch that drew from it",
    feedstock: {
      bin: fact.binName, binId: fact.binId, wetKg: usage.intakeWetKg, tonneKm,
      used: usage.creditBatches.map(batch => ({ creditBatchId: batch.creditBatchId, code: batch.code,
        kg: batch.wetKg, runs: fact.runsByBatch[batch.creditBatchId] ?? [] })),
      lostKg: usage.lostWetKg, out: usage.lostWetKg > 0 ? [{ kind: "lost", date: null, kg: usage.lostWetKg }] : [],
      stillKg: usage.stillInBinWetKg, ingredientKg: usage.ingredientWetKg,
      countKg: usage.countWetKg, unbatchedRunKg: usage.unbatchedRunWetKg,
      firstRun: fact.firstRun, owner, reason: owner ? "firstRun" : "notYet",
    },
  };
}

function deliveryRecord(fact: AllocationDeliveryFact): AllocationRecord {
  const shares = loadShareParts(fact, fact.loads.map(load => ({ key: load.creditBatchId, kg: load.kg,
    basis: { kind: "load" as const, label: load.code, kg: load.kg } })), "Delivery batch shares exceed the whole load");
  const parts = shares.filter(part => part.key !== NOT_YET)
    .map(part => ({ ...part, fraction: part.key === fact.carryingBatchId ? 1 : 0 }));
  if (!fact.carryingBatchId) parts.push(...wholePart(null, { kind: fact.awaitingFirstSend ? "awaitingFirstSend" : "notYet", label: fact.code, kg: fact.wetKg }));
  // The owner counts the whole load, independent of the batch split.
  const removalParts = fact.awaitingFirstSend
    ? wholePart(null, { kind: "awaitingFirstSend", label: fact.code, kg: fact.wetKg })
    : loadShareParts(fact, (fact.removalLoads ?? []).map(load => ({ key: load.removalId, kg: load.kg,
      basis: { kind: load.pending ? "wouldClaim" as const : "claim" as const, label: load.code, kg: load.kg, recordId: fact.id } })),
    "Removal transport claims exceed the whole delivery load");
  return {
    id: fact.id, code: fact.code, group: "deliveryTransport", date: fact.date,
    detail: { kind: "deliveryTransport", wetKg: fact.wetKg, oneWayKm: fact.oneWayKm },
    quantities: [{ value: fact.wetKg === null || fact.oneWayKm === null ? null
      : kgToTonnes(fact.wetKg) * fact.oneWayKm, unit: "t·km", label: "Transport" }],
    parts, removalParts, basisWord: "the first batch of the sending Removal with biochar on the load",
  };
}

function manualParts(entry: AllocationManualFact): Part[] {
  const owner = entry.countingBatchId === undefined ? entry.creditBatchId : entry.countingBatchId;
  const basis: PartBasis = { kind: "recordedOnBatch", label: entry.componentId, recordId: entry.id, kg: null };
  const parts = wholePart(owner, owner ? basis : { ...basis, kind: "notYet" });
  if (entry.stoppedOnBatchId) parts.push({ key: entry.stoppedOnBatchId, fraction: 0, basis: [basis] });
  if (owner !== entry.creditBatchId) parts.push({ key: entry.creditBatchId, fraction: 0, basis: [basis] });
  return parts;
}

/** Pure projection of saved facts. Ownership and physical stock replay stay in their existing seams. */
export function buildEmissionAllocation(facts: EmissionAllocationFacts): EmissionAllocation {
  const records: AllocationRecord[] = [
    ...facts.feedstocks.map(fact => feedstockRecord(fact, facts)),
    ...facts.runs.map((run): AllocationRecord => ({
      id: run.id, code: run.code, group: "production", date: run.date,
      detail: { kind: "production", reactorId: run.reactorId, reactorCode: run.reactorCode },
      quantities: [
        { value: run.dieselOperationLiters, unit: "L", label: "Startup diesel" },
        { value: run.dieselGensetLiters, unit: "L", label: "Generator diesel" },
        { value: run.preprocessingFuelLiters, unit: "L", label: "Preprocessing diesel" },
        { value: run.electricityKwh, unit: "kWh", label: "Electricity" },
      ],
      parts: wholePart(run.creditBatchId, { kind: run.creditBatchId ? "run" : "notYet", label: run.code, recordId: run.id, kg: null }),
      removalParts: productionParts(facts, run.creditBatchId, run.code),
      basisWord: "the run",
    })),
    ...facts.deliveries.map(deliveryRecord),
    ...facts.manual.map((entry): AllocationRecord => ({
      id: entry.id, code: entry.componentId, group: "manual", date: entry.date,
      detail: { kind: "manual", creditBatchId: entry.creditBatchId, componentId: entry.componentId,
        componentName: entry.componentName, kindOfEntry: entry.kind, omittedInputKeys: entry.omittedInputKeys },
      quantities: entry.quantities,
      parts: manualParts(entry),
      removalParts: claimedPart(entry.removalId, entry.componentId, entry.pending),
      basisWord: "the batch that counts it",
    })),
  ];
  return { facilityId: facts.facilityId, batches: facts.batches, removals: facts.removals,
    records: records.sort((a, b) => a.date.localeCompare(b.date) || a.code.localeCompare(b.code) || a.id.localeCompare(b.id)) };
}
