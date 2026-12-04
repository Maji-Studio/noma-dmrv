import { describe, expect, it } from "vitest";
import type { Co2eFactor } from "@/lib/isometric/template-observations/factor-emission";
import { co2ePreviewKg, hasValuesToReview, lineCo2eKg, sumBatchCo2ePreview } from "./emission-co2e-preview";

const factor: Co2eFactor = { magnitude: "0.5", unit: "kgCO2e / kWh", inputKind: "energy", inputUnit: "kWh", kgPerInputUnit: 0.5 };
const automaticFigure = { magnitude: "3", unit: "kWh" };
const entry = { kind: "value" as const, counts: true, canConfirm: true, total: { magnitude: "0.002", unit: "MWh" } };
const noSources = { automaticFigure: null, records: null, entries: [], state: "empty" as const, entryPolicy: "additive" as const };
const electricity = {
  ...noSources, componentId: "electricity", total: { magnitude: "5", unit: "kWh" }, co2eFactor: factor, automaticFigure, entries: [entry],
};

describe("hasValuesToReview", () => {
  it("requires a line under review with a non-counting value entry", () => {
    const pending = { ...entry, counts: false };
    expect(hasValuesToReview({ state: "needsReview", entries: [pending] })).toBe(true);
    expect(hasValuesToReview({ state: "filled", entries: [pending] })).toBe(false);
    expect(hasValuesToReview({ state: "needsReview", entries: [entry, { kind: "zero", counts: false }] })).toBe(false);
  });
});

describe("lineCo2eKg", () => {
  it("previews the line total and can convert each source figure on its own", () => {
    expect(lineCo2eKg(electricity)).toBe(2.5);
    expect(co2ePreviewKg(electricity, electricity.automaticFigure)).toBe(1.5);
    expect(co2ePreviewKg(electricity, electricity.entries[0].total)).toBe(1);
    expect(co2ePreviewKg(electricity, null)).toBeNull();
  });

  it("adds the records and every counting manual entry when their units differ", () => {
    const records = { magnitude: "100", unit: "L" };
    const line = {
      ...noSources, componentId: "diesel", total: null, automaticFigure: records, records: { count: 1 }, state: "needsReview" as const,
      co2eFactor: { magnitude: "2", unit: "kgCO2e / L", inputKind: "volume" as const, inputUnit: "L", kgPerInputUnit: 2 },
      entries: [
        { ...entry, total: { magnitude: "0.1", unit: "m^3" } },
        { ...entry, total: { magnitude: "50", unit: "L" } },
        { ...entry, counts: false, canConfirm: false, total: { magnitude: "10", unit: "kg" } },
      ],
    };

    expect(lineCo2eKg(line)).toBe(500);
    expect(sumBatchCo2ePreview([line])).toMatchObject({ kg: 500, previewedLines: 1, missing: [] });
    expect(lineCo2eKg({ ...line, entries: [...line.entries, { ...entry, total: { magnitude: "10", unit: "kg" } }] })).toBeNull();
    expect(lineCo2eKg({ ...line, entries: [...line.entries, { ...entry, total: null }] })).toBeNull();
  });
});

describe("sumBatchCo2ePreview", () => {
  it("covers entries awaiting confirmation without adding their values", () => {
    const awaiting = { ...entry, counts: false };
    const manualOnly = {
      ...noSources, componentId: "manual-only", state: "needsReview" as const,
      total: null, co2eFactor: factor, entries: [awaiting],
    };
    const knownAndAwaiting = {
      ...electricity, state: "needsReview" as const, total: automaticFigure, entries: [awaiting],
    };

    expect(sumBatchCo2ePreview([manualOnly, knownAndAwaiting])).toEqual({
      kg: 1.5, previewedLines: 1, countedLines: 2, missing: ["manual-only"], incomplete: ["electricity"],
    });
  });

  it("sums line totals once and tracks lines with activity but no preview", () => {
    const lines = [
      electricity,
      { ...noSources, componentId: "zero", co2eFactor: factor, total: { magnitude: "0", unit: "kWh" } },
      { ...noSources, componentId: "no-factor", co2eFactor: null, total: electricity.total },
      { ...noSources, componentId: "no-total", co2eFactor: factor, total: null, entries: [{ ...entry, total: null }] },
      { ...noSources, componentId: "incompatible-total", co2eFactor: factor, total: { magnitude: "2", unit: "kg" } },
      { ...noSources, componentId: "empty", co2eFactor: null, total: null },
    ];
    expect(sumBatchCo2ePreview(lines)).toEqual({
      kg: 2.5, previewedLines: 2, countedLines: 5, missing: ["no-factor", "no-total", "incompatible-total"], incomplete: [],
    });
  });

  it("returns zero totals and coverage for an empty batch", () => {
    expect(sumBatchCo2ePreview([])).toEqual({ kg: 0, previewedLines: 0, countedLines: 0, missing: [], incomplete: [] });
  });
});

it("previews the batch delivery load at the transport factor", () => {
  const total = { magnitude: "480", unit: "km * tonne" };
  const line = { ...noSources, componentId: "delivery", total, automaticFigure: total,
    contract: { scope: "operating", automaticSource: "delivery-transport", entryPolicy: "none", origin: "reviewed" } as const,
    co2eFactor: { magnitude: "0.2", unit: "kgCO2e / kilometer / metric_ton", inputKind: "mass_distance" as const,
      inputUnit: "km * tonne", kgPerInputUnit: 0.2 } };
  expect(lineCo2eKg(line)).toBe(96);
  expect(sumBatchCo2ePreview([line])).toEqual({ kg: 96, previewedLines: 1, countedLines: 1, missing: [], incomplete: [] });
});

it("keeps stale incoming values in preview coverage even when review belongs to the origin", () => {
  const stale = { ...entry, counts: false, carriedFromBatchId: "origin" };
  const known = { ...electricity, total: automaticFigure, state: "filled" as const, entries: [stale] };
  const unknown = { ...known, componentId: "manual", automaticFigure: null, total: null, state: "empty" as const };
  const origin = { ...known, state: "needsReview" as const,
    entries: [{ ...entry, counts: false, countedOn: { creditBatchId: "receiver", code: "CB-2" } }] };
  expect(hasValuesToReview(origin)).toBe(true);
  expect(sumBatchCo2ePreview([origin])).toMatchObject({ kg: 1.5, incomplete: [], missing: [] });
  expect(sumBatchCo2ePreview([{ ...origin, automaticFigure: null, total: null }]).countedLines).toBe(0);
  expect(sumBatchCo2ePreview([known, unknown])).toEqual({
    kg: 1.5, previewedLines: 1, countedLines: 2, missing: ["manual"], incomplete: ["electricity"],
  });
});

it.each([{ countedOn: { creditBatchId: "receiver", code: "CB-2" } }, { waitingAfterClaim: true }])(
  "treats an ownership zero as complete without a factor (%j)", disposition => {
    const total = { magnitude: "0", unit: "kWh" };
    const origin = { ...electricity, componentId: "origin", total, automaticFigure: null, co2eFactor: null,
      entries: [{ ...entry, ...disposition, total }] };
    expect(sumBatchCo2ePreview([electricity, origin])).toMatchObject({ kg: 2.5, missing: [], incomplete: [] });
    expect(sumBatchCo2ePreview([{ ...origin, entries: [...origin.entries, entry] }]).missing).toEqual(["origin"]);
    expect(sumBatchCo2ePreview([{ ...origin, records: { count: 1, hasMissingReadings: true } }]).missing).toEqual(["origin"]);
  },
);

it("keeps delivery trips counted on another batch exact without a factor", () => {
  const zero = { magnitude: "0", unit: "km * tonne" };
  const trip = { key: "trip", recordKind: "delivery" as const, recordId: "trip", label: "DL-1",
    date: "2026-06-15", figure: zero, creditBatchId: "carrier", code: "CB-1" };
  const line = { ...noSources, componentId: "truck", co2eFactor: null, automaticFigure: zero, total: zero,
    records: { source: "deliveries" as const, count: 0, tripsCountedOn: [trip] } };
  expect(sumBatchCo2ePreview([electricity, line])).toEqual({
    kg: 2.5, previewedLines: 2, countedLines: 2, missing: [], incomplete: [],
  });
  for (const local of [{ count: 1 }, { hasMissingReadings: true }, { notHeld: ["other"] }]) {
    expect(lineCo2eKg({ ...line, records: { ...line.records, ...local } })).toBeNull();
  }
  expect(lineCo2eKg({ ...line, entries: [entry] })).toBeNull();
});
