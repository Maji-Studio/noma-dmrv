import { describe, expect, it } from "vitest";
import { binLeftKg, plannedWetKgByBin, lineOrderHint, prefillLine, reservedDrawsByBin, type LineDraft, type PrefillContext } from "./delivery-line-prefill";

const ORDER = { code: "OR-031", openKg: 1200 };
const blank: LineDraft = { binId: "", wetMassKg: null, massTyped: false };
const context = (overrides: Partial<PrefillContext> = {}): PrefillContext => ({
  order: ORDER,
  bins: [{ id: "bin-a", wetKg: 5000 }],
  drawnByOtherLinesKg: {},
  ...overrides,
});

describe("prefillLine", () => {
  it("picks the only bin with stock and fills the open mass of the order", () => {
    expect(prefillLine(blank, context())).toEqual({ binId: "bin-a", wetMassKg: 1200, massTyped: false });
  });

  it("caps the wet mass at what the bin holds", () => {
    expect(prefillLine(blank, context({ bins: [{ id: "bin-a", wetKg: 800 }] }))).toEqual({
      binId: "bin-a", wetMassKg: 800, massTyped: false,
    });
  });

  it("leaves the bin to the operator when several bins hold stock", () => {
    const result = prefillLine(blank, context({ bins: [{ id: "bin-a", wetKg: 500 }, { id: "bin-b", wetKg: 900 }] }));
    expect(result).toEqual({ binId: "", wetMassKg: null, massTyped: false });
  });

  it("ignores bins without stock when it looks for the only one", () => {
    const result = prefillLine(blank, context({ bins: [{ id: "bin-a", wetKg: 0 }, { id: "bin-b", wetKg: 900 }] }));
    expect(result.binId).toBe("bin-b");
  });

  it("counts what other lines of this delivery already draw from the bin", () => {
    const result = prefillLine(blank, context({ drawnByOtherLinesKg: { "bin-a": 4600 } }));
    expect(result.wetMassKg).toBe(400);
  });

  it("keeps a bin the operator picked and fills the mass for it", () => {
    const result = prefillLine({ ...blank, binId: "bin-b" }, context({ bins: [{ id: "bin-a", wetKg: 500 }, { id: "bin-b", wetKg: 900 }] }));
    expect(result).toEqual({ binId: "bin-b", wetMassKg: 900, massTyped: false });
  });

  it("never overwrites a wet mass the operator typed", () => {
    const typed: LineDraft = { binId: "bin-a", wetMassKg: 300, massTyped: true };
    expect(prefillLine(typed, context()).wetMassKg).toBe(300);
  });

  it("keeps a typed wet mass even when it equals the last prefill", () => {
    const typed: LineDraft = { binId: "bin-a", wetMassKg: 1200, massTyped: true };
    expect(prefillLine(typed, context({ bins: [{ id: "bin-a", wetKg: 700 }] })).wetMassKg).toBe(1200);
  });

  it("refills a value that is still the one it filled in itself", () => {
    const filled: LineDraft = { binId: "bin-a", wetMassKg: 1200, massTyped: false };
    expect(prefillLine(filled, context({ bins: [{ id: "bin-a", wetKg: 700 }] })).wetMassKg).toBe(700);
  });

  it("fills nothing without an order", () => {
    expect(prefillLine(blank, context({ order: null }))).toEqual(blank);
  });

  it("fills no mass when the order has nothing open", () => {
    expect(prefillLine(blank, context({ order: { code: "OR-031", openKg: 0 } })).wetMassKg).toBeNull();
  });

  it("fills a partly delivered fractional order at stored kilogram precision", () => {
    // 0.3 - 0.1 is 0.19999999999999998 in floating point; the field takes whole grams.
    expect(prefillLine(blank, context({ order: { code: "OR-033", openKg: 0.3 - 0.1 } })).wetMassKg).toBe(0.2);
  });

  it("finds the only stocked bin across every matching bin, and reads an unknown stock as empty", () => {
    const bins = [...Array.from({ length: 60 }, (_, i) => ({ id: `empty-${i}`, wetKg: 0 })), { id: "unknown", wetKg: null }, { id: "bin-z", wetKg: 300 }];
    expect(prefillLine(blank, context({ bins })).binId).toBe("bin-z");
  });
});

describe("plannedWetKgByBin", () => {
  const request = { orderId: "first", storageLocationId: "bin-a", deliveredWetMassKg: 500, moisturePercent: 80 };
  const bin = { id: "bin-a", wetKg: 1750 };

  it("uses the preceding draw's re-estimated balance", () => {
    expect(plannedWetKgByBin([request], [{ request, afterWetKg: 2750 }], 1)).toEqual({ "bin-a": 2750 });
  });

  it("keeps an unknown planned balance even when the bin has an estimate", () => {
    const plannedWetKg = plannedWetKgByBin([request], [{ request, afterWetKg: null }], 1);
    expect(binLeftKg(bin, { plannedWetKg, drawnByOtherLinesKg: {} })).toBeNull();
  });

  it("falls back to the estimate when an earlier order on the bin is incomplete", () => {
    const lines = [{ ...request, orderId: "incomplete" }, request];
    const plannedWetKg = plannedWetKgByBin(lines, [{ request: null }, { request, afterWetKg: 2750 }], 2);
    expect(binLeftKg(bin, { plannedWetKg, drawnByOtherLinesKg: reservedDrawsByBin(lines, 2, [], plannedWetKg) })).toBe(750);
  });
});

describe("reservedDrawsByBin", () => {
  const saved = [{ id: "saved-1", storageLocationId: "bin-a", deliveredWetMassKg: 600 }];

  it("counts a new line's whole mass", () => {
    expect(reservedDrawsByBin([{ storageLocationId: "bin-a", deliveredWetMassKg: 400 }, { storageLocationId: "bin-a" }], 1, [])).toEqual({ "bin-a": 400 });
  });

  it("reserves later orders and deducts earlier ones only when using current stock", () => {
    const lines = [400, 200, 300].map(deliveredWetMassKg => ({ storageLocationId: "bin-a", deliveredWetMassKg }));
    expect(reservedDrawsByBin(lines, 0, [])).toEqual({ "bin-a": 500 });
    expect(reservedDrawsByBin(lines, 1, [])).toEqual({ "bin-a": 700 });
    const plannedWetKg = { "bin-a": 800 };
    const drawnByOtherLinesKg = reservedDrawsByBin(lines, 1, [], plannedWetKg);
    expect(binLeftKg({ id: "bin-a", wetKg: 1000 }, { plannedWetKg, drawnByOtherLinesKg })).toBe(500);
  });

  it("counts an unchanged saved line as nothing, since the bin's stock already excludes it", () => {
    expect(reservedDrawsByBin([{ id: "saved-1", storageLocationId: "bin-a", deliveredWetMassKg: 600 }, { storageLocationId: "" }], 1, saved)).toEqual({ "bin-a": 0 });
  });

  it("counts only the change of an edited saved line", () => {
    expect(reservedDrawsByBin([{ id: "saved-1", storageLocationId: "bin-a", deliveredWetMassKg: 700 }, { storageLocationId: "" }], 1, saved)).toEqual({ "bin-a": 100 });
  });

  it("gives a removed saved line's mass back to its bin", () => {
    expect(reservedDrawsByBin([{ storageLocationId: "" }], 0, saved)).toEqual({ "bin-a": -600 });
  });
});

describe("lineOrderHint", () => {
  it("shows a one-gram balance at stored precision instead of a 0 kg one", () => {
    expect(lineOrderHint({ code: "OR-033", openKg: 500 }, 499.999)).toBe("0.001 kg stays open on OR-033");
    expect(lineOrderHint({ code: "OR-033", openKg: 500 }, 500.001)).toBe("0.001 kg more than OR-033 has open");
  });

  it("names what is left on the order before a mass is entered", () => {
    expect(lineOrderHint(ORDER, null)).toBe("1,200 kg left on OR-031");
  });

  it("names what stays open when the line takes part of the order", () => {
    expect(lineOrderHint(ORDER, 400)).toBe("800 kg stays open on OR-031");
  });

  it("says the line completes the order", () => {
    expect(lineOrderHint({ code: "OR-032", openKg: 500 }, 500)).toBe("Completes OR-032");
  });

  it("names the excess when the line takes more than is open", () => {
    expect(lineOrderHint(ORDER, 1500)).toBe("300 kg more than OR-031 has open");
  });

  it("says nothing without an order", () => {
    expect(lineOrderHint(null, 100)).toBeUndefined();
  });

  it("compares at stored precision, so the exact prefill of a fractional order completes it", () => {
    // 0.3 - 0.1 is 0.19999999999999998 in floats; the prefill writes 0.2.
    expect(lineOrderHint({ code: "OR-033", openKg: 0.3 - 0.1 }, 0.2)).toBe("Completes OR-033");
    expect(lineOrderHint({ code: "OR-033", openKg: 0.3 - 0.1 }, 0.5)).toBe("0.3 kg more than OR-033 has open");
  });
});
