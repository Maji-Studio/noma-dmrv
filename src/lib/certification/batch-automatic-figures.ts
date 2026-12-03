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
const KG_TO_TONNES = "0.001";
const RUN_SOURCE_FIELDS = {
  "run-genset-diesel": ["dieselGensetLiters", "preprocessingFuelLiters"],
  "run-startup-diesel": ["dieselOperationLiters"], "run-electricity": ["electricityKwh"],
  "feedstock-dry-mass": ["feedstockMassDryKg"], "biochar-dry-mass": ["biocharDryMassKg"],
} as const;
export interface ExactEmissionMasses {
  runs: Record<string, { feedstockMassDryKg: string | null; biocharDryMassKg: string | null }>;
  legs: Record<string, string | null>;
}
export function batchTransportFigure(legs: TransportLegsByCategory["biochar"], source: "delivery-transport" | "feedstock-transport", exact?: ExactEmissionMasses["legs"]) {
  const values: EmissionFigure[] = legs.map((leg) => {
    // Biochar legs are projections of allocated delivery loads, not persisted legs.
    const mass = exact && Object.hasOwn(exact, leg.id) ? exact[leg.id] : leg.loadMassKg;
    return {
      magnitude: multiplyEntryDecimals(multiplyEntryDecimals(String(mass ?? 0), KG_TO_TONNES), multiplyEntryDecimals(String(leg.distanceKm), String(ROUND_TRIP_DISTANCE_FACTOR))),
      unit: SOURCE_UNITS[source],
    };
  });
  return sumFigures(values);
}

/** Same presence and transport guards as submission. Sum decimal text, never floats.
 * Energy and distances originate in real columns; stringify those once at the boundary.
 */
export function batchAutomaticFigures(runs: ProductionRunForCertification[], legs: TransportLegsByCategory, exact?: ExactEmissionMasses, failedContributors: ProductionRunForCertification[] = [], appliedDryMassKg: readonly (number | null)[] = []) {
  const figures: BatchEmissionLineFacts["automaticFigures"] = { sequestration: null, "sample-transport": null };
  const automaticSourcesWithMissingReadings: AutomaticSourceId[] = [];
  for (const [source, fields] of Object.entries(RUN_SOURCE_FIELDS)) {
    const unit = SOURCE_UNITS[source as keyof typeof RUN_SOURCE_FIELDS];
    const sourceRuns = source === "biochar-dry-mass" ? runs : [...runs, ...failedContributors];
    const values = sourceRuns.flatMap((run) => fields.flatMap((field) => {
      const mass = field === "feedstockMassDryKg" || field === "biocharDryMassKg";
      const value = mass && exact ? exact.runs[run.id]?.[field] : run[field];
      return value == null ? [] : [{ magnitude: String(value), unit }];
    }));
    if (values.length < sourceRuns.length * fields.length) {
      automaticSourcesWithMissingReadings.push(source as keyof typeof RUN_SOURCE_FIELDS);
    }
    figures[source as keyof typeof RUN_SOURCE_FIELDS] = sumFigures(values);
  }
  const missingAppliedMass = appliedDryMassKg.some(mass => mass == null);
  if (missingAppliedMass) automaticSourcesWithMissingReadings.push("safety-margin");
  figures["safety-margin"] = missingAppliedMass ? null : sumFigures(appliedDryMassKg.map(mass => ({ magnitude: String(mass), unit: "kg" })));
  for (const category of ["feedstock", "biochar"] as const) {
    const categoryLegs = legs[category];
    const ownedElsewhereZero = category === "feedstock" && categoryLegs.length === 0 && legs.feedstockTransportOwnedElsewhere === true;
    const valid = ownedElsewhereZero || transportMassDistanceAvailable(categoryLegs, category === "biochar");
    if (!valid) {
      figures[sourceForCategory(category)] = null;
      continue;
    }
    const source = sourceForCategory(category);
    figures[source] = ownedElsewhereZero ? { magnitude: "0", unit: SOURCE_UNITS[source] }
      : batchTransportFigure(categoryLegs, source, exact?.legs);
  }
  return { automaticFigures: figures, automaticSourcesWithMissingReadings };
}
