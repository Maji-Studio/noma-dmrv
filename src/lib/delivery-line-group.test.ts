import { describe, expect, it } from "vitest";
import { deliveryDrawGroup, repostsBin, type DeliveryGroupRow } from "./delivery-line-group";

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
