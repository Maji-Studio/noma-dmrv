/**
 * Pure builder: removal transport legs → Evidence Ledger view model.
 *
 * No I/O, no clock reads (generatedAtIso is injected). Per-leg t·km is rounded
 * for display only. Component ledgers reconcile those rows and any counted
 * manual entries to the registry input. Combined ledgers round category subtotals.
 */
import { SafeError } from "@/lib/errors";
import { multiplyEntryDecimals, SOURCE_UNITS, sumFigures, type EmissionFigure } from "@/lib/certification/emission-figures";
import { canonicalDecimal, canonicalProductScale, canonicalUnit } from "@/lib/isometric/template-observations/units";
import { selectTransportLedgerRows, type TransportLedgerRow, type LedgerRowOrder } from "./input-selection";
import type { TransportLeg } from "@/db/schema";
import { kgToTonnes } from "@/lib/calculations/unit-conversions";
import { countedRoundTripKm } from "@/lib/calculations/round-trip";
import {
  aggregateTransportMassDistance,
  aggregateBiocharTransportMassDistance,
  type TransportLegsByCategory,
} from "@/lib/isometric/utils/aggregation";
import type {
  LedgerCategory,
  LedgerCategoryKey,
  LedgerDistanceBasis,
  LedgerLeg,
  LedgerModel,
} from "./types";

export interface BuildLedgerModelArgs {
  legsByCategory: TransportLegsByCategory;
  componentLine?: {
    component: NonNullable<LedgerModel["component"]>;
    category: LedgerCategoryKey;
    automaticMagnitude?: string;
    manualContribution?: { count: number; value: EmissionFigure };
  };
  rowOrder?: LedgerRowOrder;
  organizationName: string;
  memberBatchCodes: string | null;
  facilityName: string | null;
  externalProjectId: string | null;
  generatedAtIso: string;
}

const CATEGORY_META: Record<
  LedgerCategoryKey,
  { name: string; tag: string; refPrefix: string }
> = {
  // Tags use "›" (chevron) not "→": the bundled DM Sans/Mono latin subset has
  // no U+2192 arrow glyph, so "→" renders as .notdef in the PDF. "›" is in the
  // subset and reads as a route connector. Same substitution in pdf.ts routes.
  feedstock: {
    name: "Feedstock collection",
    tag: "supplier › facility",
    refPrefix: "FL",
  },
  biochar: {
    name: "Biochar distribution",
    tag: "facility › application",
    refPrefix: "BL",
  },
  sample: { name: "Sample transfer", tag: "facility › laboratory", refPrefix: "SL" },
};

const round2 = (n: number): number => Math.round(n * 100) / 100;
const TONNE_KM_UNIT = SOURCE_UNITS["delivery-transport"];

function manualEntryTonneKm(value: EmissionFigure): string {
  const unit = canonicalUnit("mass_distance", value.unit);
  const scale = unit && canonicalProductScale(unit);
  const magnitude = canonicalDecimal(value.magnitude);
  if (!scale || magnitude === undefined) throw new SafeError("The manual transport entries could not be converted to tonne·km.");
  const conversion = scale / canonicalProductScale(TONNE_KM_UNIT)!;
  return multiplyEntryDecimals(magnitude, String(conversion));
}

function negateDecimal(magnitude: string): string {
  if (magnitude === "0") return magnitude;
  return magnitude.startsWith("-") ? magnitude.slice(1) : `-${magnitude}`;
}

function sumTonneKm(magnitudes: string[]): string {
  return sumFigures(magnitudes.map(magnitude => ({ magnitude, unit: TONNE_KM_UNIT })))!.magnitude;
}

const KG_PER_TONNE_FACTOR = "0.001";

function exactLegTonneKm(leg: LedgerLeg): string {
  if (leg.massMissing) return "0";
  const km = canonicalDecimal(leg.distanceKm);
  const kg = canonicalDecimal(leg.loadMassKg);
  if (km === undefined || kg === undefined) throw new SafeError("A transport leg value could not be read.");
  return multiplyEntryDecimals(multiplyEntryDecimals(km, kg), KG_PER_TONNE_FACTOR);
}

function geoOf(lat: number | null, lng: number | null): string | null {
  if (lat == null || lng == null) return null;
  return `${lat}, ${lng}`;
}

function basisOf(leg: TransportLeg): LedgerDistanceBasis {
  if (leg.isDerived) return "Map · derived";
  switch (leg.distanceSource) {
    case "manual":
      return "Map · manual";
    case "document":
      return "Document";
    default:
      return "Map · estimate";
  }
}

function buildLeg({ leg, input }: TransportLedgerRow, ref: string): LedgerLeg {
  const { loadMassKg } = input;
  const massMissing = loadMassKg === 0;
  // Every leg counts its round trip (issue #852), so the row carries the
  // doubled distance into the t·km and reconciles to the category subtotal,
  // which `aggregateTransportMassDistance` also doubles.
  const effectiveDistanceKm = countedRoundTripKm(input.distanceKm);
  const tkm = round2(effectiveDistanceKm * kgToTonnes(loadMassKg));
  const vehicle =
    leg.vehicleType && leg.modelYear
      ? `${leg.vehicleType} · ${leg.modelYear}`
      : (leg.vehicleType ?? null);
  return {
    ref,
    originName: leg.originName,
    destinationName: leg.destinationName,
    originGeo: geoOf(leg.originGpsLatitude, leg.originGpsLongitude),
    destinationGeo: geoOf(leg.destinationGpsLatitude, leg.destinationGpsLongitude),
    oneWayDistanceKm: input.distanceKm,
    distanceKm: effectiveDistanceKm,
    loadMassKg,
    mode: input.transportMethodType,
    vehicle,
    basis: basisOf(leg),
    tkm,
    massMissing,
  };
}

function buildCategory(
  key: LedgerCategoryKey,
  rows: TransportLedgerRow[],
  legs: TransportLeg[],
  transportOwnedElsewhere = false,
  componentMode = false,
): LedgerCategory {
  const meta = CATEGORY_META[key];
  const builtLegs = rows.map((row, i) =>
    buildLeg(row, `${meta.refPrefix}-${String(i + 1).padStart(2, "0")}`),
  );
  const canonical = key === "biochar"
    ? aggregateBiocharTransportMassDistance(legs, transportOwnedElsewhere)
    : aggregateTransportMassDistance(legs, meta.name, transportOwnedElsewhere);
  if ((key === "biochar" || componentMode) && canonical.warning) throw new SafeError(canonical.warning);
  const rawTkm = canonical.massDistanceTonneKm ?? 0;
  const base = { key, name: meta.name, tag: meta.tag, legs: builtLegs };
  if (componentMode) return { ...base, subtotalTkm: rawTkm };
  const canonicalRawSubtotalTkm = round2(rawTkm);
  const displayedRowSumTkm = round2(
    builtLegs.reduce((sum, leg) => sum + leg.tkm, 0),
  );
  const roundingAdjustmentTkm = round2(
    canonicalRawSubtotalTkm - displayedRowSumTkm,
  );
  return {
    ...base,
    ...(roundingAdjustmentTkm !== 0
      ? { displayedRowSumTkm, roundingAdjustmentTkm }
      : {}),
    subtotalTkm: canonicalRawSubtotalTkm,
  };
}

export function buildLedgerModel(args: BuildLedgerModelArgs): LedgerModel {
  const rows = selectTransportLedgerRows(args.legsByCategory, args.rowOrder);
  const categories = rows
    .filter(category => !args.componentLine || category.key === args.componentLine.category)
    .map(category => buildCategory(
      category.key, category.rows,
      // Keep submission order for the scalar, even when display rows are sorted.
      args.componentLine ? args.legsByCategory[category.key] : category.rows.map(row => row.leg),
      category.transportOwnedElsewhere, !!args.componentLine,
    ));
  const totalTkm = round2(
    categories.reduce((sum, c) => sum + c.subtotalTkm, 0),
  );
  const totalLegs = categories.reduce((sum, c) => sum + c.legs.length, 0);
  const model: LedgerModel = {
    ...(args.componentLine ? { component: args.componentLine.component } : {}),
    organizationName: args.organizationName,
    memberBatchCodes: args.memberBatchCodes,
    facilityName: args.facilityName,
    externalProjectId: args.externalProjectId,
    generatedAtIso: args.generatedAtIso,
    categories,
    totalTkm,
    totalLegs,
  };
  if (!args.componentLine) return model;

  const { manualContribution, automaticMagnitude } = args.componentLine;
  const category = categories[0];
  // Filtered deliveries use the submission's decimal figure before entries are
  // added. Other trip values come from the same aggregate as the datapoint.
  const tripsMagnitude = automaticMagnitude ?? canonicalDecimal(category.subtotalTkm);
  const manualMagnitude = manualContribution ? manualEntryTonneKm(manualContribution.value) : "0";
  if (tripsMagnitude === undefined) throw new SafeError("The transport value is too large to display.");
  // The datapoint carries a JavaScript number, so print that serialization.
  const submittedMagnitude = canonicalDecimal(Number(sumTonneKm([tripsMagnitude, manualMagnitude])));
  if (submittedMagnitude === undefined) throw new SafeError("The transport value is too large to display.");
  // Exact decimal rows, so the printed rows add up to the printed figure; a
  // rounding row appears only if the submitted figure differs from them.
  for (const leg of category.legs) leg.tkmMagnitude = exactLegTonneKm(leg);
  const rowSum = sumTonneKm(category.legs.map(leg => leg.tkmMagnitude!));
  const adjustment = sumTonneKm([submittedMagnitude, negateDecimal(rowSum), negateDecimal(manualMagnitude)]);
  if (adjustment !== "0") {
    category.displayedRowSumTkm = Number(rowSum);
    category.displayedRowSumMagnitude = rowSum;
    category.roundingAdjustmentTkm = Number(adjustment);
    category.roundingAdjustmentMagnitude = adjustment;
  }
  return {
    ...model,
    submittedMagnitude,
    tripsMagnitude,
    totalTkm: Number(submittedMagnitude),
    ...(manualContribution ? { manualEntries: { count: manualContribution.count, magnitude: manualMagnitude } } : {}),
  };
}
