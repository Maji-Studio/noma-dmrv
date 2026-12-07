import type { AutomaticSourceId } from "@/lib/isometric/template-observations/catalog-sources";
import type { BatchEmissionLineFacts } from "./emission-lines";
import { sumFigures, SOURCE_UNITS, batchTransportFigure } from "./emission-figures";
import { transportMassDistanceAvailable, type ProductionRunForCertification, type TransportLegsByCategory } from "@/lib/isometric/utils/aggregation";

function sourceForCategory(category: "feedstock" | "biochar") {
  return category === "biochar" ? "delivery-transport" : (`${category}-transport` as const);
}
export function zeroFigure(source: AutomaticSourceId) {
  return { magnitude: "0", unit: SOURCE_UNITS[source] };
}
const RUN_SOURCE_FIELDS = {
  "run-genset-diesel": ["dieselGensetLiters", "preprocessingFuelLiters"],
  "run-startup-diesel": ["dieselOperationLiters"], "run-electricity": ["electricityKwh"],
  "feedstock-dry-mass": ["feedstockMassDryKg"],
} as const;
export interface ExactEmissionMasses {
  runs: Record<string, { feedstockMassDryKg: string | null; biocharDryMassKg: string | null }>;
  legs: Record<string, string | null>;
}
/** Same presence and transport guards as submission. Sum decimal text, never floats.
 * Energy and distances originate in real columns; stringify those once at the boundary.
 */
export function batchAutomaticFigures(runs: ProductionRunForCertification[], legs: TransportLegsByCategory, exact?: ExactEmissionMasses, failedContributors: ProductionRunForCertification[] = [], appliedDryMassKg: readonly (number | null)[] = []) {
  const figures: BatchEmissionLineFacts["automaticFigures"] = { sequestration: null, "sample-transport": null };
  const automaticSourcesWithMissingReadings: AutomaticSourceId[] = [];
  const sourceRuns = [...runs, ...failedContributors];
  for (const [source, fields] of Object.entries(RUN_SOURCE_FIELDS)) {
    const unit = SOURCE_UNITS[source as keyof typeof RUN_SOURCE_FIELDS];
    const values = sourceRuns.flatMap((run) => fields.flatMap((field) => {
      const value = field === "feedstockMassDryKg" && exact ? exact.runs[run.id]?.[field] : run[field];
      return value == null ? [] : [{ magnitude: String(value), unit }];
    }));
    if (values.length < sourceRuns.length * fields.length) {
      automaticSourcesWithMissingReadings.push(source as keyof typeof RUN_SOURCE_FIELDS);
    }
    figures[source as keyof typeof RUN_SOURCE_FIELDS] = sumFigures(values);
  }
  const produced = runs.map(run => exact ? exact.runs[run.id]?.biocharDryMassKg : run.biocharDryMassKg);
  const producedDryMass = produced.some(mass => mass == null) ? null : sumFigures(produced.map(mass => ({ magnitude: String(mass), unit: "kg" })));
  const missingAppliedMass = appliedDryMassKg.some(mass => mass == null);
  if (missingAppliedMass) automaticSourcesWithMissingReadings.push("safety-margin", "biochar-dry-mass");
  figures["safety-margin"] = missingAppliedMass ? null : sumFigures(appliedDryMassKg.map(mass => ({ magnitude: String(mass), unit: "kg" })));
  figures["biochar-dry-mass"] = figures["safety-margin"];
  for (const category of ["feedstock", "biochar"] as const) {
    const categoryLegs = legs[category];
    const ownedElsewhereZero = categoryLegs.length === 0 && (category === "feedstock" ? legs.feedstockTransportOwnedElsewhere : legs.biocharTransportOwnedElsewhere) === true;
    const valid = ownedElsewhereZero || transportMassDistanceAvailable(categoryLegs, category === "biochar");
    if (!valid) {
      figures[sourceForCategory(category)] = null;
      continue;
    }
    const source = sourceForCategory(category);
    figures[source] = ownedElsewhereZero ? zeroFigure(source)
      : batchTransportFigure(categoryLegs, source, category === "feedstock" ? exact?.legs : undefined);
  }
  return { producedDryMass, automaticFigures: figures, automaticSourcesWithMissingReadings };
}
