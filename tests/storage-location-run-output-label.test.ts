import { describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { enrichStorageLocationRows } from "@/data-access/storage-location-enrichment";
import { FAILED_RUN_OUTPUT_ACTIVITY_LABEL, RUN_OUTPUT_ACTIVITY_LABEL } from "@/lib/mass-moisture";
import { seedOutputStockParents } from "./helpers/output-stock-fixture";

const ROLLBACK = new Error("Roll back enrichment fixture");

/** The bin card's last-activity label for the run that filled the bin. */
async function runOutputLabel(uncarbonized: boolean): Promise<string | undefined> {
  let label: string | undefined;
  await expect(db.transaction(async (tx) => {
    vi.spyOn(db, "transaction").mockImplementation(async (callback) => callback(tx));
    vi.spyOn(db, "select").mockImplementation(tx.select.bind(tx));
    try {
      const parents = await seedOutputStockParents(tx as unknown as typeof db, { uncarbonized });
      const [enriched] = await enrichStorageLocationRows(parents.ctx, [{
        ...parents.source, facilityCode: parents.facility.code, facilityName: parents.facility.name,
        feedstockTypeName: null, formulationName: null,
      }]);
      label = enriched.lastActivity?.label;
    } finally {
      vi.restoreAllMocks();
    }
    throw ROLLBACK;
  })).rejects.toBe(ROLLBACK);
  return label;
}

describe("bin activity label for a run's output", () => {
  it("calls a Complete run's output Biochar produced", async () => {
    expect(await runOutputLabel(false)).toBe(RUN_OUTPUT_ACTIVITY_LABEL);
  });

  it("calls a Failed run's output Uncarbonized output", async () => {
    expect(await runOutputLabel(true)).toBe(FAILED_RUN_OUTPUT_ACTIVITY_LABEL);
  });
});
