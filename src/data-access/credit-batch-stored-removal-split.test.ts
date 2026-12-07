import { describe, expect, it } from "vitest";
import type { ApplicationCo2eStoredPreview } from "./credit-batch-accounting-types";
import { splitStoredByRemoval, type WholeBatchCo2eStoredPreview } from "./credit-batch-stored-removal-split";

function result(applicationId: string, co2eStoredTonnes: number | null): ApplicationCo2eStoredPreview {
  return {
    applicationId, applicationCode: applicationId, co2eStoredTonnes,
    rawFDurable: null, fDurable: null, durabilityCapped: false, organicCarbonPercent: null,
    effectiveSoilTemperatureC: null, missingInputs: [], warnings: [],
  };
}

function preview(results: ApplicationCo2eStoredPreview[]): WholeBatchCo2eStoredPreview {
  const complete = results.length > 0 && results.every((entry) => entry.co2eStoredTonnes != null);
  return {
    provider: "isometric",
    co2eStoredTonnes: complete ? results.reduce((sum, entry) => sum + (entry.co2eStoredTonnes ?? 0), 0) : null,
    componentKey: null, moduleVersion: null, formulaVersion: null,
    applicationResults: results, missingInputs: [], warnings: [],
  };
}

describe("splitStoredByRemoval", () => {
  it("counts only applications a Removal holds on the net side and names the rest", () => {
    const split = splitStoredByRemoval(preview([result("a1", 2), result("a2", 2)]), [
      { id: "a1", removalId: "removal-1" },
      { id: "a2", removalId: null },
    ]);
    expect(split.co2eStoredTonnes).toBe(4);
    expect(split.heldCo2eStoredTonnes).toBe(2);
    expect(split.notInRemoval).toEqual({ applicationCount: 1, co2eStoredTonnes: 2 });
  });

  it("keeps the whole figure when every application is in a Removal", () => {
    const split = splitStoredByRemoval(preview([result("a1", 2), result("a2", 1.5)]), [
      { id: "a1", removalId: "removal-1" },
      { id: "a2", removalId: "removal-2" },
    ]);
    expect(split.heldCo2eStoredTonnes).toBe(3.5);
    expect(split.notInRemoval).toEqual({ applicationCount: 0, co2eStoredTonnes: 0 });
  });

  it("stores zero on the net side while no Removal holds an application", () => {
    const split = splitStoredByRemoval(preview([result("a1", 2)]), [{ id: "a1", removalId: null }]);
    expect(split.heldCo2eStoredTonnes).toBe(0);
    expect(split.notInRemoval).toEqual({ applicationCount: 1, co2eStoredTonnes: 2 });
  });

  it("has no net-side figure while the whole batch figure is missing", () => {
    const split = splitStoredByRemoval(preview([result("a1", 2), result("a2", null)]), [
      { id: "a1", removalId: "removal-1" },
      { id: "a2", removalId: null },
    ]);
    expect(split.co2eStoredTonnes).toBeNull();
    expect(split.heldCo2eStoredTonnes).toBeNull();
    expect(split.notInRemoval).toEqual({ applicationCount: 1, co2eStoredTonnes: null });
  });

  it("counts an application once when several of its slices sit in the batch", () => {
    const split = splitStoredByRemoval(preview([result("a1", 2)]), [
      { id: "a1", removalId: null },
      { id: "a1", removalId: null },
    ]);
    expect(split.notInRemoval.applicationCount).toBe(1);
  });
});
