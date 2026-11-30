import { describe, expect, it } from "vitest";
import type { Co2eFactor } from "@/lib/isometric/template-observations/factor-emission";
import { lineCo2eKg, sumBatchCo2ePreview } from "./emission-co2e-preview";

const factor: Co2eFactor = { magnitude: "0.5", unit: "kgCO2e / kWh", inputKind: "energy", inputUnit: "kWh", kgPerInputUnit: 0.5 };
const automaticFigure = { magnitude: "3", unit: "kWh" };
const entry = { total: { magnitude: "0.002", unit: "MWh" } };
const electricity = {
  componentId: "electricity", total: { magnitude: "5", unit: "kWh" }, co2eFactor: factor, automaticFigure, entries: [entry],
};

describe("lineCo2eKg", () => {
  it("previews the total by default or a specific figure when given", () => {
    expect(lineCo2eKg(electricity)).toBe(2.5);
    expect(lineCo2eKg(electricity, electricity.automaticFigure)).toBe(1.5);
    expect(lineCo2eKg(electricity, electricity.entries[0].total)).toBe(1);
    expect(lineCo2eKg(electricity, null)).toBeNull();
  });
});

describe("sumBatchCo2ePreview", () => {
  it("sums line totals once and tracks lines with activity but no preview", () => {
    const lines = [
      electricity,
      { componentId: "zero", co2eFactor: factor, total: { magnitude: "0", unit: "kWh" }, entries: [] },
      { componentId: "no-factor", co2eFactor: null, total: electricity.total, entries: [] },
      { componentId: "no-total", co2eFactor: factor, total: null, entries: [entry] },
      { componentId: "incompatible-total", co2eFactor: factor, total: { magnitude: "2", unit: "kg" }, entries: [] },
      { componentId: "empty", co2eFactor: null, total: null, entries: [] },
    ];
    expect(sumBatchCo2ePreview(lines)).toEqual({
      kg: 2.5, previewedLines: 2, countedLines: 5, missing: ["no-factor", "no-total", "incompatible-total"],
    });
  });

  it("returns zero totals and coverage for an empty batch", () => {
    expect(sumBatchCo2ePreview([])).toEqual({ kg: 0, previewedLines: 0, countedLines: 0, missing: [] });
  });
});
