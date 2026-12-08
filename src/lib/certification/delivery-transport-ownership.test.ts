import { expect, it } from "vitest";
import { compareCarryingBatches, deliveryOwnership } from "./delivery-transport-ownership";
import { canTransferProductionReservation } from "./production-reservation-policy";
import { hasFreshRemovalDeletionLease, REMOVAL_DELETION_LEASE_KEY } from "./removal-deletion-lease";

const now = new Date("2026-06-15T10:00:00Z");
const reservation = { localEntityId: "B", localEntityType: "removal", provider: "isometric", submissionType: "removal",
  status: "draft", lockedAt: now, metadata: {} };
const free = { claimedBy: null, reservedBy: null, hasReservation: false };
const live = { ...free, reservedBy: "B", hasReservation: !canTransferProductionReservation(reservation, now.getTime()) };
const released = { ...live, hasReservation: !canTransferProductionReservation({ ...reservation, status: "rejected" }, now.getTime()) };
const lease = { [REMOVAL_DELETION_LEASE_KEY]: now.toISOString() };
const undeleted = ["A", "B"].filter(id => !hasFreshRemovalDeletionLease(id === "A" ? lease : {}, now.getTime()));

it.each([
  ["claim over live reservation", { ...live, claimedBy: "C" }, ["A"], ["A"], "A", "C", "claimed"],
  ["live reservation over perspective", live, ["A"], ["A"], "A", "B", "reserved"],
  ["unidentified live reservation", { ...live, reservedBy: null }, ["A"], ["A"], "A", null, "reserved"],
  ["transferable reservation", released, ["A", "B"], ["A", "B"], "A", "A", "preview"],
  ["either member previews", free, ["A", "B"], ["A", "B"], "B", "B", "preview"],
  ["single distinct eligible draft", free, ["A", "A", "B"], ["A"], null, "A", "soleDraft"],
  ["fresh deletion lease", free, ["A", "B"], undeleted, "A", "B", "soleDraft"],
  ["only member deleting", free, ["A"], undeleted, "A", null, "none"],
  ["nonmember perspective", free, ["A", "B"], ["A", "B", "C"], "C", null, "awaitingFirstSend"],
  ["several drafts", free, ["A", "B"], ["A", "B"], null, null, "awaitingFirstSend"],
  ["no members", free, [], ["A"], "A", null, "none"],
  ["no eligible members", free, ["A"], [], null, null, "none"],
] as const)("%s", (_case, claim, members, eligible, perspective, ownerId, reason) => {
  const owner = deliveryOwnership(claim, members, new Set<string>(eligible), perspective);
  expect([owner.ownerId, owner.reason]).toEqual([ownerId, reason]);
});

it.each([
  [free, [], "none", true],
  [free, ["A"], "soleDraft", true],
  [free, ["A", "B"], "awaitingFirstSend", true],
  [{ ...free, claimedBy: "A" }, ["A"], "claimed", false],
  [live, ["B"], "reserved", false],
] as const)("resolves a new Removal preview with %j and members %j", (claim, members, reason, counts) => {
  const owner = deliveryOwnership(claim, members, new Set<string>(members), null);
  expect(owner.reason).toBe(reason);
  expect(owner.countsForRemoval).toBe(counts);
  expect(owner.holderReason).toBe(reason === "claimed" || reason === "reserved" ? reason : undefined);
});

it.each(["possible", "confirmed"])("keeps a retired reservation with a %s registry write", externalMutation => {
  const transferable = canTransferProductionReservation({ ...reservation, status: "superseded", metadata: { externalMutation } }, now.getTime());
  const owner = deliveryOwnership({ ...live, hasReservation: !transferable }, ["A"], new Set(["A"]), "A");
  expect([owner.ownerId, owner.reason, owner.countsForRemoval]).toEqual(["B", "reserved", false]);
});

it("orders carrying batches by start date, code and id", () => {
  const batches = [
    { id: "a", code: "A", startDate: "2026-02-01" },
    { id: "b", code: "B", startDate: "2026-01-01" },
    { id: "d", code: "A", startDate: "2026-01-01" },
    { id: "c", code: "A", startDate: "2026-01-01" },
  ];
  expect(batches.sort(compareCarryingBatches).map(batch => batch.id)).toEqual(["c", "d", "b", "a"]);
});

it.each([
  ["none", [], "none"],
  ["sole eligible sibling", ["B"], "soleDraft"],
  ["several eligible siblings", ["B", "C"], "awaitingFirstSend"],
] as const)("keeps an unheld trip unallocated for an ineligible member with %s", (_label, eligible, reason) => {
  expect(deliveryOwnership(free, ["A", "B", "C"], new Set<string>(eligible), "A")).toMatchObject({
    reason, excludedFromRemoval: true, unallocated: true, knownZero: false,
  });
});

it("limits holder notes to member perspectives", () => {
  expect(deliveryOwnership(live, ["B"], new Set(), "A").holderReason).toBeUndefined();
  expect(deliveryOwnership(live, ["B", "A"], new Set(), "A").holderReason).toBe("reserved");
});

it("replays a frozen inclusion or zero after the holder disappears", () => {
  const counted = { deliveryId: "D", byRemoval: new Map([["A", new Set(["D"])]]) };
  const zero = { deliveryId: "D", byRemoval: new Map([["A", new Set<string>()]]) };
  expect(deliveryOwnership(free, ["A", "B"], new Set(["B"]), "A", counted)).toMatchObject({
    ownerId: "A", countsForRemoval: true, unallocated: false, knownZero: false,
  });
  expect(deliveryOwnership(free, ["A", "B"], new Set(["A", "B"]), "A", zero)).toMatchObject({
    countsForRemoval: false, unallocated: false, knownZero: true, sentEarlier: false, holderReason: undefined,
  });
});

it("attributes an earlier send only to a settled claim by another Removal", () => {
  const members = ["A", "B"];
  const eligible = new Set(members);
  expect(deliveryOwnership(live, members, eligible, "A")).toMatchObject({ knownZero: true, sentEarlier: false });
  expect(deliveryOwnership({ ...free, claimedBy: "B" }, members, eligible, "A"))
    .toMatchObject({ knownZero: true, sentEarlier: true });
});
