import { describe, expect, it } from "vitest";
import { makeTestOrgContext } from "../../tests/helpers/test-org";
import { aggregateBiocharTransportMassDistance } from "@/lib/isometric/utils/aggregation";
import { loadBiocharDeliveryTransportLegs } from "./biochar-delivery-transport";
import type { Executor } from "./utils";

const DELIVERY_ID = "shared-delivery";
const FULL_LOAD_KG = 6000;
const ONE_WAY_KM = 40;

function reader(owner: string | null, mass: number | null = FULL_LOAD_KG, distance: number | null = ONE_WAY_KM) {
  const rows = [{ delivery: { id: DELIVERY_ID, code: "DL-1", deliveredWetMassKg: mass,
    transportClaimedByRemovalId: owner, distanceKmOverride: distance },
    facility: { name: "Origin" }, orderLocationId: null, transportEvidenceDocumentCount: 0 }];
  const query = { from: () => query, innerJoin: () => query, leftJoin: () => query, where: async () => rows };
  return { select: () => query } as unknown as Executor;
}

describe("whole delivery transport", () => {
  it.each([
    { owner: null, removalId: "A", expected: 480 },
    { owner: "A", removalId: "A", expected: 480 },
    { owner: "A", removalId: "B", expected: 0 },
    { owner: null, removalId: "B", expected: 480 },
  ])("counts the load once for $removalId with owner $owner", async ({ owner, removalId, expected }) => {
    const legs = await loadBiocharDeliveryTransportLegs(makeTestOrgContext(), {
      removalId, deliveryIds: [DELIVERY_ID, DELIVERY_ID],
    }, reader(owner));
    expect(legs).toHaveLength(expected ? 1 : 0);
    expect(aggregateBiocharTransportMassDistance(legs, !legs.length).massDistanceTonneKm).toBe(expected);
  });

  it.each([[null, ONE_WAY_KM], [FULL_LOAD_KG, null]])("blocks an incomplete trip", async (mass, distance) => {
    const legs = await loadBiocharDeliveryTransportLegs(makeTestOrgContext(), {
      removalId: "A", deliveryIds: [DELIVERY_ID],
    }, reader(null, mass, distance));
    expect(legs).toHaveLength(1);
    expect(aggregateBiocharTransportMassDistance(legs)).toMatchObject({ massDistanceTonneKm: null, warning: expect.any(String) });
  });
});

it("combines supplied masses on one delivery when reading selected loads", async () => {
  const slices = [100, 250].map(loadMassKg => ({ deliveryId: DELIVERY_ID, loadMassKg }));
  const legs = await loadBiocharDeliveryTransportLegs(makeTestOrgContext(), slices, reader("owner"));
  expect(legs).toMatchObject([{ id: DELIVERY_ID, loadMassKg: 350, distanceKm: ONE_WAY_KM }]);
});
