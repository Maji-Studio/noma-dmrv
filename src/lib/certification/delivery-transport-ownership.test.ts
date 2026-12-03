import { expect, it } from "vitest";
import { compareCarryingBatches, deliveryDisposition, deliveryTransportOwner } from "./delivery-transport-ownership";

it("honors the claim, live reservation or single eligible draft in order", () => {
  const claim = { claimedBy: "claimed", reservedBy: "reserved", hasReservation: true };
  expect(deliveryTransportOwner(claim, ["draft"])).toBe("claimed");
  expect(deliveryTransportOwner({ ...claim, claimedBy: null }, ["draft"])).toBe("reserved");
  const free = { ...claim, claimedBy: null, hasReservation: false };
  expect(deliveryTransportOwner(free, ["draft", "draft"])).toBe("draft");
  expect(deliveryTransportOwner(free, ["one", "two"])).toBeNull();
  expect(deliveryTransportOwner(free, [])).toBeNull();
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

it("waits for first send only when distinct eligible drafts compete for a free trip", () => {
  const free = { claimedBy: null, reservedBy: null, hasReservation: false };
  const eligible = new Set(["a", "b"]);
  for (const members of [[], ["ineligible"], ["a", "a"]]) {
    expect(deliveryDisposition(free, members, eligible).awaitingFirstSend).toBe(false);
  }
  expect(deliveryDisposition(free, ["a", "b"], eligible)).toEqual({ ownerId: null, awaitingFirstSend: true });
  expect(deliveryDisposition({ ...free, hasReservation: true }, ["a", "b"], eligible).awaitingFirstSend).toBe(false);
});
