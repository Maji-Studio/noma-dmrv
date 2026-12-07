import { describe, expect, it } from "vitest";
import type { CreditBatchProductionRunOption } from "@/data-access/credit-batches";
import { claimedProductionInputs } from "./claimed-production-inputs";

function run(id: string, status: CreditBatchProductionRunOption["status"], inputs: Partial<CreditBatchProductionRunOption> = {}): CreditBatchProductionRunOption {
  return {
    id, code: id, date: "2026-09-10", status, biocharStorageName: null, biocharOutputKg: null, biocharDryMassKg: null,
    feedstockMassDryKg: null, dieselOperationLiters: null, dieselGensetLiters: null, preprocessingFuelLiters: null,
    electricityKwh: null, feedstockTypeIds: ["type-1"], assignedCreditBatchId: null, assignedCreditBatchCode: null,
    ...inputs,
  };
}

const complete = run("complete", "complete", { dieselOperationLiters: 10, electricityKwh: 20, feedstockMassDryKg: 800 });
const running = run("running", "running", { dieselOperationLiters: 60, dieselGensetLiters: 40, electricityKwh: 50, feedstockMassDryKg: 320 });
const failed = run("failed", "failed", { dieselOperationLiters: 5, electricityKwh: 10, feedstockMassDryKg: 400 });

describe("claimedProductionInputs (#1779)", () => {
  it("claims what the Removal sends: complete members and failed contributors, not running runs", () => {
    const claimed = claimedProductionInputs([running, complete], new Set(["complete"]), [failed]);
    expect(claimed.totals).toMatchObject({ dieselLiters: 15, electricityKwh: 30, feedstockDryKg: 1_200 });
    expect(claimed.runningLine).toBe("1 running run (0.32 t, 100 L, 50 kWh) is not counted until it is complete.");
    expect(claimed.failedLine).toBe("Includes 1 failed run (0.40 t, 5 L, 10 kWh), emissions only.");
  });

  it("names several failed runs, and has no failed line without them", () => {
    const second = run("failed-2", "failed", { dieselGensetLiters: 2 });
    expect(claimedProductionInputs([], new Set(), [failed, second]).failedLine).toBe("Includes 2 failed runs (0.40 t, 7 L, 10 kWh), emissions only.");
    expect(claimedProductionInputs([complete], new Set(["complete"]), []).failedLine).toBeNull();
  });

  it("names several running runs and leaves unrecorded inputs out of the brackets", () => {
    const second = run("running-2", "running", { dieselOperationLiters: 20 });
    const claimed = claimedProductionInputs([running, second, complete], new Set(["complete"]), []);
    expect(claimed.runningLine).toBe("2 running runs (0.32 t, 120 L, 50 kWh) are not counted until they are complete.");
    expect(claimedProductionInputs([run("bare", "running")], new Set(), []).runningLine)
      .toBe("1 running run is not counted until it is complete.");
  });

  it("has no line without running runs and counts a failed run once", () => {
    const claimed = claimedProductionInputs([complete, failed], new Set(["complete"]), [failed]);
    expect(claimed.runningLine).toBeNull();
    expect(claimed.totals.dieselLiters).toBe(15);
  });
});
