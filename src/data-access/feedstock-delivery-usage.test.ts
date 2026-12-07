import { describe, expect, it, vi } from "vitest";
import { makeTestOrgContext } from "../../tests/helpers/test-org";
import { getFeedstockDeliveryUsage } from "./feedstock-delivery-usage";

vi.mock("@/db", () => ({ db: {} }));
vi.mock("./feedstock-bin-ledger", () => ({ replayFeedstockBinStock: vi.fn() }));
vi.mock("./feedstock-transport-ownership", () => ({ getFeedstockTransportOwnerBatches: vi.fn().mockResolvedValue(new Map()) }));

const ctx = makeTestOrgContext();

/** A reader whose every select chain resolves to the next queued result. */
function readerReturning(...results: unknown[][]) {
  const queue = [...results];
  const chain = (rows: unknown[]): unknown => new Proxy({}, {
    get: (_target, key) => key === "then" ? (resolve: (value: unknown[]) => unknown) => resolve(rows) : () => chain(rows),
  });
  return { select: () => chain(queue.shift() ?? []), selectDistinct: () => chain([]) } as never;
}

describe("getFeedstockDeliveryUsage", () => {
  const delivery = { id: "fs-1", code: "FS-1", massWetKg: "2000", storageLocationId: null };

  it("counts a failed run's draw in the batch the contributor map names", async () => {
    const shares = [
      { feedstockId: "fs-1", runId: "done", wetKg: 1000, creditBatchId: "cb-1", code: "CB-1" },
      { feedstockId: "fs-1", runId: "failed", wetKg: 500, creditBatchId: null, code: null },
    ];
    const reader = readerReturning([delivery], shares, [{ id: "cb-1", code: "CB-1" }]);
    const [usage] = await getFeedstockDeliveryUsage(ctx, { feedstockIds: ["fs-1"] }, new Map([["failed", "cb-1"]]), reader);
    expect(usage.creditBatches).toEqual([{ creditBatchId: "cb-1", code: "CB-1", wetKg: 1500 }]);
    expect(usage.unbatchedRunWetKg).toBe(0);
  });

  it("keeps a draw on no batch without a contributor", async () => {
    const shares = [{ feedstockId: "fs-1", runId: "failed", wetKg: 500, creditBatchId: null, code: null }];
    const [usage] = await getFeedstockDeliveryUsage(ctx, { feedstockIds: ["fs-1"] }, new Map(), readerReturning([delivery], shares));
    expect(usage.creditBatches).toEqual([]);
    expect(usage.unbatchedRunWetKg).toBe(500);
  });

  it("counts a draw whose only share is the failed run in the batch the map names", async () => {
    const shares = [{ feedstockId: "fs-1", runId: "failed", wetKg: 500, creditBatchId: null, code: null }];
    const reader = readerReturning([delivery], shares, [{ id: "cb-1", code: "CB-1" }]);
    const [usage] = await getFeedstockDeliveryUsage(ctx, { feedstockIds: ["fs-1"] }, new Map([["failed", "cb-1"]]), reader);
    expect(usage.creditBatches).toEqual([{ creditBatchId: "cb-1", code: "CB-1", wetKg: 500 }]);
    expect(usage.unbatchedRunWetKg).toBe(0);
  });
});
