import { getLatestSubmissionsForEntities } from "./certification";
vi.mock("./certification", () => ({ getLatestSubmissionsForEntities: vi.fn() }));
import { loadBatchDeliveryCarriers } from "./batch-delivery-carriers";
vi.mock("./batch-delivery-carriers", () => ({ loadBatchDeliveryCarriers: vi.fn() }));
import { getTransportFeedstockCountedRemovals } from "./certification-lineage-guards";
vi.mock("./certification-lineage-guards", () => ({ getTransportFeedstockCountedRemovals: vi.fn() }));
import { beforeEach, expect, it, vi } from "vitest";
import { makeTestOrgContext } from "../../tests/helpers/test-org";
vi.mock("@/data-access/utils", () => ({ requireOrgScope: vi.fn(), requireOrgFacility: vi.fn() }));
vi.mock("@/data-access/credit-batches", () => ({ getCreditBatchById: vi.fn() }));
vi.mock("@/data-access/credit-batch-accounting", () => ({ loadCreditBatchRollups: vi.fn() }));
vi.mock("@/data-access/production-runs", () => ({ getProductionRunsForCertification: vi.fn() }));
vi.mock("@/data-access/credit-batch-samples", () => ({ getSamplesByCreditBatchIds: vi.fn() }));
vi.mock("@/data-access/transport-legs", () => ({ getTransportLegsForEntities: vi.fn(), listLinkedFeedstockTrips: vi.fn() }));
vi.mock("@/data-access/biochar-delivery-transport", () => ({ loadBiocharDeliveryTransportLegs: vi.fn() }));
vi.mock("@/data-access/feedstock-transport-ownership", () => ({ getFeedstockTransportOwnerBatches: vi.fn(), getFeedstockTransportOwners: vi.fn() }));
vi.mock("@/data-access/emission-automatic-masses", () => ({ getEmissionAutomaticMasses: vi.fn() }));
vi.mock("./credit-batch-emission-contributors", () => ({ loadBatchEmissionContributors: vi.fn() }));
import { loadBatchEmissionContributors } from "./credit-batch-emission-contributors";
import { loadCreditBatchRollups } from "@/data-access/credit-batch-accounting";
import { getProductionRunsForCertification } from "@/data-access/production-runs";
import { getSamplesByCreditBatchIds } from "@/data-access/credit-batch-samples";
import { getTransportLegsForEntities, listLinkedFeedstockTrips } from "@/data-access/transport-legs";
import { loadBiocharDeliveryTransportLegs } from "@/data-access/biochar-delivery-transport";
import { getEmissionAutomaticMasses } from "@/data-access/emission-automatic-masses";
import { getFeedstockTransportOwnerBatches, getFeedstockTransportOwners } from "@/data-access/feedstock-transport-ownership";
import { loadBatchesEmissionAutomaticFacts } from "./batch-emission-automatic-figures";

const ctx = makeTestOrgContext();
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(listLinkedFeedstockTrips).mockResolvedValue([]);
  vi.mocked(loadBatchDeliveryCarriers).mockResolvedValue({ carriers: new Map([["delivery", { removalId: "r", creditBatchId: "a", code: "CB-A", date: "2026-06-15" }]]), noEligibleRemoval: new Set(), notHeld: new Set(), awaiting: new Set() });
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
  vi.mocked(loadBiocharDeliveryTransportLegs).mockResolvedValue([
    { id: "delivery", entityId: "delivery", loadMassKg: 999, distanceKm: 10 },
  ] as never);
  vi.mocked(getEmissionAutomaticMasses).mockResolvedValue({ runs: {}, legs: { leg: "100" } });
  vi.mocked(getFeedstockTransportOwnerBatches).mockResolvedValue(new Map());
});

it("counts unique records and assigns the whole trip to its carrying batch", async () => {
  const facts = await loadBatchesEmissionAutomaticFacts(ctx, ["a", "b"]);
  expect(facts.a.automaticRecordCounts).toMatchObject({ "run-electricity": 1, "feedstock-transport": 1, "delivery-transport": 1, sequestration: 2, "safety-margin": 2, "biochar-dry-mass": 2 });
  expect(facts.a.automaticFigures["safety-margin"]).toEqual({ magnitude: "6.6", unit: "kg" });
  expect(facts.a.automaticFigures["run-electricity"]).toEqual({ magnitude: "12", unit: "kWh" });
  expect(facts.b.automaticFigures["run-electricity"]).toBeNull();
  expect(facts.a.automaticFigures["delivery-transport"]).toEqual({ magnitude: "19.98", unit: "km * tonne" });
  expect(facts.b.automaticFigures["delivery-transport"]).toEqual({ magnitude: "0", unit: "km * tonne" });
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

  expect(facts.a.automaticFigures["feedstock-transport"]).toEqual({ magnitude: "0.4", unit: "km * tonne" });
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
  vi.mocked(loadBatchDeliveryCarriers).mockResolvedValue({ carriers, noEligibleRemoval: new Set(), notHeld: new Set(), awaiting: new Set() });
  vi.mocked(loadCreditBatchRollups).mockResolvedValue(Object.fromEntries(["a", "b"].map(id => [id, {
    batch: { id, productionEmissionsClaimedByRemovalId: null },
    lineageFacts: { runs: [], applications: [], runForwards: { run: [{ deliveries: [{ id, deliveredWetMassKg: 1000 }] }] } },
  }])) as never);
  vi.mocked(loadBiocharDeliveryTransportLegs).mockResolvedValue(["a", "b"].map((id, index) => ({
    id, entityId: id, loadMassKg: 1000, distanceKm: index + 1,
  })) as never);
  const facts = await loadBatchesEmissionAutomaticFacts(ctx, ["a", "b"]);
  expect(loadBiocharDeliveryTransportLegs).toHaveBeenCalledExactlyOnceWith(ctx,
    { removalByDelivery: new Map([["a", "removal-a"], ["b", "removal-b"]]) }, expect.anything());
  expect(facts.a.automaticFigures["delivery-transport"]?.magnitude).toBe("2");
  expect(facts.b.automaticFigures["delivery-transport"]?.magnitude).toBe("4");
});

it("retains local, unheld, contested and other-batch records together", async () => {
  const deliveries = ["own", "other", "free", "contested", "ineligible"].map(id => ({ id, code: "DL-" + id, deliveredWetMassKg: 1000 }));
  vi.mocked(loadCreditBatchRollups).mockResolvedValue({ a: {
    batch: { id: "a", productionEmissionsClaimedByRemovalId: null },
    lineageFacts: { runs: [], applications: [{ id: "held", removalId: "r", sourceAllocation: { allocatedDryMassKg: 4 } },
      { id: "loose", removalId: null }], runForwards: { run: [{ deliveries }] } },
  } } as never);
  const carrier = { removalId: "r", creditBatchId: "a", code: "CB-A", date: "2026-06-15" };
  vi.mocked(loadBatchDeliveryCarriers).mockResolvedValue({
    carriers: new Map([["own", carrier], ["other", { ...carrier, creditBatchId: "b", code: "CB-B" }]]),
    noEligibleRemoval: new Set(["ineligible"]), notHeld: new Set(["free"]), awaiting: new Set(["contested"]),
  });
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
  const reader = { select: () => ({ from: () => ({ where: async () => [
    { id: "outside-manifest", startTime: new Date("2026-06-01") },
    { id: "failed", startTime: new Date("2026-06-02") },
    { id: "other", startTime: new Date("2026-06-03") },
  ] }) }) };
  vi.mocked(getProductionRunsForCertification).mockResolvedValue([{ id: "a", electricityKwh: 12 }, { id: "failed", electricityKwh: 5 }] as never);
  const facts = await loadBatchesEmissionAutomaticFacts(ctx, ["a"], { useArchivedSubmission: true }, reader as never);
  expect(facts.a.automaticFigures["run-electricity"]).toEqual({ magnitude: "17", unit: "kWh" });
  expect(getProductionRunsForCertification).toHaveBeenCalledExactlyOnceWith(ctx, ["a", "failed"], expect.anything());
  expect(getTransportLegsForEntities).toHaveBeenCalledExactlyOnceWith(ctx, "feedstock", ["sent-trip"], expect.anything());
  expect(getLatestSubmissionsForEntities).toHaveBeenCalledWith(ctx, expect.objectContaining({ localEntityIds: ["sender"] }),
    undefined, expect.anything(), { submitted: "ledger" });
});
