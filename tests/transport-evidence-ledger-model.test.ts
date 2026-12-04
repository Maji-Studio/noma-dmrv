/**
 * Pure unit tests for `buildLedgerModel` — the render-agnostic core of the
 * transport evidence ledger. Asserts that displayed rows can be rounded while
 * subtotals still match the canonical registry scalar, plus distance-basis
 * normalisation, missing-mass handling, ref numbering, and the always-three-
 * categories shape. No renderer, no I/O.
 */
import { describe, expect, it } from "vitest";
import {
  buildLedgerModel,
} from "@/lib/certification/evidence-ledger/build-model";
import type { RemovalSubmissionContext } from "@/lib/certification/certify-context-types";
import { transportLedgerModels } from "@/lib/certification/evidence-ledger-models";
import { buildCreateDatapointRequest, type BuildCreateDatapointArgs } from "@/lib/isometric/transformers/datapoint";
import { deliveryComponentFigures } from "@/lib/certification/delivery-component-figures";
import type { LineContract } from "@/lib/isometric/template-observations/line-sources";
import { generatedEvidenceFacts, compareGeneratedEvidenceFacts } from "@/lib/certification/generated-evidence-facts";
import type { TransportLeg } from "@/db/schema";
import type { TransportLegsByCategory } from "@/lib/isometric/utils/aggregation";

function leg(overrides: Partial<TransportLeg>): TransportLeg {
  return {
    id: "leg-x",
    entityType: "feedstock",
    entityId: "ent-x",
    originName: "Origin Co.",
    originGpsLatitude: -3.286,
    originGpsLongitude: 37.157,
    destinationName: "Facility",
    destinationGpsLatitude: -3.348,
    destinationGpsLongitude: 37.34,
    // One way; every leg counts its round trip, so t·km use 10 km.
    distanceKm: 5,
    distanceSource: "map_estimate",
    transportMethodType: "road",
    vehicleType: "Heavy truck",
    modelYear: null,
    loadMassKg: 1000,
    calculationMethodType: "distance_based",
    isDerived: false,
    ...overrides,
  } as unknown as TransportLeg;
}

function emptyCategories(): TransportLegsByCategory {
  return { feedstock: [], biochar: [], sample: [] };
}

const META = {
  memberBatchCodes: "CB-26-001",
  organizationName: "Example Carbon",
  facilityName: "Dark Earth Hub",
  externalProjectId: "prj_TEST",
  generatedAtIso: "2026-06-19T00:00:00.000Z",
};

describe("buildLedgerModel", () => {
  it("computes per-leg t·km as round-trip distance × loadMassKg ÷ 1000, rounded to 2dp", () => {
    const model = buildLedgerModel({
      ...META,
      legsByCategory: {
        ...emptyCategories(),
        feedstock: [leg({ distanceKm: 17, loadMassKg: 4500 })],
      },
    });
    // (17 × 2) * 4500 / 1000 = 153
    expect(model.categories.find((c) => c.key === "feedstock")!.legs[0].tkm).toBe(
      153,
    );
  });

  it("carries the one-way and the counted round-trip distance, reconciling to the subtotal", () => {
    const model = buildLedgerModel({
      ...META,
      legsByCategory: {
        ...emptyCategories(),
        feedstock: [leg({ distanceKm: 34, loadMassKg: 4500 })],
      },
    });
    const cat = model.categories.find((c) => c.key === "feedstock")!;
    // Round trip: distance counted as 68 (34 × 2), t·km = 68 × 4.5 = 306.
    expect(cat.legs[0].oneWayDistanceKm).toBe(34);
    expect(cat.legs[0].distanceKm).toBe(68);
    expect(cat.legs[0].tkm).toBe(306);
    expect(cat.subtotalTkm).toBe(306);
  });

  it("counts a delivery the Mafinga seed used to set one way as a round trip", () => {
    // Seeded coffee farm delivery: 240 km one way, 800 kg dry biochar. It used
    // to count 240 km (192 t·km); every leg now counts 480 km.
    const model = buildLedgerModel({
      ...META,
      legsByCategory: {
        ...emptyCategories(),
        biochar: [leg({ entityType: "biochar", distanceKm: 240, loadMassKg: 800 })],
      },
    });
    const bio = model.categories.find((c) => c.key === "biochar")!;
    expect(bio.legs[0].distanceKm).toBe(480);
    expect(bio.legs[0].tkm).toBe(384);
    expect(bio.subtotalTkm).toBe(384);
  });

  it("sets subtotal from the canonical raw-sum scalar, not Σ rounded rows", () => {
    const model = buildLedgerModel({
      ...META,
      legsByCategory: {
        feedstock: [
          leg({ id: "leg-1", distanceKm: 0.5, loadMassKg: 5 }), // row display 0.01
          leg({ id: "leg-2", distanceKm: 0.5, loadMassKg: 5 }), // row display 0.01
        ],
        biochar: [leg({ distanceKm: 16, loadMassKg: 2000 })],
        sample: [leg({ distanceKm: 41, loadMassKg: 5 })],
      },
    });
    const feed = model.categories.find((c) => c.key === "feedstock")!;
    const bio = model.categories.find((c) => c.key === "biochar")!;
    const samp = model.categories.find((c) => c.key === "sample")!;
    expect(feed.legs.map((l) => l.tkm)).toEqual([0.01, 0.01]);
    expect(feed.displayedRowSumTkm).toBe(0.02);
    expect(feed.subtotalTkm).toBe(0.01);
    expect(feed.roundingAdjustmentTkm).toBe(-0.01);
    expect(bio.subtotalTkm).toBe(64);
    // Omit reconciliation-only state so unaffected ledger content hashes stay stable.
    expect("displayedRowSumTkm" in bio).toBe(false);
    expect(bio.roundingAdjustmentTkm).toBeUndefined();
    expect(samp.subtotalTkm).toBe(0.41);
    expect(model.totalTkm).toBe(0.01 + 64 + 0.41);
    expect(model.totalLegs).toBe(4);
  });

  it("treats missing load mass as 0 t·km and flags it", () => {
    const model = buildLedgerModel({
      ...META,
      legsByCategory: {
        ...emptyCategories(),
        feedstock: [leg({ distanceKm: 50, loadMassKg: null })],
      },
    });
    const l = model.categories.find((c) => c.key === "feedstock")!.legs[0];
    expect(l.tkm).toBe(0);
    expect(l.massMissing).toBe(true);
    expect(l.loadMassKg).toBe(0);
  });

  it("treats zero load mass as 0 t·km and flags it", () => {
    const model = buildLedgerModel({
      ...META,
      legsByCategory: {
        ...emptyCategories(),
        feedstock: [leg({ distanceKm: 50, loadMassKg: 0 })],
      },
    });
    const l = model.categories.find((c) => c.key === "feedstock")!.legs[0];
    expect(l.tkm).toBe(0);
    expect(l.massMissing).toBe(true);
    expect(l.loadMassKg).toBe(0);
  });

  it("normalises the distance basis from isDerived + distanceSource", () => {
    const model = buildLedgerModel({
      ...META,
      legsByCategory: {
        feedstock: [
          leg({ isDerived: true, distanceSource: "manual" }), // derived wins
          leg({ isDerived: false, distanceSource: "manual" }),
          leg({ isDerived: false, distanceSource: "document" }),
          leg({ isDerived: false, distanceSource: "map_estimate" }),
        ],
        biochar: [],
        sample: [],
      },
    });
    const bases = model.categories
      .find((c) => c.key === "feedstock")!
      .legs.map((l) => l.basis);
    expect(bases).toEqual([
      "Map · derived",
      "Map · manual",
      "Document",
      "Map · estimate",
    ]);
  });

  it("numbers legs per category with the category ref prefix and capitalises mode", () => {
    const model = buildLedgerModel({
      ...META,
      legsByCategory: {
        feedstock: [leg({}), leg({})],
        biochar: [leg({ entityType: "biochar", transportMethodType: "rail" })],
        sample: [leg({ entityType: "sample" })],
      },
    });
    expect(
      model.categories.find((c) => c.key === "feedstock")!.legs.map((l) => l.ref),
    ).toEqual(["FL-01", "FL-02"]);
    expect(model.categories.find((c) => c.key === "biochar")!.legs[0].ref).toBe(
      "BL-01",
    );
    expect(model.categories.find((c) => c.key === "sample")!.legs[0].ref).toBe(
      "SL-01",
    );
    expect(model.categories.find((c) => c.key === "biochar")!.legs[0].mode).toBe(
      "Rail",
    );
  });

  it("always returns three categories, even when empty", () => {
    const model = buildLedgerModel({ ...META, legsByCategory: emptyCategories() });
    expect(model.categories.map((c) => c.key)).toEqual([
      "feedstock",
      "biochar",
      "sample",
    ]);
    expect(model.totalLegs).toBe(0);
    expect(model.totalTkm).toBe(0);
    expect(model.categories.every((c) => c.subtotalTkm === 0)).toBe(true);
  });

  it("passes through caller metadata verbatim", () => {
    const model = buildLedgerModel({ ...META, legsByCategory: emptyCategories() });
    expect(model.memberBatchCodes).toBe("CB-26-001");
    expect(model.facilityName).toBe("Dark Earth Hub");
    expect(model.externalProjectId).toBe("prj_TEST");
    expect(model.generatedAtIso).toBe("2026-06-19T00:00:00.000Z");
  });

  it("refuses an incomplete delivery instead of displaying a zero subtotal", () => {
    expect(() => buildLedgerModel({ ...META, legsByCategory: {
      ...emptyCategories(), biochar: [leg({ distanceKm: 0, loadMassKg: 25 })],
    } })).toThrow(/distance/);
  });

  // Biochar rows already carry the immutable wet application loads (#1021).
  describe("attributed delivery loads", () => {
    const attributedLegs: TransportLegsByCategory = {
      feedstock: [leg({ id: "leg-f", distanceKm: 25, loadMassKg: 1000 })], // 50
      biochar: [leg({ id: "leg-b", distanceKm: 5, loadMassKg: 1000 })], // 10
      sample: [leg({ id: "leg-s", distanceKm: 10, loadMassKg: 500 })], // 10
    };

    it("reconciles all category subtotals to their leg sums", () => {
      const model = buildLedgerModel({
        ...META,
        legsByCategory: attributedLegs,
      });
      const feed = model.categories.find((c) => c.key === "feedstock")!;
      const bio = model.categories.find((c) => c.key === "biochar")!;
      const samp = model.categories.find((c) => c.key === "sample")!;
      // PRODUCTION-bucket categories: raw sums, no scaling detail.
      expect(feed.subtotalTkm).toBe(50);
      expect(samp.subtotalTkm).toBe(10);
      // DELIVERY bucket: sum the already-attributed rows.
      expect(bio.subtotalTkm).toBe(10);
      // The grand total sums the RECONCILED subtotals (matches submission).
      expect(model.totalTkm).toBe(50 + 10 + 10);
    });

    it("rounds the canonical unrounded delivery total", () => {
      const model = buildLedgerModel({
        ...META,
        legsByCategory: {
          ...emptyCategories(),
          biochar: [leg({ distanceKm: 5.0025, loadMassKg: 1000 })],
        },
      });
      const bio = model.categories.find((c) => c.key === "biochar")!;

      expect(bio.subtotalTkm).toBe(10.01);
    });

  });
});

describe("transport component ledgers", () => {
  const owner = { scope: "operating", entryPolicy: "none", origin: "reviewed", automaticSource: "delivery-transport" } as const;
  const components = ["trike", "truck"].map(id => ({
    id, display_name: `Delivery by ${id}`, inputs: [{ type: "monitored", input_key: "mass_distance" }],
  }));
  function context() {
    return {
      removalTemplate: { groups: [{ key: "biochar-transport", components }] },
      mapping: { externalProjectId: "project" }, memberBatches: [{ id: "batch", code: "CB-1" }], batchesWithSamples: [],
      lineSources: { trike: { ...owner, vehicleTypes: ["trike"] }, truck: { ...owner, vehicleTypes: ["truck"] } },
      transportLegs: { ...emptyCategories(), biochar: [
        { ...leg({ id: "sent", vehicleType: "truck", loadMassKg: 126.67 }), countedComponentId: "trike" },
        leg({ id: "draft", vehicleType: "truck", loadMassKg: 19392 }),
      ] },
    } as unknown as RemovalSubmissionContext;
  }

  function deliveryDatapoint(ctx: RemovalSubmissionContext, componentId: string, entryContribution?: BuildCreateDatapointArgs["entryContribution"]) {
    return buildCreateDatapointRequest({
      groupKey: "biochar-transport", componentBlueprintKey: "mass_distance_based_ci_emissions",
      componentId, lineContract: ctx.lineSources[componentId], entryContribution,
      rtcInput: { display_name: "Mass and distance", datapoint_id: null, type: "monitored", input_key: "mass_distance", quantity_kind: "mass_distance" },
      blueprintInput: { description: "Mass and distance", data_shape: "SCALAR", input_key: "mass_distance", quantity_kind: "mass_distance", compatible_unit: "tonne * km" },
      agg: {
        sourceProductionRunIds: [], warnings: [], earliestStartTime: new Date(0), latestEndTime: new Date(0),
        weightedOrganicCarbonPercent: null, weightedHToCorgRatio: null, weightedOToCorgRatio: null,
        totalBiocharDryMassKg: 0, totalFeedstockDryMassKg: 0, totalStartupDieselLitres: 0,
        totalGensetDieselLitres: 0, totalDieselLitres: 0, totalElectricityKwh: 0,
        feedstockTransportMassDistanceTonneKm: null, sampleTransportMassDistanceTonneKm: null,
        deliveryComponentFigures: deliveryComponentFigures(ctx.lineSources, ctx.transportLegs.biochar),
        biocharTransportMassDistanceTonneKm: 195.1867,
      },
      projectId: "project", supplierRefId: componentId,
    });
  }

  it("reconciles each delivery ledger to its submitted automatic figure, including a retained trip", () => {
    const ctx = context();
    const ledgers = transportLedgerModels(ctx, null, META.generatedAtIso, META.organizationName);
    expect(ledgers.map(({ model }) => model.totalTkm)).toEqual([1.2667, 193.92]);
    for (const { component, model } of ledgers) {
      const { quantity } = deliveryDatapoint(ctx, component.id);
      expect(model).toMatchObject({ component, totalLegs: 1, totalTkm: quantity.magnitude,
        submittedMagnitude: String(quantity.magnitude), categories: [{ key: "biochar", name: "Biochar distribution", subtotalTkm: quantity.magnitude }] });
    }
    const before = generatedEvidenceFacts(ctx);
    ctx.transportLegs.biochar[0].countedComponentId = "truck";
    expect(compareGeneratedEvidenceFacts(generatedEvidenceFacts(ctx), before).changed).toEqual([{ kind: "transport_evidence_ledger" }]);
  });

  it.each([
    { ...owner, entryPolicy: "additive", vehicleTypes: ["trike"] },
    { scope: "operating", origin: "reviewed", entryPolicy: "additive", vehicleMappingEntry: true },
  ] satisfies LineContract[])("reconciles a Trike trip and its manual mass-distance entry to the sent datapoint (%j)", trike => {
    const ctx = context();
    ctx.lineSources.trike = trike;
    const value = { magnitude: "0.4068", unit: "km * tonne" };
    const input = { componentId: "trike", inputKey: "mass_distance", value };
    ctx.removalEntryContext = { observationId: "observation", semanticFingerprint: "fingerprint", lineFileEvidence: [], contributions: {
      inputs: [input], manifest: [{ componentId: "trike", inputKey: "mass_distance", entries: [
        { entryId: "manual", creditBatchId: "batch", contentRevision: 1, kind: "value", value, evidenceDocumentIds: ["file"] },
      ] }],
      entrySet: [{ entryId: "manual", contentRevision: 1 }], selectedEntryIds: ["manual"], sentSingleComponentIds: [], blockers: [],
    } };
    const ledgers = () => transportLedgerModels(ctx, null, META.generatedAtIso, META.organizationName);
    const models = ledgers();
    const { quantity } = deliveryDatapoint(ctx, "trike", value);

    expect(quantity.magnitude).toBe(1.6735);
    expect(models.find(({ component }) => component.id === "trike")?.model).toMatchObject({
      totalTkm: quantity.magnitude, submittedMagnitude: String(quantity.magnitude),
      manualEntries: { count: 1, tkm: 0.4068 },
      categories: [{ subtotalTkm: 1.2667, legs: [{ tkmMagnitude: "1.2667" }] }],
    });
    // Exact rows add up to the sent figure, so no rounding row is needed.
    expect(models.find(({ component }) => component.id === "trike")?.model.categories[0].roundingAdjustmentMagnitude).toBeUndefined();
    expect(models.find(({ component }) => component.id === "truck")?.model.manualEntries).toBeUndefined();

    value.unit = "km";
    expect(ledgers).toThrow("The manual transport entries could not be converted to tonne·km.");
    value.unit = "km * tonne";
    ctx.transportLegs.biochar.shift();
    expect(ledgers().map(({ component }) => component.id)).toEqual(["truck"]);
  });

  it("includes every trip for a single unfiltered owner and omits empty components", () => {
    const ctx = context();
    ctx.lineSources = { truck: owner };
    ctx.transportLegs.biochar[0].countedComponentId = "truck";
    const ledgers = transportLedgerModels(ctx, null, META.generatedAtIso, META.organizationName);
    expect(ledgers.map(({ model }) => [model.component?.id, model.totalLegs, model.totalTkm])).toEqual([["truck", 2, 195.1867]]);
  });
});
