import { describe, expect, it } from "vitest";
import { formatKg, formatMovedMass, massLabel, wetDryKgLabel } from "./chain-edge-mass";

describe("movement figures", () => {
  it("never read a positive movement as zero, in kg or in dry tonnes", () => {
    expect(formatKg(0.04)).toBe("0.04 kg");
    expect(formatMovedMass({ wetKg: 0.04, dryKg: 0.03 })).toBe("Wet: 0.04 kg · Dry: 0.03 kg");
    expect(wetDryKgLabel(0.04, 0.03)).toBe("Wet: 0.04 kg · Dry: 0.03 kg");
    expect(massLabel({ value: 0.00003, unit: "tDry" })).toBe("<0.01 t dry");
    expect(massLabel({ value: 1.234, unit: "tDry" })).toBe("1.23 t dry");
  });

  it("keeps an unknown side named and a zero as zero", () => {
    expect(formatMovedMass({ wetKg: null, dryKg: 0 })).toBe("Wet: Not recorded · Dry: 0 kg");
    expect(massLabel({ value: 0, unit: "tDry" })).toBe("0.00 t dry");
  });
});
