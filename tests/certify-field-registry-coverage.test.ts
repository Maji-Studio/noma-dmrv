import { describe, expect, it } from "vitest";
import {
  AGGREGATED_PRODUCTION_DATA_KEYS,
  CERTIFY_FIELD_REGISTRY,
  resolveCertifyFieldInputTuples,
  isCertifyFormField,
} from "@/lib/certification/certify-field-registry";
import {
  INPUT_MAPPING,
  lookupInputMapping,
} from "@/lib/isometric/transformers/datapoint";

function inputMappingSources(): Set<string> {
  const sources = new Set<string>();
  for (const blueprints of Object.values(INPUT_MAPPING)) {
    for (const inputs of Object.values(blueprints)) {
      for (const mapping of Object.values(inputs)) {
        sources.add(String(mapping.source));
      }
    }
  }
  return sources;
}

function registrySources(): Set<string> {
  const sources = new Set<string>();
  for (const descriptors of Object.values(CERTIFY_FIELD_REGISTRY)) {
    for (const descriptor of descriptors) {
      for (const mapping of descriptor.mappings ?? []) {
        sources.add(String(mapping.source));
      }
    }
  }
  return sources;
}

describe("CERTIFY_FIELD_REGISTRY drift guard", () => {
  it("covers every source submitted through INPUT_MAPPING", () => {
    const submittedSources = inputMappingSources();
    const coveredSources = registrySources();

    expect(
      [...submittedSources].filter((source) => !coveredSources.has(source)),
    ).toEqual([]);
  });

  it("maps delivery wet mass and distance to transport and applied mass to dry biochar", () => {
    const applied = CERTIFY_FIELD_REGISTRY.application.find(field => field.key === "biocharAppliedTons")!;
    const delivered = CERTIFY_FIELD_REGISTRY.delivery.find(field => field.key === "deliveredWetMassKg")!;
    const distance = CERTIFY_FIELD_REGISTRY.customerLocation.find(field => field.key === "facilityDistances")!;
    expect(delivered.mappings).toEqual([expect.objectContaining({ source: "biocharTransportMassDistanceTonneKm" })]);
    expect(resolveCertifyFieldInputTuples(delivered)).not.toEqual([]);
    expect(resolveCertifyFieldInputTuples(delivered)).toEqual(resolveCertifyFieldInputTuples(distance));
    expect(applied.mappings).toEqual([{ source: "totalBiocharDryMassKg" }, { source: "heldSliceDryMassKg" }]);
    expect(resolveCertifyFieldInputTuples(applied)).not.toEqual([]);
  });

  it("only points at AggregatedProductionData keys", () => {
    const validSources = new Set<string>(AGGREGATED_PRODUCTION_DATA_KEYS);
    const coveredSources = registrySources();

    expect(
      [...coveredSources].filter((source) => !validSources.has(source)),
    ).toEqual([]);
  });

  it("resolves each field's input tuples to mappings that submit its sources", () => {
    const mismatches: string[] = [];

    for (const [entityKind, descriptors] of Object.entries(
      CERTIFY_FIELD_REGISTRY,
    )) {
      for (const descriptor of descriptors) {
        const fieldSources = new Set<string>(
          (descriptor.mappings ?? []).map((mapping) => mapping.source),
        );
        for (const inputTuple of resolveCertifyFieldInputTuples(descriptor)) {
          const tupleKey = `${inputTuple.groupKey}/${inputTuple.blueprintKey}/${inputTuple.inputKey}`;
          const mapping = lookupInputMapping(
            inputTuple.groupKey,
            inputTuple.blueprintKey,
            inputTuple.inputKey,
          );
          const submitted = mapping
            ? [mapping.source, ...Object.values(mapping.sourceByComponent ?? {})]
            : [];
          if (!submitted.some((source) => fieldSources.has(source))) {
            mismatches.push(`${entityKind}.${descriptor.key}: ${tupleKey}`);
          }
        }
      }
    }

    expect(mismatches).toEqual([]);
  });
});


describe("conditional master-data certification fields", () => {
  it("requires the facility reference soil temperature only for 200-year durability", () => {
    expect(isCertifyFormField("facilityEmissionConfig", "defaultSoilTemperatureC", { durabilityOption: "200_year" })).toBe(true);
    expect(isCertifyFormField("facilityEmissionConfig", "defaultSoilTemperatureC", { durabilityOption: "1000_year" })).toBe(false);
  });

  it("requires a registry feedstock mapping only for pyrolysis usage", () => {
    expect(isCertifyFormField("feedstockType", "isometricFeedstockTypeId", { usage: "pyrolysis" })).toBe(true);
    expect(isCertifyFormField("feedstockType", "isometricFeedstockTypeId", { usage: "blend" })).toBe(false);
  });
});
