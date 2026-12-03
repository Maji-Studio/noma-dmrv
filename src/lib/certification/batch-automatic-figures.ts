import type { AutomaticSourceId } from "@/lib/isometric/template-observations/catalog-sources";
import { sumFigures, type BatchEmissionLineFacts, type EmissionFigure } from "./emission-lines";
import { multiplyEntryDecimals } from "./emission-entry-rules";
import { ROUND_TRIP_DISTANCE_FACTOR } from "@/lib/calculations/round-trip";
import { transportMassDistanceAvailable, type ProductionRunForCertification, type TransportLegsByCategory } from "@/lib/isometric/utils/aggregation";

function sourceForCategory(category: "feedstock" | "biochar") {
  return category === "biochar" ? "delivery-transport" : (`${category}-transport` as const);
}
const SOURCE_UNITS: Record<AutomaticSourceId, string> = {
  "run-genset-diesel": "L", "run-startup-diesel": "L", "run-electricity": "kWh",
  "feedstock-dry-mass": "kg", "biochar-dry-mass": "kg", "safety-margin": "kg",
  "feedstock-transport": "km * tonne", "delivery-transport": "km * tonne",
  "sample-transport": "km * tonne", sequestration: "kg",
};
export function zeroFigure(source: AutomaticSourceId): EmissionFigure {
  return { magnitude: "0", unit: SOURCE_UNITS[source] };
}
const KG_TO_TONNES = "0.001";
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
    const ownedElsewhereZero = category === "feedstock" && categoryLegs.length === 0 && legs.feedstockTransportOwnedElsewhere === true;
    const valid = ownedElsewhereZero || transportMassDistanceAvailable(categoryLegs, category === "biochar");
    if (!valid) {
      figures[sourceForCategory(category)] = null;
      continue;
    }
    const source = sourceForCategory(category);
    const values: EmissionFigure[] = categoryLegs.map((leg) => {
      // Delivery legs carry the whole recorded wet load.
      const mass = category === "feedstock" && exact && Object.hasOwn(exact.legs, leg.id) ? exact.legs[leg.id] : leg.loadMassKg;
      return {
        magnitude: multiplyEntryDecimals(multiplyEntryDecimals(String(mass ?? 0), KG_TO_TONNES), multiplyEntryDecimals(String(leg.distanceKm), String(ROUND_TRIP_DISTANCE_FACTOR))),
        unit: SOURCE_UNITS[source],
      };
    });
    figures[source] = ownedElsewhereZero ? zeroFigure(source) : sumFigures(values);
  }
  return { producedDryMass, automaticFigures: figures, automaticSourcesWithMissingReadings };
}
