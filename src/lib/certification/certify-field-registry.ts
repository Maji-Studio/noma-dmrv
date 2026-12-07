import { MASS_MOISTURE_LABELS, qualifyMassLabel, RUN_OUTPUT_LABEL } from "@/lib/mass-moisture";
import { sourceFactAvailable } from "@/lib/isometric/template-observations/catalog-sources";
import {
  TRANSPORT_CATEGORIES,
  TRANSPORT_SOURCE_FACTS,
} from "@/lib/isometric/semantic-binding-catalog";
import {
  projectInputTuplesBySource,
  type BindingInputTuple,
  type InputTuplesBySource,
} from "@/lib/isometric/semantic-binding-projections";
import type { AggregatedProductionData } from "@/lib/isometric/utils/aggregation";

export type CertifyEntityKind =
  | "productionRun"
  | "sample"
  | "feedstockType"
  | "feedstock"
  | "transportLeg"
  | "facilityEmissionConfig"
  | "delivery"
  | "application"
  | "customerLocation"
  | "supplier"
  | "supplierLocation";

export type CertifyFieldKind = "entered" | "derived";

export type AggregatedProductionSource = keyof AggregatedProductionData;

// A field names only the aggregated facts it feeds. Which removal-template
// inputs those facts reach is owned by the semantic binding catalog and
// resolved by `resolveCertifyFieldInputTuples`.
export interface CertifySourceMapping {
  source: AggregatedProductionSource;
}

type CertifyFieldComparison =
  | {
      field: string;
      equals: string | number | boolean | null;
      notEquals?: never;
    }
  | {
      field: string;
      notEquals: string | number | boolean | null;
      equals?: never;
    };

export type CertifyFieldCondition = (
  | CertifyFieldComparison
  | { allOf: readonly CertifyFieldComparison[] }
) & { label: string };

export type CertifyFieldSatisfaction =
  | { mode: "field" }
  | { mode: "allOf"; fields: readonly string[]; label: string }
  | { mode: "anyOf"; fields: readonly string[]; label: string }
  | {
      mode: "equals";
      field: string;
      value: string | number | boolean | null;
      label: string;
    };

export interface CertifyFieldDescriptor {
  key: string;
  label: string;
  kind: CertifyFieldKind;
  formFields?: readonly string[];
  condition?: CertifyFieldCondition;
  satisfaction?: CertifyFieldSatisfaction;
  mappings?: readonly CertifySourceMapping[];
  advisory?: string;
  /**
   * Keep CERT chips visible, but report an unsatisfied descriptor as a warning
   * instead of a gap. For equals satisfaction, an undefined fact means it was
   * not loaded and produces no warning.
   */
  nonBlocking?: boolean;
  /**
   * The descriptor only drives CERT chips. The readiness walk skips it, so it
   * never adds a gap or a warning: the requirement is already enforced
   * elsewhere (delivery proof blocker).
   */
  chipOnly?: boolean;
  gapDetail?: string;
}

export const AGGREGATED_PRODUCTION_DATA_KEYS = [
  "weightedOrganicCarbonPercent",
  "weightedHToCorgRatio",
  "weightedOToCorgRatio",
  "totalBiocharDryMassKg",
  "heldSliceDryMassKg",
  "totalFeedstockDryMassKg",
  "totalStartupDieselLitres",
  "totalGensetDieselLitres",
  "totalDieselLitres",
  "totalElectricityKwh",
  "feedstockTransportMassDistanceTonneKm",
  "biocharTransportMassDistanceTonneKm",
  "sampleTransportMassDistanceTonneKm",
  "earliestStartTime",
  "latestEndTime",
  "sourceProductionRunIds",
  "warnings",
] as const satisfies readonly AggregatedProductionSource[];

const mapping = (source: AggregatedProductionSource): CertifySourceMapping => ({
  source,
});

// Pyrolysis energy: one grid-electricity datapoint plus diesel volume via
// `fuel_usage_by_volume` (ADR 0015, amended by #319 then the generator/startup
// diesel split — docs/isometric/changes.md). The Dark Earth template declares
// two `fuel_usage_by_volume` components (generator + preprocessing vs. startup)
// sharing one fixed volumetric EF; the catalog resolves each to its own
// source. `dieselFuelVolumeMapping` names the combined litres for badge
// traceability — the per-field source (startup vs. genset litres) is set on
// each descriptor.
const electricityMapping = mapping("totalElectricityKwh");

const dieselFuelVolumeMapping = mapping("totalDieselLitres");

// Each transport category submits a single `mass_distance` (tonne·km) datapoint
// = Σⱼ(distⱼ × massⱼ). Both a leg's distance AND its load mass feed that figure,
// so the transportLeg.distanceKm and .loadMassKg fields share these mappings.
const transportMassDistanceMappings = TRANSPORT_CATEGORIES.map((category) =>
  mapping(TRANSPORT_SOURCE_FACTS[category]),
);

export const CERTIFY_FIELD_REGISTRY: Record<
  CertifyEntityKind,
  readonly CertifyFieldDescriptor[]
> = {
  productionRun: [
    {
      key: "hasReadingsFile",
      label: "Readings CSV file",
      kind: "derived",
      formFields: ["readingsCsv"],
      satisfaction: {
        mode: "equals",
        field: "hasReadingsFile",
        value: true,
        label: "Readings CSV file supplied",
      },
    },
    {
      key: "feedstockWetMassKg",
      label: "Feedstock wet mass",
      kind: "entered",
      mappings: [mapping("totalFeedstockDryMassKg")],
    },
    {
      key: "feedstockMoisturePercent",
      label: "Feedstock moisture",
      kind: "entered",
      mappings: [mapping("totalFeedstockDryMassKg")],
    },
    {
      key: "biocharOutputKg",
      label: qualifyMassLabel(MASS_MOISTURE_LABELS.wet, RUN_OUTPUT_LABEL),
      kind: "entered",
      mappings: [mapping("totalBiocharDryMassKg")],
    },
    {
      key: "biocharMoisturePercent",
      label: qualifyMassLabel(MASS_MOISTURE_LABELS.moisture, RUN_OUTPUT_LABEL),
      kind: "entered",
      mappings: [mapping("totalBiocharDryMassKg")],
    },
    {
      // Reactor-startup / on-site plant diesel — its own pyrolysis
      // `fuel_usage_by_volume` component ("Startup diesel usage") →
      // totalStartupDieselLitres. Split from genset (docs/isometric/changes.md,
      // amends #319); all diesel is cert-relevant, so this now badges + gates.
      key: "dieselOperationLiters",
      label: "Startup / plant diesel",
      kind: "entered",
      mappings: [mapping("totalStartupDieselLitres"), dieselFuelVolumeMapping],
    },
    {
      // Preprocessing fuel rides with genset in the "Generator diesel usage"
      // ("summarized") component → totalGensetDieselLitres.
      key: "preprocessingFuelLiters",
      label: "Preprocess fuel",
      kind: "entered",
      mappings: [mapping("totalGensetDieselLitres"), dieselFuelVolumeMapping],
    },
    {
      key: "dieselGensetLiters",
      label: "Genset diesel",
      kind: "entered",
      mappings: [mapping("totalGensetDieselLitres"), dieselFuelVolumeMapping],
    },
    {
      key: "electricityKwh",
      label: "Electricity",
      kind: "entered",
      mappings: [electricityMapping],
    },
  ],
  sample: [
    {
      key: "moistureContentPercent",
      label: "Sample moisture",
      kind: "entered",
      condition: { field: "sampling", notEquals: "unsampled", label: "sampled batches" },
    },
    {
      // durability-readiness.ts runs the 1,000-year replicate gate only for sampled batches.
      key: "totalCarbonPercent",
      label: "Total carbon",
      kind: "entered",
      condition: {
        allOf: [
          { field: "durabilityOption", equals: "1000_year" },
          { field: "sampling", equals: "sampled" },
        ],
        label: "sampled 1,000-year durability",
      },
    },
    {
      // Same sampled 1,000-year replicate gate in durability-readiness.ts as total carbon.
      key: "inorganicCarbonPercent",
      label: "Measured inorganic carbon",
      kind: "entered",
      condition: {
        allOf: [
          { field: "durabilityOption", equals: "1000_year" },
          { field: "sampling", equals: "sampled" },
        ],
        label: "sampled 1,000-year durability",
      },
    },
    {
      // durability-submission-gates.ts skips chemistry only for explicit unsampled batches.
      key: "organicCarbonPercent",
      label: "Organic carbon",
      kind: "entered",
      condition: { field: "sampling", notEquals: "unsampled", label: "sampled batches" },
      mappings: [mapping("weightedOrganicCarbonPercent")],
    },
    {
      // durability-submission-gates.ts skips chemistry only for explicit unsampled batches.
      key: "hToCOrgRatio",
      label: "H:Corg ratio",
      kind: "entered",
      condition: { field: "sampling", notEquals: "unsampled", label: "sampled batches" },
      formFields: [
        "totalHydrogenPercent",
        "organicCarbonPercent",
        "hToCOrgRatio",
      ],
      satisfaction: {
        mode: "anyOf",
        fields: ["hToCOrgRatio"],
        label: "H:Corg ratio",
      },
      mappings: [mapping("weightedHToCorgRatio")],
    },
    {
      // Like H:Corg, Soil Module §3.3 Table 2 checks pooled mean H/C_org < 0.5
      // AND O/C_org < 0.2 on every tier. Missing oxygen cannot count toward the §8.3.1 ≥3 usable
      // replicates (QA 2026-07-25 F-6). durability-submission-gates.ts skips
      // only explicit unsampled batches, including their incidental Samples.
      key: "oToCOrgRatio",
      label: "O:Corg ratio",
      kind: "entered",
      condition: { field: "sampling", notEquals: "unsampled", label: "sampled batches" },
      mappings: [mapping("weightedOToCorgRatio")],
    },
    {
      // Same sampled 1,000-year replicate gate in durability-readiness.ts as TC and IC.
      key: "sReflectanceFraction",
      label: "R₀ readings at or above 2%",
      kind: "entered",
      condition: {
        allOf: [
          { field: "durabilityOption", equals: "1000_year" },
          { field: "sampling", equals: "sampled" },
        ],
        label: "sampled 1,000-year durability",
      },
    },
    {
      // Ag Soils v1.1 "Data Reporting": characterization data reaches the VVB
      // with its raw data. Submission sends a lab report as a Source when one
      // exists (removal-source-bindings.ts `labReport`); a missing one is the
      // non-blocking Check "No lab report on any Sample". List rows load the
      // per-Sample fact; submission loads the batch fact for that Check instead.
      key: "labReport",
      label: "Lab report",
      kind: "derived",
      nonBlocking: true,
      condition: { field: "sampling", equals: "sampled", label: "sampled batches" },
      satisfaction: {
        mode: "equals",
        field: "hasLabReport",
        value: true,
        label: "Uploaded lab report",
      },
      gapDetail: "Upload a lab report to this Sample. You can still submit the Removal.",
    },
  ],
  feedstock: [
    {
      key: "transportLeg",
      gapDetail: "Record a transport leg with a positive distance and load mass",
      label: "Feedstock transport leg",
      kind: "derived",
      // Any usable leg covers this feedstock, including a manually recorded leg.
      formFields: ["transportDistanceKm"],
      satisfaction: {
        mode: "equals",
        field: "hasUsableTransportLeg",
        value: true,
        label: "Usable transport leg",
      },
      mappings: [mapping("feedstockTransportMassDistanceTonneKm")],
    },
    {
      key: "transportDistanceProvenance",
      gapDetail: "Record how the transport distance was obtained",
      label: "Transport distance provenance",
      kind: "derived",
      satisfaction: {
        mode: "anyOf",
        fields: ["transportDistanceSource", "transportLegDistanceSource"],
        label: "Transport distance provenance",
      },
    },
  ],
  transportLeg: [
    {
      key: "distanceKm",
      label: "Transport distance",
      kind: "entered",
      mappings: transportMassDistanceMappings,
    },
    {
      key: "loadMassKg",
      label: "Load mass",
      kind: "entered",
      mappings: transportMassDistanceMappings,
    },
  ],
  facilityEmissionConfig: [
    {
      key: "defaultSoilTemperatureC",
      label: "Reference soil temperature",
      kind: "entered",
      condition: { field: "durabilityOption", equals: "200_year", label: "200-year durability" },
    },
  ],
  feedstockType: [
    {
      key: "isometricFeedstockTypeId",
      label: "Isometric feedstock type",
      kind: "entered",
      condition: { field: "usage", equals: "pyrolysis", label: "pyrolysis usage" },
    },
  ],
  // The kinds below stay out of the Removal submission's entity-readiness
  // walk (which covers production runs, samples, and transport legs); their
  // descriptors drive form/detail badges and the list readiness pills.
  delivery: [
    { key: "vehicleId", label: "Vehicle", kind: "entered", chipOnly: true },
    {
      key: "deliveredWetMassKg",
      label: "Biochar product wet mass",
      kind: "entered",
      mappings: [mapping("biocharTransportMassDistanceTonneKm")],
    },
    {
      // The one-way distance feeds biochar transport tonne·km. Lists carry the
      // effective distance (override, else the recorded pair); the form edits
      // the override.
      key: "effectiveDistanceKm",
      label: "One-way distance",
      kind: "entered",
      formFields: ["distanceKmOverride"],
      satisfaction: {
        mode: "anyOf",
        fields: ["effectiveDistanceKm"],
        label: "One-way distance",
      },
      mappings: [mapping("biocharTransportMassDistanceTonneKm")],
    },
    {
      // Proof of delivery is already a submission blocker (deliveryProofBlocker
      // in entity-readiness.ts, decision #942 q12): chip only, no second gap.
      key: "proofOfDelivery",
      label: "Delivery evidence",
      kind: "derived",
      chipOnly: true,
    },
  ],
  application: [
    // Carbon inputs for the CO2e-stored calculation
    // (lib/calculations/biochar-removal.ts → computeApplicationCo2eStored):
    // dry biochar is allocated proportionally from the selected delivery's
    // tracked dry biochar. Delivery moisture is independent evidence.
    {
      key: "biocharAppliedTons",
      label: "Biochar product applied",
      kind: "entered",
      mappings: [mapping("totalBiocharDryMassKg"), mapping("heldSliceDryMassKg")],
    },
    {
      key: "biocharAppliedDryTons",
      label: "Dry biochar applied",
      kind: "derived",
    },
    {
      // Site values are advisory; submission uses the facility reference.
      key: "soilTemperatureC",
      advisory: "Record the site annual average for comparison with the facility reference temperature. Submission uses the facility reference.",
      label: "Soil temperature",
      kind: "entered",
      condition: {
        field: "durabilityOption",
        equals: "200_year",
        label: "200-year durability",
      },
    },
  ],
  customerLocation: [
    {
      // Stored default distance for the auto-derived biochar distribution
      // leg (a per-delivery `distanceKmOverride` beats it when set).
      key: "facilityDistances",
      label: "Facility distances",
      kind: "entered",
      mappings: [mapping("biocharTransportMassDistanceTonneKm")],
    },
  ],
  supplier: [],
  supplierLocation: [
    {
      // Default-location distance — the preferred stored level for the
      // auto-derived feedstock leg.
      key: "facilityDistances",
      label: "Facility distances",
      kind: "entered",
      mappings: [mapping("feedstockTransportMassDistanceTonneKm")],
    },
  ],
} as const;

const INPUT_TUPLES_BY_SOURCE: InputTuplesBySource = projectInputTuplesBySource();

/**
 * The removal-template inputs a certify field feeds, resolved through the
 * semantic binding catalog from the facts its mappings name.
 */
export function resolveCertifyFieldInputTuples(
  descriptor: CertifyFieldDescriptor,
  tuplesBySource: InputTuplesBySource = INPUT_TUPLES_BY_SOURCE,
): BindingInputTuple[] {
  const seen = new Set<string>();
  const tuples: BindingInputTuple[] = [];
  for (const { source } of descriptor.mappings ?? []) {
    if (!sourceFactAvailable(source)) continue;
    for (const tuple of tuplesBySource[source as keyof InputTuplesBySource] ?? []) {
      const key = `${tuple.groupKey}/${tuple.blueprintKey}/${tuple.inputKey}`;
      if (seen.has(key)) continue;
      seen.add(key);
      tuples.push(tuple);
    }
  }
  return tuples;
}

export function getCertifyFieldDescriptors(
  entityKind: CertifyEntityKind,
): readonly CertifyFieldDescriptor[] {
  return CERTIFY_FIELD_REGISTRY[entityKind];
}

export function getCertifyFieldDescriptor(
  entityKind: CertifyEntityKind,
  key: string,
): CertifyFieldDescriptor | undefined {
  return CERTIFY_FIELD_REGISTRY[entityKind].find((field) => field.key === key);
}

export function isCertifyFormField(
  entityKind: CertifyEntityKind,
  fieldName: string,
  entity?: object,
): boolean {
  return getCertifyFieldDescriptors(entityKind).some((field) => {
    if (field.advisory) return false;
    if (entity && !certifyFieldConditionApplies(field, entity)) return false;
    // Derived descriptors badge only the explicitly-named form inputs that
    // feed the derivation; entered descriptors default to their own key.
    const formFields =
      field.formFields ?? (field.kind === "entered" ? [field.key] : []);
    return formFields.includes(fieldName);
  });
}

export function isCertifyEntityField(
  entityKind: CertifyEntityKind,
  fieldName: string,
  entity?: object,
): boolean {
  return getCertifyFieldDescriptors(entityKind).some((field) => {
    if (field.advisory) return false;
    if (entity && !certifyFieldConditionApplies(field, entity)) return false;
    const satisfactionFields =
      field.satisfaction?.mode === "anyOf" ||
      field.satisfaction?.mode === "allOf"
        ? field.satisfaction.fields
        : field.satisfaction?.mode === "equals"
          ? [field.satisfaction.field]
          : [];
    return (
      field.key === fieldName ||
      field.formFields?.includes(fieldName) ||
      satisfactionFields.includes(fieldName)
    );
  });
}

export function certificationDetailField(
  entityKind: CertifyEntityKind,
  fieldName: string,
  entity?: object,
): { certifyRequired: boolean } {
  return { certifyRequired: isCertifyEntityField(entityKind, fieldName, entity) };
}

/** Shared applicability rule for readiness and contextual form and detail chips. */
export function certifyFieldConditionApplies(
  descriptor: CertifyFieldDescriptor,
  entity: object,
): boolean {
  const values = entity as Record<string, unknown>;
  if (!descriptor.condition) return true;
  const applies = (condition: CertifyFieldComparison) =>
    "notEquals" in condition
      ? values[condition.field] !== condition.notEquals
      : values[condition.field] === condition.equals;
  if ("allOf" in descriptor.condition) {
    return descriptor.condition.allOf.every(applies);
  }
  return applies(descriptor.condition);
}
