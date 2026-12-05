import { describe, expect, it } from "vitest";
import { memberEntryFingerprintsMatch, removalEntrySetsMatch, type ObservedEntryRevision } from "./removal-entry-snapshot";

const held: ObservedEntryRevision = {
  entryId: "held", contentRevision: 2, version: 3, heldForRemovalId: "another-removal",
};
const reserved: ObservedEntryRevision = {
  entryId: "reserved", contentRevision: 1, version: 2, heldForRemovalId: null,
};
const observed = [held, reserved];

describe("removalEntrySetsMatch", () => {
  it("matches by ID and content revision regardless of order or reservation version", () => {
    const afterReservation = { ...held, version: held.version + 1 };
    expect(removalEntrySetsMatch(observed, [reserved, afterReservation])).toBe(true);
    expect(removalEntrySetsMatch([], [])).toBe(true);
  });

  it.each([
    [[], observed],
    [observed, [held]],
    [observed, [held, { ...reserved, entryId: "replacement" }]],
    [observed, [held, { ...reserved, contentRevision: reserved.contentRevision + 1 }]],
    [observed, [held, held]],
  ])("refuses a different selection", (frozen, live) => {
    expect(removalEntrySetsMatch(frozen, live)).toBe(false);
  });
});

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
    { change: "an entry was duplicated", live: [held, held] },
  ])("refuses when $change", ({ live }) => {
    expect(memberEntryFingerprintsMatch(observed, live)).toBe(false);
  });
});
