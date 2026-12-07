import { describe, expect, it } from "vitest";
import { binLeavesKg, lineOrderHint, prefillLine, type LineDraft, type PrefillContext } from "./delivery-line-prefill";

const ORDER = { code: "OR-031", openKg: 1200 };
const blank: LineDraft = { binId: "", wetMassKg: null, autoWetMassKg: null };
const context = (overrides: Partial<PrefillContext> = {}): PrefillContext => ({
  order: ORDER,
  bins: [{ id: "bin-a", wetKg: 5000 }],
  drawnByOtherLinesKg: {},
  ...overrides,
});

describe("prefillLine", () => {
  it("picks the only bin with stock and fills the open mass of the order", () => {
    expect(prefillLine(blank, context())).toEqual({ binId: "bin-a", wetMassKg: 1200, autoWetMassKg: 1200 });
  });

  it("caps the wet mass at what the bin holds", () => {
    expect(prefillLine(blank, context({ bins: [{ id: "bin-a", wetKg: 800 }] }))).toEqual({
      binId: "bin-a", wetMassKg: 800, autoWetMassKg: 800,
    });
  });

  it("leaves the bin to the operator when several bins hold stock", () => {
    const result = prefillLine(blank, context({ bins: [{ id: "bin-a", wetKg: 500 }, { id: "bin-b", wetKg: 900 }] }));
    expect(result).toEqual({ binId: "", wetMassKg: null, autoWetMassKg: null });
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
    expect(result).toEqual({ binId: "bin-b", wetMassKg: 900, autoWetMassKg: 900 });
  });

  it("never overwrites a wet mass the operator typed", () => {
    const typed: LineDraft = { binId: "bin-a", wetMassKg: 300, autoWetMassKg: 1200 };
    expect(prefillLine(typed, context()).wetMassKg).toBe(300);
  });

  it("refills a value that is still the one it filled in itself", () => {
    const filled: LineDraft = { binId: "bin-a", wetMassKg: 1200, autoWetMassKg: 1200 };
    expect(prefillLine(filled, context({ bins: [{ id: "bin-a", wetKg: 700 }] })).wetMassKg).toBe(700);
  });

  it("fills nothing without an order", () => {
    expect(prefillLine(blank, context({ order: null }))).toEqual(blank);
  });

  it("fills no mass when the order has nothing open", () => {
    expect(prefillLine(blank, context({ order: { code: "OR-031", openKg: 0 } })).wetMassKg).toBeNull();
  });
});

describe("lineOrderHint", () => {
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
});

describe("binLeavesKg", () => {
  it("is what the bin keeps after this line", () => {
    expect(binLeavesKg(1000, 400)).toBe(600);
  });

  it("never goes below zero", () => {
    expect(binLeavesKg(300, 400)).toBe(0);
  });
});
