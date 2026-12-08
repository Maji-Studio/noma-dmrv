import { buildLedgerModel } from "@/lib/certification/evidence-ledger/build-model";
import { deliveryComponentTrips, deliveryComponentFigures } from "@/lib/certification/delivery-component-figures";
import { buildSubmissionLineageBlockers } from "@/lib/certification/certify-lineage-blockers";
import { certificationSubmissions } from "@/db/schema";
import { describe, expect, it, vi } from "vitest";
import { makeTestOrgContext } from "../../tests/helpers/test-org";
import { aggregateBiocharTransportMassDistance } from "@/lib/isometric/utils/aggregation";
import { loadBiocharDeliveryTransportLegs } from "./biochar-delivery-transport";
import type { db } from "@/db";
import { loadDeliveryRemovalOwnership } from "./delivery-removal-ownership";
import { deliveryOwnership } from "@/lib/certification/delivery-transport-ownership";

vi.mock("./delivery-removal-ownership", async importOriginal => ({
  ...await importOriginal<typeof import("./delivery-removal-ownership")>(),
  loadDeliveryRemovalOwnership: vi.fn(async () => ({
    ownerFor: (claim: Parameters<typeof deliveryOwnership>[0], removalId: string | null) => {
      return deliveryOwnership(claim, ["A", "B"], new Set(["A", "B"]), removalId);
    },
  })),
}));

const DELIVERY_ID = "shared-delivery";
const FULL_LOAD_KG = 6000;
const ONE_WAY_KM = 40;

function reader(owner: string | null, mass: number | null = FULL_LOAD_KG, distance: number | null = ONE_WAY_KM, trips: unknown = [], vehicleType = "trike") {
  const rows = [{ delivery: { organizationId: makeTestOrgContext().organizationId, id: DELIVERY_ID, code: "DL-1", deliveredWetMassKg: mass,
    transportClaimedByRemovalId: owner, distanceKmOverride: distance },
    vehicleType, facility: { name: "Origin" }, orderLocationId: null, transportEvidenceDocumentCount: 0 }];
  const query = { from: () => query, innerJoin: () => query, leftJoin: () => query, where: () => ({ orderBy: async () => rows }) };
  return { select: () => ({ from: (table: unknown) => table === certificationSubmissions
    ? { where: () => ({ orderBy: async () => [{ trips }] }) } : query }) } as unknown as typeof db;
}

describe("whole delivery transport", () => {
  it.each([
    { owner: null, removalId: "A", expected: 240 },
    { owner: "A", removalId: "A", expected: 240 },
    { owner: "A", removalId: "B", expected: 0 },
    { owner: "A", removalId: null, expected: 0 },
    { owner: null, removalId: "B", expected: 240 },
  ])("counts the load once for $removalId with owner $owner", async ({ owner, removalId, expected }) => {
    const legs = await loadBiocharDeliveryTransportLegs(makeTestOrgContext(), {
      removalId, deliveryIds: [DELIVERY_ID, DELIVERY_ID],
    }, reader(owner));
    expect(legs).toHaveLength(expected ? 1 : 0);
    expect(aggregateBiocharTransportMassDistance(legs, !legs.length).massDistanceTonneKm).toBe(expected);
  });

  it("previews an unassigned trip without loading facility membership", async () => {
    vi.mocked(loadDeliveryRemovalOwnership).mockClear();
    const legs = await loadBiocharDeliveryTransportLegs(makeTestOrgContext(), {
      removalId: null, deliveryIds: [DELIVERY_ID],
    }, reader(null));
    expect(legs.map(leg => leg.id)).toEqual([DELIVERY_ID]);
    expect(loadDeliveryRemovalOwnership).not.toHaveBeenCalled();
  });

  it.each([[null, ONE_WAY_KM], [FULL_LOAD_KG, null]])("blocks an incomplete trip", async (mass, distance) => {
    const legs = await loadBiocharDeliveryTransportLegs(makeTestOrgContext(), {
      removalId: "A", deliveryIds: [DELIVERY_ID],
    }, reader(null, mass, distance));
    expect(legs).toHaveLength(1);
    expect(aggregateBiocharTransportMassDistance(legs)).toMatchObject({ massDistanceTonneKm: null, warning: expect.any(String) });
  });
});

it("reads a claimed delivery’s recorded whole load once for Allocation", async () => {
  const scope = { deliveryIds: [DELIVERY_ID, DELIVERY_ID] };
  const legs = await loadBiocharDeliveryTransportLegs(makeTestOrgContext(), scope, reader("owner"));
  expect(legs).toMatchObject([{ id: DELIVERY_ID, loadMassKg: FULL_LOAD_KG, distanceKm: ONE_WAY_KM }]);
});

it.each(["remap", "retype"])("rebuilds an unsplit send after a %s using the submitted trip identity", async change => {
  const ctx = makeTestOrgContext();
  const scope = { removalId: "A", deliveryIds: [DELIVERY_ID] };
  const owner = { scope: "operating", origin: "reviewed", entryPolicy: "additive", automaticSource: "delivery-transport" } as const;
  const first = await loadBiocharDeliveryTransportLegs(ctx, scope, reader(null));
  const snapshot = deliveryComponentTrips({ original: owner }, first);
  expect(snapshot).toMatchObject([{ componentId: "original", deliveryId: DELIVERY_ID, vehicleType: "trike" }]);
  const rebuilt = await loadBiocharDeliveryTransportLegs(ctx, scope,
    reader("A", FULL_LOAD_KG, ONE_WAY_KM, snapshot, change === "retype" ? "van" : "trike"));
  const evidence = buildLedgerModel({ legsByCategory: { feedstock: [], biochar: rebuilt, sample: [] },
    organizationName: "Operator", memberBatchCodes: null, facilityName: null, externalProjectId: null, generatedAtIso: "today" });
  expect(evidence.categories.find(row => row.key === "biochar")?.legs[0].vehicle).toBe("trike");
  const sources = { original: { ...owner, vehicleTypes: ["truck"] }, other: { ...owner, vehicleTypes: ["trike"] } };
  expect(deliveryComponentFigures(sources, rebuilt)).toEqual({
    '["truck"]': { magnitude: "240", count: 1 }, '["trike"]': { magnitude: "0", count: 0 },
  });
  expect(deliveryComponentTrips(sources, rebuilt)).toEqual(snapshot);
  const replacement = { replacement: sources.original, other: sources.other };
  const lineages = [{ delivery: { id: DELIVERY_ID, code: "DL-1", proofOfDeliveryCount: 1, customerLocationId: "site" }, application: {} }] as unknown as Parameters<typeof buildSubmissionLineageBlockers>[0];
  expect(buildSubmissionLineageBlockers(lineages, [], {}, ["biochar"], undefined, {
    sources: replacement, legs: rebuilt, facilityId: "f",
  })).toContainEqual(expect.objectContaining({ kind: "deliveryVehicle", fixTarget: "certificationTemplates", record: {
    id: DELIVERY_ID, code: "DL-1", href: "/settings/removal-templates?facility=f",
  } }));
  expect(buildSubmissionLineageBlockers([], [], {}, ["biochar"], undefined, { sources, legs: rebuilt, facilityId: "f" })).toEqual([]);
});

it("uses the live vehicle type for a sent trip without a saved vehicle type", async () => {
  const legs = await loadBiocharDeliveryTransportLegs(makeTestOrgContext(), { removalId: "A", deliveryIds: [DELIVERY_ID] },
    reader("A", FULL_LOAD_KG, ONE_WAY_KM, [{ deliveryId: DELIVERY_ID, componentId: "original", loadMassKg: FULL_LOAD_KG, distanceKm: ONE_WAY_KM }], "truck"));
  expect(legs[0]).toMatchObject({ countedComponentId: "original", vehicleType: "truck" });
});
