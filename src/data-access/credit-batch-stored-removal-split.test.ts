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

const held = (id: string) => ({ id, removalId: `removal-${id}` });
const unheld = (id: string) => ({ id, removalId: null });

describe("splitStoredByRemoval", () => {
  it("sums each side from its own applications", () => {
    const split = splitStoredByRemoval(preview([result("a1", 2.5), result("a2", 1), result("a3", 0.25)]), [held("a1"), unheld("a2"), held("a3")]);
    expect(split.co2eStoredTonnes).toBe(3.75);
    expect(split.heldCo2eStoredTonnes).toBe(2.75);
    expect(split.notInRemoval).toEqual({ applicationIds: ["a2"], co2eStoredTonnes: 1, allOutside: false });
  });

  it("keeps the held subtotal when only an application outside every Removal lacks a reading", () => {
    const split = splitStoredByRemoval(preview([result("a1", 2), result("a2", null)]), [held("a1"), unheld("a2")]);
    expect(split.co2eStoredTonnes).toBeNull();
    expect(split.heldCo2eStoredTonnes).toBe(2);
    expect(split.notInRemoval).toEqual({ applicationIds: ["a2"], co2eStoredTonnes: null, allOutside: false });
  });

  it("has no held subtotal when a held application lacks a reading", () => {
    const split = splitStoredByRemoval(preview([result("a1", null), result("a2", 1)]), [held("a1"), unheld("a2")]);
    expect(split.heldCo2eStoredTonnes).toBeNull();
    expect(split.notInRemoval).toEqual({ applicationIds: ["a2"], co2eStoredTonnes: 1, allOutside: false });
  });

  it("stores zero on the net side while no Removal holds an application", () => {
    const split = splitStoredByRemoval(preview([result("a1", 2)]), [unheld("a1")]);
    expect(split.heldCo2eStoredTonnes).toBe(0);
    expect(split.notInRemoval).toEqual({ applicationIds: ["a1"], co2eStoredTonnes: 2, allOutside: true });
  });

  it("keeps the whole figure when every application is in a Removal", () => {
    const split = splitStoredByRemoval(preview([result("a1", 2), result("a2", 1.5)]), [held("a1"), held("a2")]);
    expect(split.heldCo2eStoredTonnes).toBe(3.5);
    expect(split.notInRemoval).toEqual({ applicationIds: [], co2eStoredTonnes: 0, allOutside: false });
  });

  it("has no figure on either side behind a batch-wide preview gate", () => {
    const split = splitStoredByRemoval(preview([]), [held("a1"), unheld("a2")]);
    expect(split.heldCo2eStoredTonnes).toBeNull();
    expect(split.notInRemoval).toEqual({ applicationIds: ["a2"], co2eStoredTonnes: null, allOutside: false });
  });

  it("marks a gated batch with nothing held as all outside", () => {
    expect(splitStoredByRemoval(preview([]), [unheld("a1")]).notInRemoval).toEqual({ applicationIds: ["a1"], co2eStoredTonnes: null, allOutside: true });
    expect(splitStoredByRemoval(preview([]), []).notInRemoval.allOutside).toBe(false);
  });

  it("names an application once when several of its slices sit in the batch", () => {
    const split = splitStoredByRemoval(preview([result("a1", 2)]), [unheld("a1"), unheld("a1")]);
    expect(split.notInRemoval.applicationIds).toEqual(["a1"]);
  });
});
