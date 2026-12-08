import { deliveryTransportTemplate } from "../../tests/helpers/template-line-sources";
import { displacedTripBlockers, repairComponentsFromDefinition } from "@/lib/certification/certify-lineage-blockers";
import { deliveryComponentFigures } from "@/lib/certification/delivery-component-figures";
import { getLatestSubmissionsForEntities } from "./certification";
vi.mock("./certification", () => ({ getLatestSubmissionsForEntities: vi.fn() }));
import { loadBatchDeliveryTransportFacts } from "./batch-delivery-transport-facts";
vi.mock("./batch-delivery-transport-facts", () => ({ loadBatchDeliveryTransportFacts: vi.fn() }));
import { removalTemplateSetupHref, removalTemplatesSettingsHref } from "@/lib/certification/links";
import { buildBatchEmissionLines, displacedTripPreviewGaps } from "@/lib/read-models/batches-emission-lines";
import { buildCo2eBalance } from "@/components/emissions/co2e-balance-model";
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
vi.mock("@/data-access/credit-batch-accounting", () => ({ loadCreditBatchRollups: vi.fn() }));
vi.mock("@/data-access/production-runs", () => ({ getProductionRunsForCertification: vi.fn() }));
vi.mock("@/data-access/credit-batch-samples", () => ({ getSamplesByCreditBatchIds: vi.fn() }));
vi.mock("@/data-access/transport-legs", () => ({ getTransportLegsForEntities: vi.fn(), listLinkedFeedstockTrips: vi.fn() }));
vi.mock("@/data-access/feedstock-transport-ownership", () => ({ getFeedstockTransportOwnerBatches: vi.fn(), getFeedstockTransportOwners: vi.fn() }));
vi.mock("@/data-access/emission-automatic-masses", () => ({ getEmissionAutomaticMasses: vi.fn() }));
vi.mock("./credit-batch-emission-contributors", () => ({ loadBatchEmissionContributors: vi.fn() }));
import { loadBatchEmissionContributors } from "./credit-batch-emission-contributors";
import { loadCreditBatchRollups } from "@/data-access/credit-batch-accounting";
import { getProductionRunsForCertification } from "@/data-access/production-runs";
import { getSamplesByCreditBatchIds } from "@/data-access/credit-batch-samples";
import { getTransportLegsForEntities, listLinkedFeedstockTrips } from "@/data-access/transport-legs";
import { getEmissionAutomaticMasses } from "@/data-access/emission-automatic-masses";
import { getFeedstockTransportOwnerBatches, getFeedstockTransportOwners } from "@/data-access/feedstock-transport-ownership";
import { loadBatchesEmissionAutomaticFacts } from "./batch-emission-automatic-figures";

const ctx = makeTestOrgContext();
type DeliveryFacts = Awaited<ReturnType<typeof loadBatchDeliveryTransportFacts>>;
let recordedLegs: DeliveryFacts["legs"];
const carrier = { removalId: "r", creditBatchId: "a", code: "CB-A", date: "2026-06-15" };
function deliveryFacts(overrides: Partial<DeliveryFacts> = {}): DeliveryFacts {
  return { carriers: new Map([["delivery", carrier]]), excluded: new Set(), unallocated: new Set(), heldElsewhere: new Map(),
    noEligibleRemoval: new Set(), notHeld: new Set(), awaiting: new Set(), get legs() { return recordedLegs; }, ...overrides };
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(listLinkedFeedstockTrips).mockResolvedValue([]);
  vi.mocked(loadBatchDeliveryTransportFacts).mockResolvedValue(deliveryFacts());
  vi.mocked(getTransportFeedstockCountedRemovals).mockResolvedValue(new Map());
  vi.mocked(loadBatchEmissionContributors).mockResolvedValue({});
  vi.mocked(loadCreditBatchRollups).mockResolvedValue(Object.fromEntries(["a", "b"].map((id) => [id, {
    batch: { id, productionEmissionsClaimedByRemovalId: null },
    lineageFacts: {
      runs: [{ id, feedstocks: [{ id: "feedstock", ownsTransport: true }, { id: "feedstock", ownsTransport: true }] }],
      applications: [{ id: "application", removalId: "r", sourceAllocation: { allocatedDryMassKg: 1.1 } },
        { id: "application", removalId: "r", sourceAllocation: { allocatedDryMassKg: 2.2 } },
        { id: "second-application", removalId: "r", sourceAllocation: { allocatedDryMassKg: 3.3 } }],
      runForwards: { [id]: [{ id: "product", deliveries: [{ id: "delivery", code: "DL-1", wetMassKg: id === "a" ? "100.1" : "200.2" }] }] },
    },
  }])) as never);
  vi.mocked(getProductionRunsForCertification).mockResolvedValue([
    { id: "a", electricityKwh: 12 }, { id: "b", electricityKwh: null },
  ] as never);
  vi.mocked(getSamplesByCreditBatchIds).mockResolvedValue([]);
  vi.mocked(getTransportLegsForEntities).mockImplementation(async (_ctx, kind) => kind === "feedstock"
    ? [{ id: "leg", entityId: "feedstock", loadMassKg: 100, distanceKm: 2 }] as never : []);
  recordedLegs = [
    { id: "delivery", entityId: "delivery", loadMassKg: 999, distanceKm: 10 },
  ] as never;
  vi.mocked(getEmissionAutomaticMasses).mockResolvedValue({ runs: {}, legs: { leg: "100" } });
  vi.mocked(getFeedstockTransportOwnerBatches).mockResolvedValue(new Map());
});

it("counts unique records and assigns the whole trip to its carrying batch", async () => {
  const facts = await loadBatchesEmissionAutomaticFacts(ctx, ["a", "b"]);
  expect(facts.a.automaticRecordCounts).toMatchObject({ "run-electricity": 1, "feedstock-transport": 1, "delivery-transport": 1, sequestration: 2, "safety-margin": 2, "biochar-dry-mass": 2 });
  expect(facts.a.emissionRunIds).toEqual(["a"]);
  expect(facts.a.automaticFigures["safety-margin"]).toEqual({ magnitude: "6.6", unit: "kg" });
  expect(facts.a.automaticFigures["run-electricity"]).toEqual({ magnitude: "12", unit: "kWh" });
  expect(facts.b.automaticFigures["run-electricity"]).toBeNull();
  expect(facts.a.automaticFigures["delivery-transport"]).toEqual({ magnitude: "9.99", unit: "km * tonne" });
  expect(facts.b.automaticFigures["delivery-transport"]).toEqual({ magnitude: "0", unit: "km * tonne" });
  expect(loadCreditBatchRollups).toHaveBeenCalledExactlyOnceWith(ctx, ["a", "b"], { includeRunForwards: true }, expect.anything());
  expect(getProductionRunsForCertification).toHaveBeenCalledExactlyOnceWith(ctx, ["a", "b"], expect.anything());
  expect(getTransportLegsForEntities).toHaveBeenCalledExactlyOnceWith(ctx, "feedstock", ["feedstock"], expect.anything());
  expect(getSamplesByCreditBatchIds).not.toHaveBeenCalled();
  expect(facts.a.automaticRecordCounts?.["sample-transport"]).toBe(0);
  expect(facts.a.automaticFigures["sample-transport"]).toBeNull();
  expect(getFeedstockTransportOwners).not.toHaveBeenCalled();
  expect(loadBatchDeliveryTransportFacts).toHaveBeenCalledTimes(1);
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
    runForwards: { a: [{ id: "product", deliveries: [{ id: "delivery", code: "DL-1", deliveredWetMassKg: null, wetMassKg: null }] }] },
  } } } as never);
  const facts = await loadBatchesEmissionAutomaticFacts(ctx, ["a"]);
  expect(facts.a.automaticRecordCounts?.["delivery-transport"]).toBe(1);
  expect(facts.a.automaticFigures["delivery-transport"]).toBeNull();
  expect(facts.a.automaticFigures["run-electricity"]?.magnitude).toBe("12");
});

it("threads the supplied transaction to every automatic-facts reader", async () => {
  const tx = {} as Parameters<typeof loadBatchesEmissionAutomaticFacts>[3];
  await loadBatchesEmissionAutomaticFacts(ctx, ["a", "b"], {}, tx);
  expect(loadBatchEmissionContributors).toHaveBeenCalledExactlyOnceWith(ctx, ["a", "b"], tx, { failedOnly: true });
  expect(loadBatchDeliveryTransportFacts).toHaveBeenCalledExactlyOnceWith(ctx, ["delivery"], tx, undefined);
  for (const reader of [loadCreditBatchRollups, getProductionRunsForCertification, getSamplesByCreditBatchIds,
    getTransportLegsForEntities, getEmissionAutomaticMasses]) {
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
  const trip = { feedstockId: "f1", code: "FS-1", deliveryDate: new Date("2026-06-15T00:00Z") };
  vi.mocked(listLinkedFeedstockTrips).mockResolvedValue([trip, trip]);
  vi.mocked(getFeedstockTransportOwnerBatches).mockResolvedValue(new Map([
    ["f1", [{ creditBatchId: "x", code: "CB-26-002" }]],
    ["f2", [{ creditBatchId: "y", code: "CB-26-001" }]],
  ]));
  const facts = await loadBatchesEmissionAutomaticFacts(ctx, ["b"]);
  expect(getFeedstockTransportOwnerBatches).toHaveBeenCalledExactlyOnceWith(ctx, ["f1", "f2"], expect.anything());
  expect(facts.b.feedstockTripsCountedOn).toEqual([{
    key: "f1:x", feedstockId: "f1", recordKind: "feedstock", recordId: "f1", label: "FS-1", date: "2026-06-15", creditBatchId: "x", code: "CB-26-002", figure: { magnitude: "0", unit: "km * tonne" },
  }]);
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
  expect(facts.a.automaticFigures["biochar-dry-mass"]?.magnitude).toBe("6.6");
  expect(facts.a.producedDryMass?.magnitude).toBe("3");
  expect(facts.a.automaticRecordCounts?.["run-electricity"]).toBe(2);
  expect(facts.a.emissionRunIds).toEqual(["a", "failed"]);
  expect(facts.a.failedRunCount).toBe(1);
  expect(getTransportLegsForEntities).toHaveBeenCalledExactlyOnceWith(ctx, "feedstock", ["feedstock", "failed-feedstock"], expect.anything());
});

it("uses the live manifest selection for an archived batch", async () => {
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

  expect(facts.a.automaticFigures["run-electricity"]).toEqual({ magnitude: "12", unit: "kWh" });
  expect(facts.a.automaticRecordCounts?.["run-electricity"]).toBe(1);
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

it("requests both carrying Removals in one leg read and projects each whole trip to its batch", async () => {
  const carriers = new Map(["a", "b"].map(id => [id, { removalId: `removal-${id}`, creditBatchId: id, code: id, date: "2026-06-15" }]));
  vi.mocked(loadBatchDeliveryTransportFacts).mockResolvedValue(deliveryFacts({ carriers }));
  vi.mocked(loadCreditBatchRollups).mockResolvedValue(Object.fromEntries(["a", "b"].map(id => [id, {
    batch: { id, productionEmissionsClaimedByRemovalId: null },
    lineageFacts: { runs: [], applications: [], runForwards: { run: [{ deliveries: [{ id, deliveredWetMassKg: 1000 }] }] } },
  }])) as never);
  recordedLegs = ["a", "b"].map((id, index) => ({
    id, entityId: id, loadMassKg: 1000, distanceKm: index + 1,
  })) as never;
  const facts = await loadBatchesEmissionAutomaticFacts(ctx, ["a", "b"]);
  expect(loadBatchDeliveryTransportFacts).toHaveBeenCalledExactlyOnceWith(ctx, ["a", "b"], expect.anything(), undefined);
  expect(facts.a.automaticFigures["delivery-transport"]?.magnitude).toBe("1");
  expect(facts.b.automaticFigures["delivery-transport"]?.magnitude).toBe("2");
});

it("retains local, unheld, contested and other-batch records together", async () => {
  const deliveries = ["own", "other", "free", "contested", "ineligible"].map(id => ({ id, code: "DL-" + id, deliveredWetMassKg: 1000 }));
  vi.mocked(loadCreditBatchRollups).mockResolvedValue({ a: {
    batch: { id: "a", productionEmissionsClaimedByRemovalId: null },
    lineageFacts: { runs: [], applications: [{ id: "held", removalId: "r", sourceAllocation: { allocatedDryMassKg: 4 } },
      { id: "loose", removalId: null }], runForwards: { run: [{ deliveries }] } },
  } } as never);
  const carrier = { removalId: "r", creditBatchId: "a", code: "CB-A", date: "2026-06-15" };
  vi.mocked(loadBatchDeliveryTransportFacts).mockResolvedValue(deliveryFacts({
    carriers: new Map([["own", carrier], ["other", { ...carrier, creditBatchId: "b", code: "CB-B" }]]),
    noEligibleRemoval: new Set(["ineligible"]), notHeld: new Set(["free"]), awaiting: new Set(["contested"]),
  }));
  const { a } = await loadBatchesEmissionAutomaticFacts(ctx, ["a"]);
  expect(a).toMatchObject({ deliveryNoEligibleRemoval: ["ineligible"], deliveryNotHeld: ["free"], deliveryAwaitingFirstSend: ["contested"], applicationNotHeld: ["loose"],
    automaticRecordCounts: { "delivery-transport": 1, "safety-margin": 1, "biochar-dry-mass": 1 },
    deliveryTransportCountedOn: [{ key: "other", creditBatchId: "b", code: "CB-B", recordId: "other",
      recordKind: "delivery", label: "DL-other", date: "2026-06-15" }] });
});

it("reports zero held on positive production before any application, and unknown for an empty batch", async () => {
  vi.mocked(loadCreditBatchRollups).mockResolvedValue(Object.fromEntries(["a", "empty"].map(id => [id, {
    batch: { id }, lineageFacts: { runs: id === "a" ? [{ id, feedstocks: [] }] : [], applications: [] },
  }])) as never);
  vi.mocked(getEmissionAutomaticMasses).mockResolvedValue({ runs: { a: { id: "a", biocharDryMassKg: "5", feedstockMassDryKg: null } }, legs: {} });
  const facts = await loadBatchesEmissionAutomaticFacts(ctx, ["a", "empty"]);
  for (const source of ["biochar-dry-mass", "safety-margin"] as const) {
    expect(facts.a.automaticFigures[source]).toEqual({ magnitude: "0", unit: "kg" });
    expect(facts.a.automaticRecordCounts?.[source]).toBe(0);
    expect(facts.empty.automaticFigures[source]).toBeNull();
  }
});

function archivedReader(where: () => unknown) {
  const latestManifest = () => ({ orderBy: () => ({ limit: () => null }) });
  return { select: (fields: object) => ({ from: () => ({ where: "ids" in fields ? latestManifest : where }) }) };
}

it("replays just the archived batch's sent failed runs and counted intake transport", async () => {
  vi.mocked(loadCreditBatchRollups).mockResolvedValue({ a: {
    batch: { id: "a", archivedAt: new Date(), productionEmissionsClaimedByRemovalId: "sender" },
    lineageFacts: { runs: [{ id: "a", feedstocks: [] }], applications: [], runForwards: {} },
  } } as never);
  const run = { runId: "failed", version: 1, facilityId: "site", endDay: "2026-06-15", feedstockTypeId: "type",
    feedstockIds: ["sent-trip", "omitted-trip"], creditBatchId: "a", creditBatchCode: "CB-A", kind: "failed", unresolvedReason: null };
  vi.mocked(getLatestSubmissionsForEntities).mockResolvedValue(new Map([["sender", { payloadSnapshot: {
    productionSourceManifest: { version: 1, failedContributors: [run, { ...run, creditBatchId: "b", runId: "other" }],
      countedTransportFeedstockIds: ["sent-trip"] },
  } }]]) as never);
  const startTimes = [
    { id: "outside-manifest", startTime: new Date("2026-06-01") },
    { id: "failed", startTime: new Date("2026-06-02") },
    { id: "other", startTime: new Date("2026-06-03") },
  ];
  const reader = archivedReader(vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce(startTimes));
  vi.mocked(getProductionRunsForCertification).mockResolvedValue([{ id: "a", electricityKwh: 12 }, { id: "failed", electricityKwh: 5 }] as never);
  const facts = await loadBatchesEmissionAutomaticFacts(ctx, ["a"], { useArchivedSubmission: true }, reader as never);
  expect(facts.a.automaticFigures["run-electricity"]).toEqual({ magnitude: "17", unit: "kWh" });
  expect(getProductionRunsForCertification).toHaveBeenCalledExactlyOnceWith(ctx, ["a", "failed"], expect.anything());
  expect(getTransportLegsForEntities).toHaveBeenCalledExactlyOnceWith(ctx, "feedstock", ["sent-trip"], expect.anything());
  expect(getLatestSubmissionsForEntities).toHaveBeenCalledWith(ctx, expect.objectContaining({ localEntityIds: ["sender"] }),
    undefined, expect.anything(), { submitted: "ledger" });
});

it("keeps the split and unsplit totals equal for two batches sharing a whole delivery trip", async () => {
  const source = { automaticSource: "delivery-transport", scope: "operating", entryPolicy: "additive", origin: "reviewed" } as const;
  const sources = { truck: { ...source, vehicleTypes: ["truck"] }, trike: { ...source, vehicleTypes: ["trike"] } };
  const removalId = "r";
  recordedLegs = [
    { id: "delivery", vehicleType: "truck", loadMassKg: 300.3, distanceKm: 10 },
  ] as never;
  const unsplit = await loadBatchesEmissionAutomaticFacts(ctx, ["a", "b"], { removalId });
  const split = await loadBatchesEmissionAutomaticFacts(ctx, ["a", "b"], { removalId, templatesByBatch: { a: deliveryTransportTemplate(sources), b: deliveryTransportTemplate(sources) } });
  for (const id of ["a", "b"]) {
    const total = unsplit[id].automaticFigures["delivery-transport"]!.magnitude;
    expect(split[id].deliveryComponentFigures).toEqual({
      '["truck"]': { count: id === "a" ? 1 : 0, magnitude: total }, '["trike"]': { count: 0, magnitude: "0" },
    });
  }
  const magnitudes = ["a", "b"].map(id => split[id].deliveryComponentFigures!['["truck"]']!.magnitude);
  expect(magnitudes).toEqual(["3.003", "0"]);
  expect(sumFigures(magnitudes.map(magnitude => ({ magnitude: String(magnitude), unit: "km * tonne" })))?.magnitude).toBe("3.003");
});

it.each(["mass", "distance"])("isolates a truck with missing %s from a complete trike", async missing => {
  const source = { automaticSource: "delivery-transport", scope: "operating", entryPolicy: "additive", origin: "reviewed" } as const;
  const trips = ["trike", "truck"].map(id => ({ id, code: id, deliveredWetMassKg: id === "truck" && missing === "mass" ? null : 100 }));
  vi.mocked(loadCreditBatchRollups).mockResolvedValue({ a: { batch: { id: "a" }, lineageFacts: {
    runs: [], applications: [], runForwards: { a: [{ id: "product", deliveries: trips }] },
  } } } as never);
  vi.mocked(loadBatchDeliveryTransportFacts).mockResolvedValue(deliveryFacts({ carriers: new Map(trips.map(({ id }) => [id, {
    removalId: "r", creditBatchId: "a", code: "CB-A", date: "2026-06-15",
  }])) }));
  recordedLegs = trips.map(({ id, deliveredWetMassKg }) => ({
    id, vehicleType: id, loadMassKg: deliveredWetMassKg, distanceKm: id === "truck" && missing === "distance" ? 0 : 1,
  })) as never;
  const { a } = await loadBatchesEmissionAutomaticFacts(ctx, ["a"], { templatesByBatch: {
    a: deliveryTransportTemplate(Object.fromEntries(trips.map(({ id }) => [id, { ...source, vehicleTypes: [id] }]))),
  } });
  expect(a.automaticFigures["delivery-transport"]).toBeNull();
  expect(a.deliveryComponentFigures).toEqual({ '["trike"]': { count: 1, magnitude: "0.1" }, '["truck"]': { count: 1, magnitude: null } });
});

it("keeps a claimed trip on the sender's line and excludes it from other and prospective Removal figures", async () => {
  recordedLegs = [{ id: "delivery", vehicleType: "truck", distanceKm: 10, countedComponentId: "A" }] as never;
  vi.mocked(loadBatchDeliveryTransportFacts).mockImplementation(async (_ctx, _ids, _reader, removalId) => deliveryFacts({
    carriers: new Map([["delivery", { ...carrier, removalId: "R1" }]]),
    excluded: new Set(removalId === undefined || removalId === "R1" ? [] : ["delivery"]),
  }));
  const manual = deliveryTransportTemplate({ A: { scope: "operating", entryPolicy: "additive", origin: "reviewed", vehicleMappingEntry: true } });
  const facts = async (a: typeof manual, removalId?: string | null) =>
    (await loadBatchesEmissionAutomaticFacts(ctx, ["a"], { removalId, templatesByBatch: { a } })).a;
  expect((await facts(manual)).deliveryComponentFigures).toMatchObject({ A: { count: 1 } });
  expect((await facts(manual, "R1")).deliveryComponentFigures).toMatchObject({ A: { count: 1 } });
  const rival = await facts(manual, "R2");
  expect(rival.deliveryComponentFigures).toEqual({});
  expect(rival.automaticFigures["delivery-transport"]?.magnitude).toBe("0");
  expect(rival.automaticRecordCounts?.["delivery-transport"]).toBe(0);

  recordedLegs = [{ id: "delivery", vehicleType: "truck", distanceKm: 10 }] as never;
  const filtered = deliveryTransportTemplate({ trucks: { scope: "operating", entryPolicy: "additive", origin: "reviewed",
    automaticSource: "delivery-transport", vehicleTypes: ["truck"] } });
  expect((await facts(filtered)).deliveryComponentFigures?.['["truck"]']?.count).toBe(1);
  const prospective = await facts(filtered, null);
  expect(prospective.deliveryComponentFigures?.['["truck"]']).toEqual({ count: 0, magnitude: "0" });
  expect(prospective.automaticFigures["delivery-transport"]?.magnitude).toBe("0");
});

it.each([
  { vehicleType: "van", vehicles: ["truck", "trike"], split: true },
  { vehicleType: null, vehicles: ["all"], split: false },
])("shows a gap for $vehicleType with owners $vehicles", async ({ vehicleType, vehicles, split }) => {
  const lineSources = Object.fromEntries(vehicles.map(id => [id, {
    scope: "operating", origin: "reviewed", automaticSource: "delivery-transport", entryPolicy: "additive", ...(split && { vehicleTypes: [id] }),
  } as const]));
  recordedLegs = [{ id: "delivery", vehicleType, distanceKm: 10 }] as never;
  const { a } = await loadBatchesEmissionAutomaticFacts(ctx, ["a"], { templatesByBatch: { a: deliveryTransportTemplate(lineSources) } });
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
  recordedLegs = shipments.map(({ id }) => ({ id, vehicleType: id, distanceKm: 10 })) as never;
  const options = { templatesByBatch: { a: deliveryTransportTemplate(lineSources) } };
  const preview = await loadBatchesEmissionAutomaticFacts(ctx, ["a"], { ...options, excludeDisplacedTrips: true });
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

it("matches both Removal components on both batches and partitions linked and waiting trips", async () => {
  const vehicles = ["truck", "trike"];
  const lineSources = Object.fromEntries(vehicles.map(type => [type, {
    automaticSource: "delivery-transport", scope: "operating", origin: "reviewed", entryPolicy: "additive", vehicleTypes: [type] as string[],
  } as const]));
  const definition = { groups: [{ id: "g", key: "biochar-transport", displayName: "Transport", description: "",
    components: vehicles.map(id => ({ id, displayName: id, description: null, blueprintKey: "mass_distance_based_ci_emissions",
      inputs: [{ key: "mass_distance", type: "monitored" as const, quantityKind: "mass_distance" as const }] })) }] };
  const trips = [
    { id: "truck-trip", vehicleType: "truck", distanceKm: 3 }, { id: "trike-trip", vehicleType: "trike", distanceKm: 5 },
    { id: "unheld", vehicleType: "truck", distanceKm: 7 }, { id: "contested", vehicleType: "trike", distanceKm: 11 },
    { id: "ineligible", vehicleType: "truck", distanceKm: 13 },
  ].map(trip => ({ ...trip, loadMassKg: 1000 }));
  const deliveries = trips.map(({ id, loadMassKg }) => ({ id, code: id, deliveredWetMassKg: loadMassKg }));
  vi.mocked(loadCreditBatchRollups).mockResolvedValue(Object.fromEntries(["a", "b"].map(id => [id, {
    batch: { id }, lineageFacts: { runs: [], applications: [], runForwards: { run: [{ deliveries }] } },
  }])) as never);
  vi.mocked(loadBatchDeliveryTransportFacts).mockResolvedValue(deliveryFacts({
    carriers: new Map([["truck-trip", "a"], ["trike-trip", "b"]].map(([trip, id]) =>
      [trip, { removalId: "r-" + id, creditBatchId: id, code: id, date: "2026-06-15" }])),
    notHeld: new Set(["unheld"]), awaiting: new Set(["contested"]), noEligibleRemoval: new Set(["ineligible"]),
  }));
  recordedLegs = trips as never;
  const facts = await loadBatchesEmissionAutomaticFacts(ctx, ["a", "b"], { templatesByBatch: { a: { lineSources, definition }, b: { lineSources, definition } } });
  for (const id of ["a", "b"]) {
    const lines = deriveBatchEmissionLines({ ...facts[id], lineSources, definition, enrichmentComplete: true, entries: [], problems: [] });
    const sent = deliveryComponentFigures(lineSources, trips.filter(trip => trip.id === (id === "a" ? "truck-trip" : "trike-trip")) as never);
    expect(lines.map(line => line.componentId)).toEqual(vehicles);
    for (const line of lines) {
      const truck = line.componentId === "truck";
      const local = id === (truck ? "a" : "b");
      const records = line.records!;
      expect(records.count).toBe(local ? 1 : 0);
      expect(records.figure).toEqual({ magnitude: local ? (truck ? "3" : "5") : "0", unit: "km * tonne" });
      expect(records.figure?.magnitude).toBe(sent[JSON.stringify([line.componentId])].magnitude);
      expect(records.tripsCountedOn?.map(trip => trip.recordId) ?? []).toEqual(local ? [] : [line.componentId + "-trip"]);
      expect(records.countedOn?.map(batch => batch.creditBatchId) ?? []).toEqual(local ? [] : [truck ? "a" : "b"]);
      expect(records.notHeld ?? []).toEqual(truck ? ["unheld"] : []);
      expect(records.noEligibleRemoval ?? []).toEqual(truck ? ["ineligible"] : []);
      expect(records.awaitingFirstSend ?? []).toEqual(truck ? [] : ["contested"]);
    }
  }
});

it("counts only the selected Removal's application slices and distinct applications", async () => {
  const applications = ["first", "second"].map((id, index) => ({ id, removalId: id, delivery: { id: "delivery" },
    sourceAllocation: { allocatedDryMassKg: index + 1 } }));
  vi.mocked(loadCreditBatchRollups).mockResolvedValue({ a: { batch: { id: "a" }, lineageFacts: { runs: [],
    applications: [...applications, { ...applications[0], id: "outside-selection" }] } } } as never);
  for (const application of applications) {
    const { a } = await loadBatchesEmissionAutomaticFacts(ctx, ["a"], {
      removalId: application.removalId, applicationIdsByBatch: { a: [application.id] },
    });
    for (const source of ["biochar-dry-mass", "safety-margin"] as const) {
      expect(a.automaticFigures[source]?.magnitude).toBe(String(application.sourceAllocation.allocatedDryMassKg));
      expect(a.automaticRecordCounts?.[source]).toBe(1);
    }
  }
});

it.each([
  { vehicleType: "truck", everyType: false, expected: "truck" },
  { vehicleType: "van", everyType: false, expected: null },
  { vehicleType: "truck", everyType: true, expected: "all" },
])("routes a frozen $vehicleType trip to the viewer component $expected", async ({ vehicleType, everyType, expected }) => {
  const source = { scope: "operating", origin: "reviewed", automaticSource: "delivery-transport", entryPolicy: "additive" } as const;
  const sender = { frozen: { ...source, vehicleTypes: ["trike"] } };
  const viewer: NonNullable<EntryObservation["lineSources"]> = everyType ? { all: source } : { trike: { ...source, vehicleTypes: ["trike"] }, truck: { ...source, vehicleTypes: ["truck"] } };
  const viewerTemplate: EntryObservation = { externalTemplateId: "viewer", enrichment: {}, ...deliveryTransportTemplate(viewer) };
  recordedLegs = [{ id: "delivery", vehicleType,
    countedComponentId: "frozen", transportClaimedByRemovalId: "r", loadMassKg: 1000, distanceKm: 10 }] as never;
  const { a, b } = await loadBatchesEmissionAutomaticFacts(ctx, ["a", "b"], {
    templatesByBatch: { a: deliveryTransportTemplate(sender), b: viewerTemplate },
  });
  expect(a.deliveryComponentFigures?.['["trike"]']).toEqual({ count: 1, magnitude: "10" });
  const lines = deriveBatchEmissionLines({ ...b, ...viewerTemplate, problems: [], enrichmentComplete: true, entries: [] });
  const linked = lines.filter(line => line.records?.tripsCountedOn?.length);
  expect(linked.map(line => line.componentId)).toEqual(expected ? [expected] : []);
  if (expected) expect(linked[0].records).toMatchObject({
    count: 0, figure: { magnitude: "0" }, tripsCountedOn: [{ recordId: "delivery", creditBatchId: "a" }],
  });
  expect(displacedTripPreviewGaps(viewerTemplate, b.sentDeliveryTrips, "facility")).toEqual([]);
});

it("reads only the requested archived manifest when there are no linked intakes", async () => {
  vi.mocked(loadCreditBatchRollups).mockResolvedValue({ a: {
    batch: { id: "a", archivedAt: new Date(), productionEmissionsClaimedByRemovalId: "sender" },
    lineageFacts: { runs: [], applications: [] },
  } } as never);
  vi.mocked(getLatestSubmissionsForEntities).mockResolvedValue(new Map());
  const reader = { select: vi.fn() };
  await loadBatchesEmissionAutomaticFacts(ctx, ["a"], { useArchivedSubmission: true }, reader as never);
  expect(reader.select).not.toHaveBeenCalled();
  expect(getLatestSubmissionsForEntities).toHaveBeenCalledExactlyOnceWith(ctx,
    expect.objectContaining({ localEntityIds: ["sender"] }), undefined, reader, { submitted: "ledger" });
});

it("finds an archived failed intake carrier outside the requested batch", async () => {
  const carrier = { id: "a", archivedAt: new Date(), productionEmissionsClaimedByRemovalId: "sender" };
  const run = { runId: "failed", version: 1, facilityId: "site", endDay: "2026-06-15", feedstockTypeId: "type",
    feedstockIds: ["shared"], creditBatchId: carrier.id, creditBatchCode: "CB-A", kind: "failed", unresolvedReason: null };
  vi.mocked(loadCreditBatchRollups).mockResolvedValue({ b: { batch: { id: "b", facilityId: "site", archivedAt: new Date() },
    lineageFacts: { runs: [{ id: "b-run", feedstocks: [{ id: "shared", ownsTransport: true }] }], applications: [] } } } as never);
  vi.mocked(getLatestSubmissionsForEntities).mockResolvedValue(new Map([["sender", { payloadSnapshot: {
    productionSourceManifest: { version: 1, failedContributors: [run], countedTransportFeedstockIds: ["shared"] },
  } }]]) as never);
  vi.mocked(listLinkedFeedstockTrips).mockResolvedValue([{ feedstockId: "shared", code: "FS-1", deliveryDate: new Date() }]);
  const where = vi.fn().mockResolvedValueOnce([carrier]).mockResolvedValueOnce([{ id: run.runId, startTime: new Date() }]);
  const reader = archivedReader(where);
  const { b } = await loadBatchesEmissionAutomaticFacts(ctx, ["b"], { useArchivedSubmission: true }, reader as never);
  expect(b.automaticFigures["feedstock-transport"]?.magnitude).toBe("0");
  expect(b.feedstockTripsCountedOn).toMatchObject([{ recordId: "shared", creditBatchId: "a", code: "CB-A" }]);
});

it.each([
  { scenario: "changed vehicle filter", frozenIds: ["retained"] },
  { scenario: "removed component", frozenIds: ["removed"] },
  { scenario: "retained and removed components in one batch", frozenIds: ["retained", "removed"] },
])("matches the Removal send for $scenario", async ({ frozenIds }) => {
  const template: EntryObservation = {
    externalTemplateId: "template", enrichment: {},
    ...deliveryTransportTemplate({ retained: { automaticSource: "delivery-transport", scope: "operating", entryPolicy: "additive",
      origin: "reviewed", vehicleTypes: ["van"] } }),
  };
  const legs = frozenIds.map(countedComponentId => ({
    id: `trip-${countedComponentId}`, countedComponentId, vehicleType: "truck", transportClaimedByRemovalId: "r",
    loadMassKg: 1000, distanceKm: countedComponentId === "retained" ? 10 : 3,
  }));
  const deliveries = legs.map(({ id, loadMassKg }) => ({ id, code: id, deliveredWetMassKg: loadMassKg }));
  vi.mocked(loadCreditBatchRollups).mockResolvedValue({ a: { batch: { id: "a" }, lineageFacts: {
    runs: [], applications: [], runForwards: { run: [{ deliveries }] },
  } } } as never);
  vi.mocked(loadBatchDeliveryTransportFacts).mockResolvedValue(deliveryFacts({
    carriers: new Map(legs.map(({ id }) => [id, { removalId: "r", creditBatchId: "a", code: "CB-A", date: "2026-06-15" }])),
  }));
  recordedLegs = legs as never;

  const { a } = await loadBatchesEmissionAutomaticFacts(ctx, ["a"], { templatesByBatch: { a: template }, excludeDisplacedTrips: true });
  const [row] = buildBatchEmissionLines(template, [], new Map(), a);
  const sent = deliveryComponentFigures(template.lineSources, legs as never);
  const blockers = displacedTripBlockers([], { sources: template.lineSources, legs, facilityId: "facility",
    components: repairComponentsFromDefinition(template.definition) });
  const gaps = displacedTripPreviewGaps(template, a.sentDeliveryTrips, "facility");

  const accepted = frozenIds.includes("retained");
  const displaced = frozenIds.includes("removed");
  const expected = { count: accepted ? 1 : 0, magnitude: accepted ? "10" : "0" };
  expect(blockers.map(blocker => blocker.record.id)).toEqual(displaced ? ["trip-removed"] : []);
  expect(gaps.map(gap => gap.fact)).toEqual(blockers.map(blocker => blocker.fact));
  expect(sent).toEqual({ '["van"]': expected });
  expect(a.deliveryComponentFigures).toEqual(sent);
  expect(row.records).toMatchObject({ count: expected.count, figure: { magnitude: expected.magnitude } });
  expect(a.automaticFigures["delivery-transport"]?.magnitude).toBe(expected.magnitude);
  expect(a.automaticRecordCounts?.["delivery-transport"]).toBe(expected.count);
  expect(a.deliveryComponentById).toEqual(accepted ? { "trip-retained": "retained" } : {});
});

it.each(["removed", "ineligible", "no longer the owner", "last component"])("keeps a sent delivery visible when its component is %s", async scenario => {
  const owner = { automaticSource: "delivery-transport", scope: "operating", entryPolicy: "additive", origin: "reviewed" } as const;
  const truck = { ...owner, vehicleTypes: ["truck"] };
  const trike = { ...owner, vehicleTypes: ["trike"] };
  recordedLegs = [{
    id: "delivery", vehicleType: "truck", distanceKm: 10, loadMassKg: 1000, countedComponentId: "truck", transportClaimedByRemovalId: "r",
  }] as never;
  const component = (id: string) => ({ id, displayName: id === "truck" ? "Truck transport" : id, description: null, blueprintKey: "mass_distance_based_ci_emissions",
    inputs: [
      { key: "mass_distance", type: "monitored" as const, quantityKind: "mass_distance" as const },
      { key: "factor", type: "fixed" as const, quantityKind: "mass_distance_carbon_emission_factor" as const, fixedDatapointId: "factor" },
    ] });
  const activity = { unit: "km * tonne" };
  const enrichment = { mass_distance: activity, new_mass_distance: activity, factor: { unit: "kgCO2e / kilometer / metric_ton", fixedValue: "0.5" } };
  const observation = (id: string, retainsTruck: boolean): EntryObservation => ({
    externalTemplateId: id, enrichment: { trike: enrichment, truck: enrichment },
    lineSources: retainsTruck || scenario === "ineligible" ? { truck, trike }
      : scenario === "no longer the owner" ? { truck: { ...truck, automaticSource: undefined }, trike } : { trike },
    definition: { groups: [{ id: "g", key: "biochar-transport", displayName: "Transport", description: "", components: [
      ...(scenario === "last component" && !retainsTruck ? [] : [component("trike")]),
      ...(retainsTruck || scenario === "no longer the owner" ? [component("truck")] : scenario === "ineligible"
        ? [{ ...component("truck"), inputs: component("truck").inputs.map(input => input.key === "mass_distance" ? { ...input, key: "new_mass_distance" } : input) }]
        : []),
    ] }] },
  });
  const removed = observation("updated", false);
  const original = observation("original", true);
  const preview = (facts: Awaited<ReturnType<typeof loadBatchesEmissionAutomaticFacts>>[string], template: EntryObservation) =>
    buildBatchEmissionLines(template, [], new Map(), facts);
  const templatesByBatch = { a: removed, b: removed };
  const allTrips = await loadBatchesEmissionAutomaticFacts(ctx, ["a", "b"], { templatesByBatch });
  const explicitFalse = await loadBatchesEmissionAutomaticFacts(ctx, ["a", "b"], { templatesByBatch, excludeDisplacedTrips: false });
  expect(explicitFalse).toEqual(allTrips);
  expect(allTrips.a.automaticFigures["delivery-transport"]?.magnitude).toBe("10");
  expect(allTrips.a.automaticRecordCounts?.["delivery-transport"]).toBe(1);
  expect(allTrips.a.deliveryComponentById).toEqual(scenario === "ineligible" ? { delivery: "truck" } : {});
  if (scenario === "ineligible") expect(allTrips.a.deliveryComponentFigures?.['["truck"]']).toEqual({ count: 1, magnitude: "10" });

  const facts = await loadBatchesEmissionAutomaticFacts(ctx, ["a", "b"], { templatesByBatch, excludeDisplacedTrips: true });
  expect(facts.a.sentDeliveryTrips).toEqual(allTrips.a.sentDeliveryTrips);
  const lines = preview(facts.a, removed);
  if (scenario === "last component") expect(lines).toEqual([]);
  else expect(lines.find(line => line.componentId === "trike")).toMatchObject({
    state: "filled", automaticFigure: { magnitude: "0" }, entries: [],
  });
  const gaps = displacedTripPreviewGaps(removed, facts.a.sentDeliveryTrips, "facility", new Map([["truck", "Truck transport"]]));
  expect(gaps).toEqual([expect.objectContaining({ componentId: "truck", tripCount: 1, fact: expect.stringContaining("Delivery DL-1's trip was sent to Isometric on Truck transport") })]);
  const balance = buildCo2eBalance(lines, { tonnes: 1, gap: null }, gaps);
  expect(balance.netIsUpperBound).toBe(true);
  expect(balance.emissionsKg).toBe(0);
  expect(facts.a.automaticFigures["delivery-transport"]?.magnitude).toBe("0");
  expect(facts.a.automaticRecordCounts?.["delivery-transport"]).toBe(0);
  expect(Object.values(facts.a.deliveryComponentFigures ?? {}).every(figure => figure.count === 0 && figure.magnitude === "0")).toBe(true);
  expect(facts.a.deliveryComponentById).toEqual({});
  expect(gaps[0].instruction).toBe(scenario === "ineligible"
    ? "Restore the delivery transport input on Truck transport in Isometric."
    : scenario === "no longer the owner" ? "Map a vehicle type to Truck transport in the Removal template setup."
      : "Add Truck transport back to the template in Isometric, or ask Isometric support.");
  expect(displacedTripPreviewGaps(original, facts.a.sentDeliveryTrips, "facility")).toEqual([]);
  const accepted = await loadBatchesEmissionAutomaticFacts(ctx, ["a"], { templatesByBatch: { a: original }, excludeDisplacedTrips: true });
  expect(accepted.a.deliveryComponentFigures?.['["truck"]']).toEqual({ count: 1, magnitude: "10" });
  expect(facts.b.sentDeliveryTrips).toEqual([]);
  const linkedLines = preview(facts.b, removed);
  const linkedGaps = displacedTripPreviewGaps(removed, facts.b.sentDeliveryTrips, "facility");
  expect(linkedGaps).toEqual([]);
  if (scenario === "last component") expect(linkedLines).toEqual([]);
  // A linked trip on a mapped but ineligible component keeps its zero "Counted on" row: it is a record, not a trip this batch counts.
  if (scenario === "ineligible") {
    expect(facts.b.deliveryComponentById).toEqual({ delivery: "truck" });
    expect(linkedLines.flatMap(line => line.records?.tripsCountedOn ?? [])).toEqual([expect.objectContaining({ recordId: "delivery", figure: expect.objectContaining({ magnitude: "0" }) })]);
    expect(facts.b.automaticFigures["delivery-transport"]?.magnitude).toBe("0");
  } else expect(linkedLines.flatMap(line => line.records?.tripsCountedOn ?? [])).toEqual([]);
  if (scenario === "removed") expect(buildCo2eBalance(linkedLines, { tonnes: 1, gap: null }, linkedGaps).netIsUpperBound).toBe(false);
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
  const trips = ["DL-1", "DL-2"].map(code => ({ code, componentId: "truck" }));
  const [mappable] = displacedTripPreviewGaps(template(input), trips, "facility");
  expect(mappable).toMatchObject({ eligible: true, tripCount: 2, href: removalTemplateSetupHref("facility", { step: "check", templateId: "template" }) });
  const [stuck] = displacedTripPreviewGaps(template([]), trips, "facility");
  expect(stuck).toMatchObject({ eligible: false, href: removalTemplatesSettingsHref("facility") });
});

it("routes only used held trips to the viewer's truck line alongside its own positive figure", async () => {
  const trips = ["own", "used", "unused"];
  recordedLegs = trips.map(id => ({ id, vehicleType: "truck", loadMassKg: 1000, distanceKm: 2,
    countedComponentId: id === "used" ? "sender-component" : undefined })) as never;
  vi.mocked(loadCreditBatchRollups).mockResolvedValue({ a: { batch: { id: "a" }, lineageFacts: { runs: [],
    applications: trips.map(id => ({ id, delivery: { id }, removalId: id === "unused" ? "other" : "r" })),
    runForwards: { run: [{ deliveries: trips.map(id => ({ id, code: id, deliveredWetMassKg: 1000 })) }] },
  } } } as never);
  const claimed = { deliveryId: "used", deliveryCode: "DL-used", removalId: "other", removalCode: "RM-other", reason: "claimed" } as const;
  const reserved = { ...claimed, deliveryId: "unused", deliveryCode: "DL-unused", reason: "reserved" } as const;
  vi.mocked(loadBatchDeliveryTransportFacts).mockResolvedValue(deliveryFacts({
    carriers: new Map([["own", carrier]]), excluded: new Set(["used", "unused"]),
    heldElsewhere: new Map<string, typeof claimed | typeof reserved>([["used", claimed], ["unused", reserved]]),
  }));
  const template = deliveryTransportTemplate({ "viewer-component": { origin: "reviewed", scope: "operating",
    entryPolicy: "additive", automaticSource: "delivery-transport", vehicleTypes: ["truck"] } });
  const rows = async (selected: string[]) => {
    const { a } = await loadBatchesEmissionAutomaticFacts(ctx, ["a"], { removalId: "r", applicationIdsByBatch: { a: selected },
      templatesByBatch: { a: template } });
    return deriveBatchEmissionLines({ ...a, ...template, problems: [], enrichmentComplete: true, entries: [] });
  };
  const [mixed] = await rows(["own", "used"]);
  expect(mixed).toMatchObject({ componentId: "viewer-component", records: { count: 1, figure: { magnitude: "2" },
    heldDeliveryTrips: [claimed] } });
  const [own] = await rows(["own"]);
  expect(own.records?.heldDeliveryTrips).toBeUndefined();
});
