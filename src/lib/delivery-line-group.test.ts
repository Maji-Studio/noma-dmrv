import { describe, expect, it } from "vitest";
import { deliveryDrawGroup, repostsBin, savedLineEdited, type DeliveryGroupRow, type SavedLineStock } from "./delivery-line-group";

const BIN = "bin-a";
const OTHER = "bin-b";
const request = (orderId: string, kg: number, id?: string, storageLocationId = BIN) =>
  ({ ...(id ? { id } : {}), orderId, storageLocationId, deliveredWetMassKg: kg, moisturePercent: 20 });
const saved = (id: string, storageLocationId = BIN) => ({ id, storageLocationId });

describe("repostsBin", () => {
  it("keeps a bin whose saved draw is unchanged, even with new orders on it", () => {
    const rows: DeliveryGroupRow[] = [
      { id: "s1", storageLocationId: BIN, request: request("o1", 100, "s1"), stockChanged: false },
      { storageLocationId: BIN, request: request("o2", 50), stockChanged: false },
    ];
    expect(repostsBin(rows, BIN, [saved("s1")])).toBe(false);
  });

  it("corrects one saved order alone on its bin on its own", () => {
    const rows: DeliveryGroupRow[] = [{ id: "s1", storageLocationId: BIN, request: request("o1", 90, "s1"), stockChanged: true }];
    expect(repostsBin(rows, BIN, [saved("s1")])).toBe(false);
  });

  it("posts again a bin where a saved draw changed beside another line, or a saved draw left", () => {
    const changed: DeliveryGroupRow[] = [
      { id: "s1", storageLocationId: BIN, request: request("o1", 90, "s1"), stockChanged: true },
      { id: "s2", storageLocationId: BIN, request: request("o2", 40, "s2"), stockChanged: false },
    ];
    expect(repostsBin(changed, BIN, [saved("s1"), saved("s2")])).toBe(true);
    const removed: DeliveryGroupRow[] = [{ storageLocationId: BIN, request: request("o3", 40), stockChanged: false }];
    expect(repostsBin(removed, BIN, [saved("s1")])).toBe(true);
  });
});

describe("deliveryDrawGroup", () => {
  it("plans two changed saved siblings with every line on the bin, its position and the first saved draw", () => {
    const rows: DeliveryGroupRow[] = [
      { id: "s1", storageLocationId: BIN, request: request("o1", 90, "s1"), stockChanged: true },
      { id: "s3", storageLocationId: OTHER, request: request("o3", 10, "s3", OTHER), stockChanged: false },
      { id: "s2", storageLocationId: BIN, request: request("o2", 60, "s2"), stockChanged: true },
    ];
    const savedLines = [saved("s1"), saved("s3", OTHER), saved("s2")];
    expect(deliveryDrawGroup(rows, 2, savedLines, "m1")).toEqual({ lines: [rows[0].request, rows[2].request], position: 1, restoreMovementId: "m1" });
  });

  it("waits on a posted-again bin until every line on it is complete", () => {
    const rows: DeliveryGroupRow[] = [
      { id: "s1", storageLocationId: BIN, request: request("o1", 90, "s1"), stockChanged: true },
      { storageLocationId: BIN, request: null, stockChanged: false },
    ];
    expect(deliveryDrawGroup(rows, 0, [saved("s1")], "m1")).toBeNull();
  });

  it("plans new orders added beside an unchanged saved order among themselves, in list order", () => {
    const rows: DeliveryGroupRow[] = [
      { id: "s1", storageLocationId: BIN, request: request("o1", 100, "s1"), stockChanged: false },
      { storageLocationId: BIN, request: request("o2", 50), stockChanged: false },
      { storageLocationId: BIN, request: request("o3", 30), stockChanged: false },
    ];
    expect(deliveryDrawGroup(rows, 2, [saved("s1")], undefined)).toEqual({ lines: [rows[1].request, rows[2].request], position: 1 });
    // The unchanged saved order previews nothing; it is not drawn again.
    expect(deliveryDrawGroup(rows, 0, [saved("s1")], undefined)).toBeNull();
  });

  it("previews a lone new order alone", () => {
    const rows: DeliveryGroupRow[] = [{ storageLocationId: BIN, request: request("o1", 50), stockChanged: false }];
    expect(deliveryDrawGroup(rows, 0, [], undefined)).toBeNull();
  });
});

describe("savedLineEdited and the repost it causes", () => {
  const A: SavedLineStock = { deliveredWetMassKg: 100, moistureContentPercent: 20, openedSources: [{ layerId: "p1", moisturePercent: 20 }] };
  const B: SavedLineStock = { deliveredWetMassKg: 40, moistureContentPercent: 20, openedSources: [{ layerId: "p1", moisturePercent: 20 }] };
  const untouched = { moisturePercent: null, sources: null, readingsTouched: false };
  const rowsFor = (aKg: number): DeliveryGroupRow[] => [
    { id: "s1", storageLocationId: BIN, request: request("o1", aKg, "s1"), stockChanged: savedLineEdited(A, { wetMassKg: aKg, ...untouched }, false) },
    { id: "s2", storageLocationId: BIN, request: request("o2", 40, "s2"), stockChanged: savedLineEdited(B, { wetMassKg: 40, ...untouched }, false) },
  ];

  it("reposts after an edit and stops once the edit is undone, for every row", () => {
    expect(repostsBin(rowsFor(90), BIN, [saved("s1"), saved("s2")])).toBe(true);
    // The other row never turns changed because the bin is posted again.
    expect(rowsFor(90)[1].stockChanged).toBe(false);
    expect(repostsBin(rowsFor(100), BIN, [saved("s1"), saved("s2")])).toBe(false);
  });

  it("reposts when a saved order is removed", () => {
    const rows: DeliveryGroupRow[] = [rowsFor(100)[1]];
    expect(repostsBin(rows, BIN, [saved("s1"), saved("s2")])).toBe(true);
  });

  it("does not repost for a new order on the bin: the save plans it after the saved draws", () => {
    const rows: DeliveryGroupRow[] = [...rowsFor(100), { storageLocationId: BIN, request: request("o3", 30), stockChanged: false }];
    expect(repostsBin(rows, BIN, [saved("s1"), saved("s2")])).toBe(false);
  });

  it("counts sub-bin readings only when the operator touched them, compared as numbers", () => {
    // Untouched readings that the plan cannot complete (a reading the save does not need) are no edit.
    expect(savedLineEdited(A, { wetMassKg: 100, moisturePercent: null, sources: null, readingsTouched: false }, false)).toBe(false);
    expect(savedLineEdited(A, { wetMassKg: 100, moisturePercent: null, sources: [{ layerId: "p1", moisturePercent: 20 }], readingsTouched: true }, false)).toBe(false);
    expect(savedLineEdited(A, { wetMassKg: 100, moisturePercent: null, sources: [{ layerId: "p1", moisturePercent: 25 }], readingsTouched: true }, false)).toBe(true);
    expect(savedLineEdited(A, { wetMassKg: 100, moisturePercent: null, sources: null, readingsTouched: true }, false)).toBe(true);
  });

  it("counts the date and the single moisture, and keeps an unknown moisture left empty unchanged", () => {
    expect(savedLineEdited(A, { wetMassKg: 100, moisturePercent: 20 }, true)).toBe(true);
    expect(savedLineEdited(A, { wetMassKg: 100, moisturePercent: 25 }, false)).toBe(true);
    expect(savedLineEdited({ ...A, moistureContentPercent: null }, { wetMassKg: 100, moisturePercent: null }, false)).toBe(false);
  });
});
