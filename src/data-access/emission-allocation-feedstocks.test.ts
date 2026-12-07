import { describe, expect, it, vi } from "vitest";
import type { FeedstockDeliveryUsage } from "@/types/feedstock-delivery-usage";
import { regroupUsageByContributors } from "./emission-allocation-feedstocks";

vi.mock("@/db", () => ({ db: {} }));

const usage = (): FeedstockDeliveryUsage => ({
  id: "fs-1", code: "FS-1", intakeWetKg: 2000, stillInBinWetKg: 500, lostWetKg: 0, countWetKg: 0, ingredientWetKg: 0,
  creditBatches: [{ creditBatchId: "cb-1", code: "CB-1", wetKg: 1000 }], unbatchedRunWetKg: 500, owningBatch: null,
});

describe("regroupUsageByContributors", () => {
  it("counts a failed run's draw in the batch the contributor map names, not under no credit batch", () => {
    const row = usage();
    regroupUsageByContributors(row, [
      { runId: "r1", creditBatchId: "cb-1", wetKg: 400 },
      { runId: "r2", creditBatchId: "cb-1", wetKg: 600 },
      { runId: "failed", creditBatchId: "cb-1", wetKg: 500 },
    ], new Map([["cb-1", "CB-1"]]));
    expect(row.creditBatches).toEqual([{ creditBatchId: "cb-1", code: "CB-1", wetKg: 1500 }]);
    expect(row.unbatchedRunWetKg).toBe(0);
  });

  it("keeps a draw on no batch when no contributor names one", () => {
    const row = usage();
    regroupUsageByContributors(row, [{ runId: "r3", creditBatchId: null, wetKg: 250.5 }], new Map());
    expect(row.creditBatches).toEqual([]);
    expect(row.unbatchedRunWetKg).toBe(250.5);
  });
});
