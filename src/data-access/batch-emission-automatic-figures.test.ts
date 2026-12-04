import { removalTemplateSetupHref, removalTemplatesSettingsHref } from "@/lib/certification/links";
import { buildBatchEmissionLines, displacedTripPreviewGaps } from "@/lib/read-models/batches-emission-lines";
import { balanceSentence, buildCo2eBalance } from "@/components/emissions/co2e-balance-model";
import type { EntryObservation } from "@/lib/certification/emission-entry-rules";
import { deriveRemovalEmissionLines } from "@/lib/certification/removal-emission-lines";
import { sumBatchCo2ePreview } from "@/lib/certification/emission-co2e-preview";
import { deriveBatchEmissionLines } from "@/lib/certification/emission-lines";
import { sumFigures } from "@/lib/certification/emission-figures";
import { getTransportFeedstockCountedRemovals } from "./certification-lineage-guards";
vi.mock("./certification-lineage-guards", () => ({ getTransportFeedstockCountedRemovals: vi.fn() }));
import { beforeEach, expect, it, vi } from "vitest";
import { makeTestOrgContext } from "../../tests/helpers/test-org";
vi.mock("@/data-access/utils", () => ({ requireOrgScope: vi.fn(), requireOrgFacility: vi.fn() }));
vi.mock("@/data-access/credit-batches", () => ({ getCreditBatchById: vi.fn() }));
vi.mock("@/data-access/credit-batch-accounting", () => ({ loadCreditBatchRollups: vi.fn() }));
vi.mock("@/data-access/production-runs", () => ({ getProductionRunsForCertification: vi.fn() }));
vi.mock("@/data-access/credit-batch-samples", () => ({ getSamplesByCreditBatchIds: vi.fn() }));
vi.mock("@/data-access/transport-legs", () => ({ getTransportLegsForEntities: vi.fn() }));
vi.mock("@/data-access/biochar-delivery-transport", () => ({ loadBiocharDeliveryTransportLegs: vi.fn() }));
vi.mock("@/data-access/feedstock-transport-ownership", () => ({ getFeedstockTransportOwnerBatches: vi.fn(), getFeedstockTransportOwners: vi.fn() }));
vi.mock("@/data-access/emission-automatic-masses", () => ({ getEmissionAutomaticMasses: vi.fn() }));
vi.mock("./credit-batch-emission-contributors", () => ({ loadBatchEmissionContributors: vi.fn() }));
import { loadBatchEmissionContributors } from "./credit-batch-emission-contributors";
import { loadCreditBatchRollups } from "@/data-access/credit-batch-accounting";
import { getProductionRunsForCertification } from "@/data-access/production-runs";
import { getSamplesByCreditBatchIds } from "@/data-access/credit-batch-samples";
import { getTransportLegsForEntities } from "@/data-access/transport-legs";
import { loadBiocharDeliveryTransportLegs } from "@/data-access/biochar-delivery-transport";
import { getEmissionAutomaticMasses } from "@/data-access/emission-automatic-masses";
import { getFeedstockTransportOwnerBatches, getFeedstockTransportOwners } from "@/data-access/feedstock-transport-ownership";
import { loadBatchesEmissionAutomaticFacts } from "./batch-emission-automatic-figures";

const ctx = makeTestOrgContext();
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getTransportFeedstockCountedRemovals).mockResolvedValue(new Map());
  vi.mocked(loadBatchEmissionContributors).mockResolvedValue({});
  vi.mocked(loadCreditBatchRollups).mockResolvedValue(Object.fromEntries(["a", "b"].map((id) => [id, {
    batch: { id, productionEmissionsClaimedByRemovalId: null },
    lineageFacts: {
      runs: [{ id, feedstocks: [{ id: "feedstock", ownsTransport: true }, { id: "feedstock", ownsTransport: true }] }],
      applications: [{ id: "application", sourceAllocation: { allocatedDryMassKg: 1.1 } },
        { id: "application", sourceAllocation: { allocatedDryMassKg: 2.2 } },
        { id: "second-application", sourceAllocation: { allocatedDryMassKg: 3.3 } }],
      runForwards: { [id]: [{ id: "product", deliveries: [{ id: "delivery", code: "DL-1", wetMassKg: id === "a" ? "100.1" : "200.2" }] }] },
    },
  }])) as never);
  vi.mocked(getProductionRunsForCertification).mockResolvedValue([
    { id: "a", electricityKwh: 12 }, { id: "b", electricityKwh: null },
  ] as never);
  vi.mocked(getSamplesByCreditBatchIds).mockResolvedValue([]);
  vi.mocked(getTransportLegsForEntities).mockImplementation(async (_ctx, kind) => kind === "feedstock"
    ? [{ id: "leg", entityId: "feedstock", loadMassKg: 100, distanceKm: 2 }] as never : []);
  vi.mocked(loadBiocharDeliveryTransportLegs).mockResolvedValue([
    { id: "delivery", entityId: "delivery", loadMassKg: 999, distanceKm: 10 },
  ] as never);
  vi.mocked(getEmissionAutomaticMasses).mockResolvedValue({ runs: {}, legs: { leg: "100" } });
  vi.mocked(getFeedstockTransportOwnerBatches).mockResolvedValue(new Map());
});

it("counts unique records and retains batch delivery shares with a constant number of reads", async () => {
  const facts = await loadBatchesEmissionAutomaticFacts(ctx, ["a", "b"]);
  expect(facts.a.automaticRecordCounts).toMatchObject({ "run-electricity": 1, "feedstock-transport": 1, "delivery-transport": 1, sequestration: 2, "safety-margin": 2, "biochar-dry-mass": 1 });
  expect(facts.a.automaticFigures["safety-margin"]).toEqual({ magnitude: "6.6", unit: "kg" });
  expect(facts.a.automaticFigures["run-electricity"]).toEqual({ magnitude: "12", unit: "kWh" });
  expect(facts.b.automaticFigures["run-electricity"]).toBeNull();
  expect(facts.a.automaticFigures["delivery-transport"]).toEqual({ magnitude: "1.001", unit: "km * tonne" });
  expect(facts.b.automaticFigures["delivery-transport"]).toEqual({ magnitude: "2.002", unit: "km * tonne" });
  expect(loadCreditBatchRollups).toHaveBeenCalledExactlyOnceWith(ctx, ["a", "b"], { includeRunForwards: true }, expect.anything());
  expect(getProductionRunsForCertification).toHaveBeenCalledExactlyOnceWith(ctx, ["a", "b"], expect.anything());
  expect(getTransportLegsForEntities).toHaveBeenCalledExactlyOnceWith(ctx, "feedstock", ["feedstock"], expect.anything());
  expect(getSamplesByCreditBatchIds).not.toHaveBeenCalled();
  expect(facts.a.automaticRecordCounts?.["sample-transport"]).toBe(0);
  expect(facts.a.automaticFigures["sample-transport"]).toBeNull();
  expect(getFeedstockTransportOwners).not.toHaveBeenCalled();
  expect(loadBiocharDeliveryTransportLegs).toHaveBeenCalledTimes(1);
  expect(getEmissionAutomaticMasses).toHaveBeenCalledTimes(1);
});

it("keeps known feedstock transport when another owned feedstock lacks a leg", async () => {
  vi.mocked(loadCreditBatchRollups).mockResolvedValue({ a: { batch: { id: "a", productionEmissionsClaimedByRemovalId: null }, lineageFacts: {
    runs: [{ id: "a", feedstocks: [{ id: "feedstock", ownsTransport: true }, { id: "missing", ownsTransport: true }] }],
    applications: [], runForwards: {},
  } } } as never);

  const facts = await loadBatchesEmissionAutomaticFacts(ctx, ["a"]);

  expect(facts.a.automaticFigures["feedstock-transport"]).toEqual({ magnitude: "0.2", unit: "km * tonne" });
  expect(facts.a.automaticSourcesWithMissingReadings).toContain("feedstock-transport");
  expect(getTransportLegsForEntities).toHaveBeenCalledExactlyOnceWith(ctx, "feedstock", ["feedstock", "missing"], expect.anything());
});

it("keeps delivery counts when their figure is unknown and leaves other figures readable", async () => {
  vi.mocked(loadCreditBatchRollups).mockResolvedValue({ a: { batch: { id: "a", productionEmissionsClaimedByRemovalId: null }, lineageFacts: {
    runs: [{ id: "a", feedstocks: [] }], applications: [],
    runForwards: { a: [{ id: "product", deliveries: [{ id: "delivery", code: "DL-1", wetMassKg: null }] }] },
  } } } as never);
  const facts = await loadBatchesEmissionAutomaticFacts(ctx, ["a"]);
  expect(facts.a.automaticRecordCounts?.["delivery-transport"]).toBe(1);
  expect(facts.a.automaticFigures["delivery-transport"]).toBeNull();
  expect(facts.a.automaticFigures["run-electricity"]?.magnitude).toBe("12");
});

it("threads the supplied transaction to every automatic-facts reader", async () => {
  const tx = {} as Parameters<typeof loadBatchesEmissionAutomaticFacts>[3];
  await loadBatchesEmissionAutomaticFacts(ctx, ["a", "b"], {}, tx);
  expect(loadBatchEmissionContributors).toHaveBeenCalledExactlyOnceWith(ctx, ["a", "b"], tx, { failedOnly: true, includeArchived: true });
  for (const reader of [loadCreditBatchRollups, getProductionRunsForCertification, getSamplesByCreditBatchIds,
    getTransportLegsForEntities, loadBiocharDeliveryTransportLegs, getEmissionAutomaticMasses]) {
    for (const call of vi.mocked(reader).mock.calls) expect(call.at(-1)).toBe(tx);
  }
});

it("does not count or request earlier-run transport in a later batch", async () => {
  vi.mocked(loadCreditBatchRollups).mockResolvedValue({ b: { batch: { id: "b", productionEmissionsClaimedByRemovalId: null }, lineageFacts: {
    runs: [{ id: "b", feedstocks: [{ id: "earlier", ownsTransport: false }] }],
    applications: [], runForwards: {},
  } } } as never);
  const facts = await loadBatchesEmissionAutomaticFacts(ctx, ["b"]);
  expect(getTransportLegsForEntities).toHaveBeenCalledExactlyOnceWith(ctx, "feedstock", [], expect.anything());
  expect(facts.b.automaticRecordCounts?.["feedstock-transport"]).toBe(0);
});

it("names the other batches that count an owned-elsewhere batch's transport", async () => {
  vi.mocked(loadCreditBatchRollups).mockResolvedValue({ b: { batch: { id: "b", productionEmissionsClaimedByRemovalId: null }, lineageFacts: {
    runs: [{ id: "b", feedstocks: [{ id: "f1", ownsTransport: false }, { id: "f2", ownsTransport: false }] }],
    applications: [], runForwards: {},
  } } } as never);
  vi.mocked(getFeedstockTransportOwnerBatches).mockResolvedValue(new Map([
    ["f1", [{ creditBatchId: "x", code: "CB-26-002" }]],
    ["f2", [{ creditBatchId: "y", code: "CB-26-001" }]],
  ]));
  const facts = await loadBatchesEmissionAutomaticFacts(ctx, ["b"]);
  expect(getFeedstockTransportOwnerBatches).toHaveBeenCalledExactlyOnceWith(ctx, ["f1", "f2"], expect.anything());
  expect(facts.b.feedstockTransportCountedOn).toEqual([
    { creditBatchId: "y", code: "CB-26-001" }, { creditBatchId: "x", code: "CB-26-002" },
  ]);
  expect(facts.b.automaticFigures["feedstock-transport"]).toEqual({ magnitude: "0", unit: "km * tonne" });
  expect(facts.b.automaticSourcesWithMissingReadings).not.toContain("feedstock-transport");
});


it("adds failed production inputs without adding failed output to material figures", async () => {
  vi.mocked(loadBatchEmissionContributors).mockResolvedValue({ a: {
    materialMembers: [], failedContributors: [{ runId: "failed", creditBatchId: "a", feedstockIds: ["failed-feedstock"] }],
  } } as never);
  vi.mocked(getFeedstockTransportOwners).mockResolvedValue(new Map([["failed-feedstock", "failed"]]));
  vi.mocked(getProductionRunsForCertification).mockResolvedValue([
    { id: "a", electricityKwh: 12 }, { id: "failed", electricityKwh: 5 },
  ] as never);
  vi.mocked(getEmissionAutomaticMasses).mockResolvedValue({ runs: {
    a: { id: "a", feedstockMassDryKg: "10", biocharDryMassKg: "3" },
    failed: { id: "failed", feedstockMassDryKg: "20", biocharDryMassKg: "99" },
  }, legs: {} });
  const facts = await loadBatchesEmissionAutomaticFacts(ctx, ["a"]);
  expect(facts.a.automaticFigures["run-electricity"]?.magnitude).toBe("17");
  expect(facts.a.automaticFigures["feedstock-dry-mass"]?.magnitude).toBe("30");
  expect(facts.a.automaticFigures["biochar-dry-mass"]?.magnitude).toBe("3");
  expect(facts.a.automaticRecordCounts?.["run-electricity"]).toBe(2);
  expect(getTransportLegsForEntities).toHaveBeenCalledExactlyOnceWith(ctx, "feedstock", ["feedstock", "failed-feedstock"], expect.anything());
});

it("retains failed-run electricity for an archived batch", async () => {
  vi.mocked(loadCreditBatchRollups).mockResolvedValue({ a: {
    batch: { id: "a", archivedAt: new Date("2026-11-01"), productionEmissionsClaimedByRemovalId: null },
    lineageFacts: { runs: [{ id: "a", feedstocks: [] }], applications: [], runForwards: {} },
  } } as never);
  vi.mocked(loadBatchEmissionContributors).mockImplementation(async (_ctx, _ids, _reader, options) =>
    options?.includeArchived ? { a: {
      materialMembers: [], failedContributors: [{ runId: "failed", creditBatchId: "a", feedstockIds: [] }],
    } } as never : {});
  vi.mocked(getFeedstockTransportOwners).mockResolvedValue(new Map());
  vi.mocked(getProductionRunsForCertification).mockResolvedValue([
    { id: "a", electricityKwh: 12 }, { id: "failed", electricityKwh: 5 },
  ] as never);

  const facts = await loadBatchesEmissionAutomaticFacts(ctx, ["a"]);

  expect(facts.a.automaticFigures["run-electricity"]).toEqual({ magnitude: "17", unit: "kWh" });
  expect(facts.a.automaticRecordCounts?.["run-electricity"]).toBe(2);
});


it("excludes failed-owned transport already counted by another Removal", async () => {
  vi.mocked(loadCreditBatchRollups).mockResolvedValue({ a: { batch: { id: "a", productionEmissionsClaimedByRemovalId: null }, lineageFacts: {
    runs: [], applications: [], runForwards: {},
  } } } as never);
  vi.mocked(loadBatchEmissionContributors).mockResolvedValue({ a: {
    materialMembers: [], failedContributors: [{ runId: "failed", creditBatchId: "a", feedstockIds: ["failed-feedstock"] }],
  } } as never);
  vi.mocked(getFeedstockTransportOwners).mockResolvedValue(new Map([["failed-feedstock", "failed"]]));
  vi.mocked(getTransportFeedstockCountedRemovals).mockResolvedValue(new Map([["failed-feedstock", new Set(["other-removal"])]]));
  const facts = await loadBatchesEmissionAutomaticFacts(ctx, ["a"]);
  expect(getTransportLegsForEntities).toHaveBeenCalledExactlyOnceWith(ctx, "feedstock", [], expect.anything());
  expect(facts.a.automaticFigures["feedstock-transport"]).toEqual({ magnitude: "0", unit: "km * tonne" });
  expect(facts.a.automaticRecordCounts?.["feedstock-transport"]).toBe(0);
});


it.each([undefined, "reviewing-removal", null])("resolves failed transport relative to the batch claim or explicit review %s", async removalId => {
  vi.mocked(loadCreditBatchRollups).mockResolvedValue({ a: {
    batch: { id: "a", productionEmissionsClaimedByRemovalId: "claiming-removal" },
    lineageFacts: { runs: [], applications: [], runForwards: {} },
  } } as never);
  vi.mocked(loadBatchEmissionContributors).mockResolvedValue({ a: {
    materialMembers: [], failedContributors: [{ runId: "failed", creditBatchId: "a", feedstockIds: ["failed-feedstock"] }],
  } } as never);
  vi.mocked(getFeedstockTransportOwners).mockResolvedValue(new Map([["failed-feedstock", "failed"]]));
  vi.mocked(getTransportFeedstockCountedRemovals).mockResolvedValue(new Map([["failed-feedstock", new Set(["claiming-removal"])]]));
  await loadBatchesEmissionAutomaticFacts(ctx, ["a"], { removalId });
  expect(getTransportLegsForEntities).toHaveBeenCalledExactlyOnceWith(ctx, "feedstock",
    removalId === undefined ? ["failed-feedstock"] : [], expect.anything());
});


it("partitions the unsplit figures for two batches sharing one delivery in one Removal", async () => {
  const source = { automaticSource: "delivery-transport", scope: "operating", entryPolicy: "additive", origin: "reviewed" } as const;
  const sources = { truck: { ...source, vehicleTypes: ["truck"] }, trike: { ...source, vehicleTypes: ["trike"] } };
  const removalId = "shared-removal";
  vi.mocked(loadBiocharDeliveryTransportLegs).mockResolvedValue([
    { id: "delivery", vehicleType: "truck", loadMassKg: 300.3, distanceKm: 10 },
  ] as never);
  const unsplit = await loadBatchesEmissionAutomaticFacts(ctx, ["a", "b"], { removalId });
  const split = await loadBatchesEmissionAutomaticFacts(ctx, ["a", "b"], { removalId, sourcesByBatch: { a: sources, b: sources } });
  for (const id of ["a", "b"]) {
    const total = unsplit[id].automaticFigures["delivery-transport"]!.magnitude;
    expect(split[id].deliveryComponentFigures).toEqual({
      '["truck"]': { count: 1, magnitude: total }, '["trike"]': { count: 0, magnitude: "0" },
    });
  }
  const shares = ["a", "b"].map(id => split[id].deliveryComponentFigures!['["truck"]']!.magnitude);
  expect(shares).toEqual(["1.001", "2.002"]);
  expect(sumFigures(shares.map(magnitude => ({ magnitude: String(magnitude), unit: "km * tonne" })))?.magnitude).toBe("3.003");
});

it.each(["mass", "distance"])("isolates a truck with missing %s from a complete trike", async missing => {
  const source = { automaticSource: "delivery-transport", scope: "operating", entryPolicy: "additive", origin: "reviewed" } as const;
  const trips = ["trike", "truck"].map(id => ({ id, code: id, wetMassKg: id === "truck" && missing === "mass" ? null : "100" }));
  vi.mocked(loadCreditBatchRollups).mockResolvedValue({ a: { batch: { id: "a" }, lineageFacts: {
    runs: [], applications: [], runForwards: { a: [{ id: "product", deliveries: trips }] },
  } } } as never);
  vi.mocked(loadBiocharDeliveryTransportLegs).mockImplementation(async (_ctx, scope) => {
    if ("deliveryIds" in scope) throw Error("Expected batch shares");
    return scope.map(({ deliveryId, loadMassKg }) => ({ id: deliveryId, vehicleType: deliveryId, loadMassKg,
      distanceKm: deliveryId === "truck" && missing === "distance" ? 0 : 1 })) as never;
  });
  const { a } = await loadBatchesEmissionAutomaticFacts(ctx, ["a"], { sourcesByBatch: {
    a: Object.fromEntries(trips.map(({ id }) => [id, { ...source, vehicleTypes: [id] }])),
  } });
  expect(a.automaticFigures["delivery-transport"]).toBeNull();
  expect(a.deliveryComponentFigures).toEqual({ '["trike"]': { count: 1, magnitude: "0.1" }, '["truck"]': { count: 1, magnitude: null } });
});

it("leaves a remapped manual component empty for R2 when only R1 sent a trip on it", async () => {
  vi.mocked(loadBiocharDeliveryTransportLegs).mockResolvedValue([{
    id: "delivery", vehicleType: "truck", distanceKm: 10,
    countedComponentId: "A", transportClaimedByRemovalId: "R1",
  }] as never);
  const sourcesByBatch = { a: { A: { scope: "operating", entryPolicy: "additive", origin: "reviewed", vehicleMappingEntry: true } } } as const;
  const figures = async (removalId?: string) =>
    (await loadBatchesEmissionAutomaticFacts(ctx, ["a"], { removalId, sourcesByBatch })).a.deliveryComponentFigures;
  expect(await figures()).toMatchObject({ A: { count: 1 } });
  expect(await figures("R1")).toMatchObject({ A: { count: 1 } });
  expect(await figures("R2")).toEqual({});
  const { a } = await loadBatchesEmissionAutomaticFacts(ctx, ["a"], { removalId: "R2" });
  expect(a.automaticFigures["delivery-transport"]?.magnitude).toBe("0");
  expect(a.automaticRecordCounts?.["delivery-transport"]).toBe(0);
});

it("excludes a delivery claimed elsewhere from both prospective Removal figures", async () => {
  vi.mocked(loadBiocharDeliveryTransportLegs).mockResolvedValue([{
    id: "delivery", vehicleType: "truck", distanceKm: 10, transportClaimedByRemovalId: "R1",
  }] as never);
  const source = { automaticSource: "delivery-transport", scope: "operating", entryPolicy: "additive", origin: "reviewed" } as const;
  const sourcesByBatch = { a: { trucks: { ...source, vehicleTypes: ["truck"] } } };
  const standalone = await loadBatchesEmissionAutomaticFacts(ctx, ["a"], { sourcesByBatch });
  expect(standalone.a.deliveryComponentFigures?.['["truck"]']?.count).toBe(1);
  const { a } = await loadBatchesEmissionAutomaticFacts(ctx, ["a"], { removalId: null, sourcesByBatch });
  expect(a.deliveryComponentFigures?.['["truck"]']).toEqual({ count: 0, magnitude: "0" });
  expect(a.automaticFigures["delivery-transport"]?.magnitude).toBe("0");
});

it.each([
  { vehicleType: "van", vehicles: ["truck", "trike"], split: true },
  { vehicleType: null, vehicles: ["all"], split: false },
])("shows a gap for $vehicleType with owners $vehicles", async ({ vehicleType, vehicles, split }) => {
  const lineSources = Object.fromEntries(vehicles.map(id => [id, {
    scope: "operating", origin: "reviewed", automaticSource: "delivery-transport", entryPolicy: "additive", ...(split && { vehicleTypes: [id] }),
  } as const]));
  vi.mocked(loadBiocharDeliveryTransportLegs).mockResolvedValue([{ id: "delivery", vehicleType, distanceKm: 10 }] as never);
  const { a } = await loadBatchesEmissionAutomaticFacts(ctx, ["a"], { sourcesByBatch: { a: lineSources } });
  const unownedDeliveryCounts = { missingVehicle: vehicleType ? 0 : 1, unmappedType: vehicleType ? 1 : 0 };
  expect(a.unownedDeliveryCounts).toEqual(unownedDeliveryCounts);
  const makeLines = (facts: typeof a) => deriveBatchEmissionLines({ ...facts, lineSources, problems: [], enrichmentComplete: true, entries: [],
    definition: { groups: [{ id: "g", key: "biochar-transport", displayName: "Transport", description: "",
      components: vehicles.map(id => ({ id, displayName: id, description: null, blueprintKey: "mass_distance_based_ci_emissions",
        inputs: [{ key: "mass_distance", type: "monitored", quantityKind: "mass_distance" }] })) }] },
  });
  const lines = makeLines(a);
  expect(lines.map(line => line.state)).toEqual(vehicles.map(() => "empty"));
  expect(lines.map(line => line.records)).toEqual(vehicles.map(() => ({ count: 0, source: "deliveries", figure: null, unownedDeliveryCounts })));
  expect(sumBatchCo2ePreview(lines.map(line => ({ ...line, entries: [], co2eFactor: null })))).toMatchObject({ missing: vehicles, previewedLines: 0 });

  const known = makeLines({ ...a, deliveryComponentFigures: {
    ...a.deliveryComponentFigures, [split ? '["truck"]' : "all"]: { count: 1, magnitude: "4" },
  } });
  expect(known[0].state).toBe("needsReview");
  expect(known[0].records).toMatchObject({ figure: { magnitude: "4" }, count: 1, unownedDeliveryCounts });
  if (split) expect(known[1].records?.figure).toBeNull();
});

it("keeps a Removal's empty trike component at zero when an unapplied van shipped from its batch", async () => {
  const vehicles = ["truck", "trike"];
  const lineSources = Object.fromEntries(vehicles.map(id => [id, {
    scope: "operating", origin: "reviewed", automaticSource: "delivery-transport", entryPolicy: "additive", vehicleTypes: [id] as string[],
  } as const]));
  const shipments = ["truck", "van"].map(id => ({ id, code: id, deliveredWetMassKg: 100, wetMassKg: 100 }));
  vi.mocked(loadCreditBatchRollups).mockResolvedValue({ a: { batch: { id: "a" }, lineageFacts: {
    runs: [], applications: [{ id: "applied", delivery: { id: "truck" } }], runForwards: { a: [{ id: "product", deliveries: shipments }] },
  } } } as never);
  vi.mocked(loadBiocharDeliveryTransportLegs).mockResolvedValue(shipments.map(({ id }) => ({ id, vehicleType: id, distanceKm: 10 })) as never);
  const options = { sourcesByBatch: { a: lineSources } };
  const preview = await loadBatchesEmissionAutomaticFacts(ctx, ["a"], options);
  expect(preview.a.unownedDeliveryCounts).toEqual({ missingVehicle: 0, unmappedType: 1 });
  const removal = await loadBatchesEmissionAutomaticFacts(ctx, ["a"], { ...options, removalId: "R1", applicationIdsByBatch: { a: ["applied"] } });
  const { emissionLinesByBatchId, emptyLinesByBatchId } = deriveRemovalEmissionLines({ a: { ...removal.a, lineSources, problems: [], enrichmentComplete: true, entries: [],
    definition: { groups: [{ id: "g", key: "biochar-transport", displayName: "Transport", description: "",
      components: vehicles.map(id => ({ id, displayName: id, description: null, blueprintKey: "mass_distance_based_ci_emissions",
        inputs: [{ key: "mass_distance", type: "monitored", quantityKind: "mass_distance" }] })) }] },
  } });
  const lines = emissionLinesByBatchId.a;
  expect(emptyLinesByBatchId.a).toEqual([]);
  expect(lines[1]).toMatchObject({ state: "filled", automaticFigure: { magnitude: "0" }, entries: [] });
  expect(lines[1].blocker).toBeUndefined();
});

it.each(["removed", "ineligible", "last component"])("keeps a sent delivery visible when its component is %s", async scenario => {
  const owner = { automaticSource: "delivery-transport", scope: "operating", entryPolicy: "additive", origin: "reviewed" } as const;
  const truck = { ...owner, vehicleTypes: ["truck"] };
  const trike = { ...owner, vehicleTypes: ["trike"] };
  vi.mocked(loadBiocharDeliveryTransportLegs).mockResolvedValue([{
    id: "delivery", vehicleType: "truck", distanceKm: 10, countedComponentId: "truck", transportClaimedByRemovalId: "R1",
  }] as never);
  const component = (id: string) => ({ id, displayName: id === "truck" ? "Truck transport" : id, description: null, blueprintKey: "mass_distance_based_ci_emissions",
    inputs: [{ key: "mass_distance", type: "monitored" as const, quantityKind: "mass_distance" as const }] });
  const observation = (id: string, retainsTruck: boolean): EntryObservation => ({
    externalTemplateId: id, enrichment: { trike: { mass_distance: { unit: "km * tonne" } }, truck: { mass_distance: { unit: "km * tonne" } } }, lineSources: retainsTruck ? { truck, trike } : { trike },
    definition: { groups: [{ id: "g", key: "biochar-transport", displayName: "Transport", description: "", components: [
      ...(scenario === "last component" && !retainsTruck ? [] : [component("trike")]),
      ...(retainsTruck ? [component("truck")] : scenario === "ineligible" ? [{ ...component("truck"), inputs: [] }] : []),
    ] }] },
  });
  const removed = observation("updated", false);
  const original = observation("original", true);
  const preview = (facts: Awaited<ReturnType<typeof loadBatchesEmissionAutomaticFacts>>[string], template: EntryObservation) =>
    buildBatchEmissionLines(template, [], new Map(), facts);
  for (const removalId of ["R1", "R2"]) {
    const templateA = removalId === "R1" ? removed : original;
    const facts = await loadBatchesEmissionAutomaticFacts(ctx, ["a", "b"], { removalId, sourcesByBatch: { a: templateA.lineSources, b: removed.lineSources } });
    const batchFacts = removalId === "R1" ? facts.a : facts.b;
    const lines = preview(batchFacts, removed);
    if (scenario === "last component") expect(lines).toEqual([]);
    else expect(lines.find(line => line.componentId === "trike")).toMatchObject({
      state: "filled", automaticFigure: { magnitude: "0" }, entries: [],
    });
    const gaps = displacedTripPreviewGaps(removed, batchFacts.sentDeliveryTrips, "facility", new Map([["truck", "Truck transport"]]));
    expect(gaps).toEqual([expect.objectContaining({ componentId: "truck", tripCount: 1, fact: expect.stringContaining("Delivery DL-1's trip was sent to Isometric on Truck transport") })]);
    const balance = buildCo2eBalance(lines, { tonnes: 1, gap: null }, gaps);
    expect(balance.netIsUpperBound).toBe(true);
    expect(gaps[0].instruction).toBe(scenario === "ineligible"
      ? "Restore the delivery transport input on Truck transport in Isometric."
      : "Add Truck transport back to the template in Isometric, or ask Isometric support.");
    if (removalId === "R2") expect(displacedTripPreviewGaps(original, facts.a.sentDeliveryTrips, "facility")).toEqual([]);
  }
});

it("bounds the net once for two trips on a removed component and keeps both counted lines complete", () => {
  const vehicles = ["trike", "van"];
  const template: EntryObservation = {
    externalTemplateId: "template",
    definition: { groups: [{ id: "transport", key: "biochar-transport", displayName: "Transport", description: "",
      components: vehicles.map(id => ({ id, displayName: id, description: null, blueprintKey: "mass_distance_based_ci_emissions", inputs: [
        { key: "mass_distance", type: "monitored", quantityKind: "mass_distance" },
        { key: "factor", type: "fixed", quantityKind: "mass_distance_carbon_emission_factor", fixedDatapointId: "factor" },
      ] })) }] },
    enrichment: Object.fromEntries(vehicles.map(id => [id, {
      mass_distance: { unit: "km * tonne" }, factor: { unit: "kgCO2e / kilometer / metric_ton", fixedValue: "0.5" },
    }])),
    lineSources: Object.fromEntries(vehicles.map(id => [id, { automaticSource: "delivery-transport",
      scope: "operating", entryPolicy: "additive", origin: "reviewed", vehicleTypes: [id] }])),
  };
  const lines = buildBatchEmissionLines(template, [], new Map(), { automaticFigures: {},
    deliveryComponentFigures: { '["trike"]': { count: 1, magnitude: "4" }, '["van"]': { count: 1, magnitude: "6" } },
  });
  expect(lines.map(line => [line.state, line.total?.magnitude])).toEqual([["filled", "4"], ["filled", "6"]]);
  const gaps = displacedTripPreviewGaps(template, ["DL-1", "DL-2"].map(code => ({ code, componentId: "retired-id" })), "facility");
  expect(gaps).toEqual([expect.objectContaining({ componentId: "retired-id", tripCount: 2, fact: expect.stringContaining("2 delivery trips (DL-1, DL-2) were sent to Isometric on a delivery transport component") })]);
  expect(gaps[0].fact).not.toContain("retired-id");
  const balance = buildCo2eBalance(lines, { tonnes: 1, gap: null }, gaps);
  expect(balance).toMatchObject({ emissionsKg: 5, netKg: 995, netIsUpperBound: true, previewedLines: 2, incompleteCount: 0 });
  expect(balance.groups[0].lines.map(step => step.incomplete)).toEqual([false, false]);
});

it("links a displaced component to the Check step while a vehicle can still be mapped, and to Removal templates otherwise", () => {
  const input = [{ key: "mass_distance", type: "monitored" as const, quantityKind: "mass_distance" as const }];
  const component = (inputs: typeof input) => ({ id: "truck", displayName: "Truck transport", description: null, blueprintKey: "mass_distance_based_ci_emissions", inputs });
  const template = (inputs: typeof input): EntryObservation => ({
    externalTemplateId: "template", enrichment: {}, lineSources: { truck: { scope: "operating", entryPolicy: "additive", origin: "reviewed" } },
    definition: { groups: [{ id: "g", key: "biochar-transport", displayName: "Transport", description: "", components: [component(inputs)] }] },
  });
  const trips = [{ code: "DL-1", componentId: "truck" }, { code: "DL-2", componentId: "truck" }];
  const [mappable] = displacedTripPreviewGaps(template(input), trips, "facility");
  expect(mappable).toMatchObject({ eligible: true, tripCount: 2, href: removalTemplateSetupHref("facility", { step: "check", templateId: "template" }) });
  const [stuck] = displacedTripPreviewGaps(template([]), trips, "facility");
  expect(stuck).toMatchObject({ eligible: false, href: removalTemplatesSettingsHref("facility") });
});
