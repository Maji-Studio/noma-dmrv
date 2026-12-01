import { describe, expect, it } from "vitest";
import { buildCo2eBalance, co2eAmount, netPreviewLine, netText, emissionsText, shareOfStored } from "./co2e-balance-model";
import { buildChartModel } from "./co2e-chart-model";
import { makeEntry, makeLine } from "./emission-line-test-fixtures";

const litres = { magnitude: "2.7", unit: "kgCO2e / liter", kgPerInputUnit: 2.7, inputUnit: "L", inputKind: "volume" as const };
const kwh = { magnitude: "0.5", unit: "kgCO2e / kilowatt_hour", kgPerInputUnit: 0.5, inputUnit: "kWh", inputKind: "energy" as const };

const diesel = makeLine({ componentId: "diesel", groupKey: "pyrolysis", groupName: "Pyrolysis", co2eFactor: litres, total: { magnitude: "100", unit: "L" } } as never);
const power = makeLine({ componentId: "power", groupKey: "pyrolysis", groupName: "Pyrolysis", co2eFactor: kwh, total: { magnitude: "200", unit: "kWh" } } as never);
const direct = makeLine({ componentId: "ch4", groupKey: "direct", groupName: "Direct emissions", co2eFactor: null, total: null, entries: [makeEntry()] } as never);
const empty = makeLine({ componentId: "flights", groupKey: "travel", groupName: "Staff travel", co2eFactor: kwh, total: null } as never);

describe("buildCo2eBalance", () => {
  it("takes the previewed emissions off CO₂e stored, by group", () => {
    const balance = buildCo2eBalance([diesel, power, empty], { tonnes: 4, gap: null });
    expect(balance.emissionsKg).toBeCloseTo(370, 9);
    expect(balance.netKg).toBeCloseTo(3630, 9);
    expect(balance.groups.map((group) => [group.key, group.kg])).toEqual([["pyrolysis", 370]]);
    expect(netText(balance)).toBe("3.63 t CO₂e");
    expect(shareOfStored(balance.emissionsKg, balance.storedKg)).toBe("9%");
  });

  it("names a recorded line with no factor and bounds the net", () => {
    const balance = buildCo2eBalance([diesel, direct], { tonnes: 4, gap: null });
    expect(balance.groups.find((group) => group.key === "direct")?.notInPreview.map((step) => step.componentId)).toEqual(["ch4"]);
    expect(netText(balance)).toBe("at most 3.73 t CO₂e");
    expect(emissionsText(balance)).toBe("at least 270 kg CO₂e");
  });

  it("has no net without a stored figure or without activity", () => {
    expect(buildCo2eBalance([diesel], { tonnes: null, gap: "Missing: lab data." })).toMatchObject({ netKg: null, storedGap: "Missing: lab data." });
    expect(buildCo2eBalance([empty], { tonnes: 4, gap: null }).netKg).toBeNull();
  });
});

describe("netPreviewLine", () => {
  it("reads the net after emissions on a full preview", () => {
    expect(netPreviewLine(buildCo2eBalance([diesel, power], { tonnes: 4, gap: null }))).toBe("3.63 t after emissions (preview)");
  });

  it("says at most when a recorded component has no preview", () => {
    expect(netPreviewLine(buildCo2eBalance([diesel, direct], { tonnes: 4, gap: null }))).toBe("at most 3.73 t after emissions (preview)");
  });

  it("gives the emissions alone, bounded below, when there is no stored figure", () => {
    expect(netPreviewLine(buildCo2eBalance([diesel, power], { tonnes: null, gap: null }))).toBe("370 kg emissions (preview)");
    expect(netPreviewLine(buildCo2eBalance([diesel, direct], { tonnes: null, gap: null }))).toBe("at least 270 kg emissions (preview)");
  });

  it("says nothing without a previewed component", () => {
    expect(netPreviewLine(buildCo2eBalance([], { tonnes: 4, gap: null }))).toBeNull();
    expect(netPreviewLine(buildCo2eBalance([empty], { tonnes: 4, gap: null }))).toBeNull();
    expect(netPreviewLine(buildCo2eBalance([direct], { tonnes: 4, gap: null }))).toBeNull();
  });
});

describe("co2eAmount", () => {
  it("drops the unit label", () => {
    expect(co2eAmount(4278)).toBe("4.278 t");
    expect(co2eAmount(302.3)).toBe("302.3 kg");
  });
});

describe("buildChartModel", () => {
  it("breaks the axis below the net when the emissions are a sliver", () => {
    const model = buildChartModel(buildCo2eBalance([diesel, power], { tonnes: 4, gap: null }), { perGroup: false, breakAxis: true });
    expect(model.columns.map((column) => column.kind)).toEqual(["start", "step", "step", "end"]);
    expect(model.broken).toBe(true);
    expect(model.axisMin).toBeGreaterThan(0);
    expect(model.axisMin).toBeLessThan(3630);
  });

  it("marks a component without a preview as a gap step and bounds the net", () => {
    const model = buildChartModel(buildCo2eBalance([diesel, direct], { tonnes: 4, gap: null }), { perGroup: false, breakAxis: false });
    expect(model.columns.map((column) => [column.key, column.kind])).toEqual([["stored", "start"], ["diesel", "step"], ["ch4", "gap"], ["net", "end"]]);
    expect(model.columns.at(-1)?.value).toBe("≤ 3.73 t");
    expect(model.columns.find((column) => column.key === "ch4")?.value).toBe("Not in preview");
  });

  it("has no steps when nothing is recorded", () => {
    const model = buildChartModel(buildCo2eBalance([empty], { tonnes: 4, gap: null }), { perGroup: true, breakAxis: true });
    expect(model.columns.map((column) => column.kind)).toEqual(["start"]);
  });

  it("rises to the emissions total without a stored figure", () => {
    const model = buildChartModel(buildCo2eBalance([diesel, power], { tonnes: null, gap: null }), { perGroup: true, breakAxis: true });
    expect(model.columns.map((column) => [column.kind, column.bottom, column.top])).toEqual([["step", 0, 370], ["total", 0, 370]]);
    expect(model.broken).toBe(false);
  });
});
