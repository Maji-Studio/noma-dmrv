import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainOfCustodyData } from "@/data-access/chain-of-custody";
import { loadBiocharDeliveryTransportLegs } from "@/data-access/biochar-delivery-transport";
import { getTransportLegsWithEvidenceForEntities } from "@/data-access/transport-legs";
import { buildLedgerModel } from "@/lib/certification/evidence-ledger/build-model";
import { aggregateProductionRuns, enrichWithTransportLegs, type ProductionRunForCertification } from "@/lib/isometric/utils/aggregation";
import { makeTestOrgContext } from "../../../tests/helpers/test-org";
import { loadTransportLegsByCategory } from "./shared";

vi.mock("@/data-access/biochar-delivery-transport", () => ({ loadBiocharDeliveryTransportLegs: vi.fn() }));
vi.mock("@/data-access/transport-legs", () => ({ getTransportLegsWithEvidenceForEntities: vi.fn() }));

const lineages = [{ delivery: { id: "delivery-1" }, application: { biocharAppliedTons: 0.025 } }] as ChainOfCustodyData[];
const entityIds = { feedstockIds: [], biocharProductIds: ["product-1"], sampleIds: [] };
const runs = [{
  id: "run-1", code: "PR-1", biocharDryMassKg: 100, feedstockMassDryKg: 200,
  dieselOperationLiters: 0, dieselGensetLiters: 0, preprocessingFuelLiters: 0, electricityKwh: 0,
  startTime: new Date("2026-01-01"), endTime: new Date("2026-01-02"), samples: [],
}] as unknown as ProductionRunForCertification[];
const metadata = { organizationName: "Example Carbon", memberBatchCodes: null, facilityName: null, externalProjectId: null, generatedAtIso: "2026-01-01T00:00:00.000Z" };

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getTransportLegsWithEvidenceForEntities).mockResolvedValue([]);
  vi.mocked(loadBiocharDeliveryTransportLegs).mockResolvedValue([{
    id: "delivery-1", entityId: "delivery-1", entityType: "biochar",
    distanceKm: 0, loadMassKg: 25, isDerived: true,
    transportMethodType: "road", calculationMethodType: "distance_based",
  } as never]);
});

describe("template-scoped biochar transport", () => {
  it("omits incomplete delivery routes from submission aggregation and ledger when not required", async () => {
    const legs = await loadTransportLegsByCategory(makeTestOrgContext(), entityIds, lineages, [], "removal");
    expect(loadBiocharDeliveryTransportLegs).not.toHaveBeenCalled();
    expect(legs.biochar).toEqual([]);
    const aggregate = enrichWithTransportLegs(aggregateProductionRuns(runs), legs);
    expect(aggregate.warnings).toEqual([]);
    expect(aggregate.biocharTransportMassDistanceTonneKm).toBeNull();
    expect(buildLedgerModel({ ...metadata, legsByCategory: legs }).categories[1].legs).toEqual([]);
  });

  it("retains missing-distance blockers for submission and ledger when required", async () => {
    const legs = await loadTransportLegsByCategory(makeTestOrgContext(), entityIds, lineages, ["biochar"], "removal");
    expect(loadBiocharDeliveryTransportLegs).toHaveBeenCalledWith(makeTestOrgContext(), { deliveryIds: ["delivery-1"], removalId: "removal", includeExcluded: true });
    expect(enrichWithTransportLegs(aggregateProductionRuns(runs), legs).warnings).not.toEqual([]);
    expect(() => buildLedgerModel({ ...metadata, legsByCategory: legs })).toThrow();
  });
});


it("carries transport owned elsewhere to submission aggregation and the ledger with no synthetic legs", async () => {
  const legs = await loadTransportLegsByCategory(makeTestOrgContext(), {
    ...entityIds, feedstockTransportOwnedElsewhere: true,
  }, lineages, [], "removal");
  expect(legs.feedstock).toEqual([]);
  expect(enrichWithTransportLegs(aggregateProductionRuns(runs), legs).feedstockTransportMassDistanceTonneKm).toBe(0);
  expect(buildLedgerModel({ ...metadata, legsByCategory: legs }).categories[0]).toMatchObject({ legs: [], subtotalTkm: 0 });
});

it("filters earlier claims from eligible legs and preserves their frozen component ids", async () => {
  vi.mocked(loadBiocharDeliveryTransportLegs).mockResolvedValue([
    { id: "old", sentEarlier: true, excludedFromRemoval: true, vehicleType: "trike", transportClaimedByRemovalId: "earlier", countedComponentId: "truck" },
    { id: "current", transportClaimedByRemovalId: "removal", countedComponentId: "trike" },
    { id: "new" },
  ] as never);
  const legs = await loadTransportLegsByCategory(makeTestOrgContext(), entityIds, lineages, ["biochar"], "removal");
  expect(legs.biochar.map(leg => leg.id)).toEqual(["current", "new"]);
  expect(legs.biocharEarlierComponentIds).toEqual(["truck"]);
});

it.each([
  [["claimed"], true],
  [["reserved"], true],
  [["frozen-zero"], true],
  [["claimed", "reserved"], true],
  [["reserved", "none"], false],
  [["none"], false],
  [[], false],
] as const)("reports transport owned elsewhere for %j as %s", async (reasons, expected) => {
  vi.mocked(loadBiocharDeliveryTransportLegs).mockResolvedValue(reasons.map((reason, index) => ({
    id: String(index), excludedFromRemoval: true, knownZero: reason !== "none", unallocated: reason === "none",
    sentEarlier: reason === "claimed", countedComponentId: "component",
  })) as never);
  const legs = await loadTransportLegsByCategory(makeTestOrgContext(), entityIds, lineages, ["biochar"], "removal");
  expect(legs.biocharTransportOwnedElsewhere).toBe(expected);
  expect(legs.biocharTransportSentEarlier).toBe(reasons.length === 1 && reasons[0] === "claimed");
  expect(legs.biocharEarlierComponentIds).toEqual(reasons.some(reason => reason === "claimed") ? ["component"] : []);
  expect(enrichWithTransportLegs(aggregateProductionRuns(runs), legs).biocharTransportMassDistanceTonneKm).toBe(expected ? 0 : null);
});
