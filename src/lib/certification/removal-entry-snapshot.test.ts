import { describe, expect, it } from "vitest";
import { memberEntryFingerprintsMatch, type ObservedEntryRevision } from "./removal-entry-snapshot";

const held: ObservedEntryRevision = {
  entryId: "held", contentRevision: 2, version: 3, heldForRemovalId: "another-removal", reservationLive: null,
};
const reserved: ObservedEntryRevision = {
  entryId: "reserved", contentRevision: 1, version: 2, heldForRemovalId: null, reservationLive: true,
};
const observed = [held, reserved];

describe("memberEntryFingerprintsMatch", () => {
  it("matches equal sets in either order", () => {
    expect(memberEntryFingerprintsMatch(observed, [{ ...reserved }, { ...held }])).toBe(true);
    expect(memberEntryFingerprintsMatch([], [])).toBe(true);
  });

  it.each([
    { change: "an entry was added", live: [...observed, { ...held, entryId: "added" }] },
    { change: "an entry was removed", live: [held] },
    { change: "an entry ID changed", live: [{ ...held, entryId: "added" }, reserved] },
    { change: "a revision changed", live: [{ ...held, contentRevision: held.contentRevision + 1 }, reserved] },
    { change: "a version changed", live: [{ ...held, version: held.version + 1 }, reserved] },
    { change: "a hold was released", live: [{ ...held, heldForRemovalId: null }, reserved] },
    { change: "a competing reservation expired", live: [held, { ...reserved, reservationLive: false }] },
    { change: "an entry was duplicated", live: [held, held] },
  ])("refuses when $change", ({ live }) => {
    expect(memberEntryFingerprintsMatch(observed, live)).toBe(false);
  });
});
