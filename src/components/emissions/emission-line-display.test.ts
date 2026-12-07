import { describe, expect, it } from "vitest";
import {
  addEntryRefusal,
  defaultEntryDate,
  displayUnit,
  draftFromEntry,
  draftMassDistanceFigure,
  entryFields,
  entryValues,
  formatCo2eFactor,
  groupLines,
  lineMatches,
  lineCounts,
  lineTotalText,
  withCo2ePreview,
  CO2E_SEPARATOR,
  splitCo2ePreview,
  co2ePreviewKg,
  countingValueEntryCount,
  draftCo2eText,
  kgToTonnes,
  multiplyDecimals,
  tonnesToKg,
  recordsChipText,
  countedOnHref,
  isRecordsGap,
  recordsHref,
  runsNotListedNote,
  EMISSIONS_RUN_LINK_MAX_IDS,
  openRecordsLabel,
  recordsText,
  recordsFigureText,
  recordsMassNote,
  AWAITING_FIRST_SEND,
  NOT_HELD,
  NOT_HELD_READ_ONLY,
  recordsStatusText,
  recordsSourceText,
  isCountedElsewhere,
} from "./emission-line-display";
import fixture from "../../../tests/fixtures/isometric/sandbox-template-2026-10-15.json";
import { normalizeTemplateDefinition, resolveLineSources, type GhgEntryTemplate } from "@/lib/isometric/template-observations";
import { deriveBatchEmissionLines, withoutRegistryCalculatedLines } from "@/lib/certification/emission-lines";
import { validateEntryDate } from "@/schemas/emission-entry-form";
import { makeEntry, makeLine } from "./emission-line-test-fixtures";
import type { EmissionLine } from "./emission-line-display";

const RUNS = { source: "productionRuns" as const, count: 22, figure: { magnitude: "120", unit: "L" } };

it("counts only manual value entries that contribute to a step", () => {
  const stopped = makeEntry({ counts: false });
  const zero = makeEntry({ kind: "zero", total: null });
  expect(countingValueEntryCount(makeLine({ entries: [makeEntry(), stopped, zero] }))).toBe(1);
  expect(countingValueEntryCount(makeLine({ entries: [stopped, zero] }))).toBe(0);
});

describe("formatCo2eFactor", () => {
  it.each([
    [1.475e-7, "0.0000001475"],
    [Number.MIN_VALUE, "5E-324"],
    [0, "0"],
    [2.71234567, "2.712346"],
  ])("keeps %s kg CO₂e per J readable", (kgPerInputUnit, amount) => {
    expect(formatCo2eFactor({ kgPerInputUnit, inputUnit: "J" })).toBe(`${amount} kg CO₂e per J`);
  });
});

function sequestrationLine(applicationCount: number) {
  const definition = normalizeTemplateDefinition(fixture as GhgEntryTemplate);
  const line = deriveBatchEmissionLines({
    definition, lineSources: resolveLineSources({ definition }), problems: [], enrichmentComplete: true,
    automaticFigures: { sequestration: null }, automaticRecordCounts: { sequestration: applicationCount }, entries: [],
  }).find((line) => line.contract?.automaticSource === "sequestration")!;
  return makeLine({ ...line, entries: [] });
}

describe("Isometric sequestration display", () => {
  it.each([1, 15])("drops handled sequestration with %s applications from counts and filters", (count) => {
    const sequestration = sequestrationLine(count);
    const other = makeLine({ componentId: "other", state: "empty" });
    const shown = withoutRegistryCalculatedLines([sequestration, other]);
    expect(shown).toEqual([other]);
    expect(lineCounts(shown)).toEqual({ all: 1, open: 1, missing: 0, review: 0, notRecorded: 1, done: 0 });
    expect(groupLines(shown).map((group) => group.key)).not.toContain(sequestration.groupKey);
  });

  it("keeps a batch without applications open and makes counts agree with filters", () => {
    const empty = sequestrationLine(0);
    expect(lineTotalText(empty)).toBe("Not recorded");
    expect(recordsChipText(empty.records!)).toBe("No applications yet");
    expect(recordsFigureText(empty.records!)).toBe("Not recorded");
    expect(isRecordsGap(empty.records)).toBe(true);
    const shown = withoutRegistryCalculatedLines([empty, sequestrationLine(15)]);
    expect(shown).toEqual([empty]);
    expect(lineCounts(shown)).toEqual({ all: 1, open: 1, missing: 0, review: 0, notRecorded: 1, done: 0 });
    expect(shown.filter((line) => lineMatches(line, "open"))).toEqual([empty]);
    expect(shown.filter((line) => lineMatches(line, "done"))).toEqual([]);
    expect(groupLines(shown).map((group) => group.key)).toContain(empty.groupKey);
  });
});

describe("records copy", () => {
  it("names the figure, the gap and the empty source", () => {
    expect(recordsChipText(RUNS)).toBe("22 runs");
    expect(recordsText(RUNS)).toBe("120 L from 22 production runs");
    expect(recordsFigureText(RUNS)).toBe("120 L");
    expect(recordsChipText({ ...RUNS, figure: null })).toBe("None on 22 runs");
    expect(recordsText({ ...RUNS, figure: null })).toBe("Not recorded on 22 production runs");
    expect(recordsFigureText({ ...RUNS, figure: null })).toBe("Not recorded");
    expect(recordsChipText({ source: "deliveries", count: 0, figure: null })).toBe("No deliveries yet");
    expect(recordsChipText({ source: "transportLegs", count: 1, figure: { magnitude: "5", unit: "km * tonne" } })).toBe("1 leg");
  });

  it("says the preview leaves sent trips out instead of \"No deliveries yet\"", () => {
    const empty = { source: "deliveries" as const, count: 0, figure: null };
    expect(recordsChipText(empty)).toBe("No deliveries yet");
    expect(recordsChipText({ ...empty, displacedTrips: true })).toBe("No deliveries counted in this preview");
    expect(recordsText({ ...empty, displacedTrips: true })).toBe("No deliveries counted in this preview");
    expect(recordsText(empty)).toBe("No deliveries yet");
    // A known zero held with no record counted yet reads the same way.
    const zero = { ...empty, figure: { magnitude: "0", unit: "km * tonne" }, producedDryMass: { magnitude: "10", unit: "kg" } };
    expect(recordsText(zero)).toBe("0 t·km, no deliveries yet");
    expect(recordsText({ ...zero, displacedTrips: true })).toBe("0 t·km, no deliveries counted in this preview");
    expect(recordsSourceText({ ...zero, displacedTrips: true })).toBe("No deliveries counted in this preview");
  });

  it("names the batches that count the legs instead of a bare zero", () => {
    const zero = { magnitude: "0", unit: "km * tonne" };
    const counted = { source: "transportLegs" as const, count: 0, figure: zero, countedOn: [{ creditBatchId: "a", code: "CB-26-001" }, { creditBatchId: "b", code: "CB-26-002" }] };
    expect(recordsChipText(counted)).toBe("Counted on CB-26-001, CB-26-002");
    expect(recordsText(counted)).toBe("Counted on CB-26-001, CB-26-002");
    expect(isRecordsGap(counted)).toBe(false);
    expect(recordsFigureText(counted)).toBe("0 t·km");
    expect(countedOnHref("a", "fac")).toBe("/credit-batches/a?facility=fac&tab=emissions");
    expect(recordsChipText({ ...counted, countedOn: undefined })).toBe("No transport legs yet");
  });

  it("links runs, deliveries and applications filtered to the credit batch", () => {
    const ids = { facilityId: "fac", creditBatchId: "cb" };
    expect(recordsHref(RUNS, ids)).toBe("/production-runs?facility=fac&creditBatch=cb");
    expect(recordsHref({ source: "transportLegs", count: 2, figure: null }, ids)).toBe("/feedstock-intake?facility=fac");
  });

  it("links the runs a line counted by id, so a failed contributor is listed", () => {
    const ids = { facilityId: "fac", creditBatchId: "cb" };
    const runIds = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"];
    expect(recordsHref({ ...RUNS, count: 3, runIds }, ids)).toBe(`/production-runs?facility=fac&ids=${runIds.join("%2C")}`);
  });
});

describe("units and totals", () => {
  it("reads canonical units the way operators write them", () => {
    expect(displayUnit("km * tonne")).toBe("t·km");
    expect(displayUnit("mg / kg")).toBe("mg/kg");
    expect(displayUnit("tonne")).toBe("t");
    expect(displayUnit("kWh")).toBe("kWh");
  });

  it("shows Not recorded, a confirmed zero and Not set up", () => {
    expect(lineTotalText(makeLine())).toBe("Not recorded");
    expect(lineTotalText(makeLine({ state: "confirmedZero", unit: "km" }))).toBe("0 km");
    expect(lineTotalText(makeLine({ state: "needsSetup" }))).toBe("Not set up");
    expect(lineTotalText(makeLine({ state: "filled", total: { magnitude: "19880", unit: "kWh" } }))).toBe("19,880 kWh");
  });

  it("leaves the Total out, never Not recorded, when a line holds figures that do not add up", () => {
    const mixedUnits = makeLine({ state: "needsReview", entries: [makeEntry({ values: [{ id: "v1", organizationId: "org", entryId: "entry-1", inputKey: "energy", magnitude: "3.2", unit: "MWh", massDistanceDetail: null }], total: null })] });
    expect(lineTotalText(mixedUnits)).toBeNull();
    expect(lineTotalText(makeLine({ state: "needsReview", entries: [makeEntry({ counts: false })] }))).toBeNull();
    const records = { source: "productionRuns" as const, count: 3, figure: { magnitude: "72", unit: "kWh" } };
    expect(lineTotalText(makeLine({ state: "needsReview", records } as never))).toBeNull();
    expect(lineTotalText(makeLine({ records: { ...records, figure: null } } as never))).toBe("Not recorded");
  });

  it("multiplies decimals exactly", () => {
    expect(multiplyDecimals("0.012", "4600")).toBe("55.2");
    expect(multiplyDecimals("1.5", "2.25")).toBe("3.375");
  });
});

describe("mass in kg on mass × distance lines", () => {
  const line = makeLine({
    unit: "kg * km",
    inputShape: [{ key: "leg", type: "monitored", quantityKind: "mass_distance", unit: "km * tonne" }],
  } as never);

  it("converts kg and tonnes exactly", () => {
    expect(kgToTonnes("12")).toBe("0.012");
    expect(kgToTonnes("1500.25")).toBe("1.50025");
    expect(kgToTonnes("0.1")).toBe("0.0001");
    expect(tonnesToKg("0.012")).toBe("12");
    expect(tonnesToKg("1.50025")).toBe("1500.25");
  });

  it("labels the mass field kg, shows the live t·km and sends tonnes", () => {
    expect(entryFields(line)[0]).toMatchObject({ part: "mass", unit: "kg" });
    const draft = { "leg:mass": "12", "leg:distance": "4600" };
    expect(draftMassDistanceFigure(line, draft)).toBe("55.2 t·km");
    const [value] = entryValues(line, draft);
    expect(value.magnitude).toBe("55.2");
    expect(value.massDistanceDetail?.mass).toEqual({ magnitude: "0.012", unit: "tonne" });
  });

  it("shows a stored mass back in kg when editing", () => {
    const entry = makeEntry({
      values: [{ inputKey: "leg", magnitude: "55.2", unit: "tonne * km", massDistanceDetail: { mass: { magnitude: "0.012", unit: "tonne" }, distance: { magnitude: "4600", unit: "km" } } }],
    } as never);
    expect(draftFromEntry(entry, line)).toEqual({ "leg:mass": "12", "leg:distance": "4600" });
  });

  it("leaves mass and distance empty when the line's units changed", () => {
    const entry = makeEntry({
      values: [{ inputKey: "leg", magnitude: "55.2", unit: "tonne * km", massDistanceDetail: { mass: { magnitude: "0.012", unit: "tonne" }, distance: { magnitude: "4600", unit: "km" } } }],
    } as never);
    const miles = { ...line, inputShape: [{ ...line.inputShape[0], unit: "mi * tonne" }] };
    expect(draftFromEntry(entry, miles)).toEqual({});
  });
});

describe("enter again", () => {
  it("keeps values whose unit still matches and clears the ones the template changed", () => {
    const entry = makeEntry({ counts: false });
    expect(draftFromEntry(entry, makeLine())).toEqual({ energy: "42.5" });
    const wattHours = makeLine({ inputShape: [{ key: "energy", type: "monitored", quantityKind: "energy", unit: "Wh" }] } as never);
    expect(draftFromEntry(entry, wattHours)).toEqual({});
  });
});

describe("add manual entry", () => {
  it("takes one entry per credit batch on single lines", () => {
    const single = makeLine({ entryPolicy: "single" });
    expect(addEntryRefusal(single)).toBeNull();
    const paired = makeLine({ entryPolicy: "single", inputShape: [
      { key: "mass", type: "monitored", quantityKind: "mass", unit: "kg" },
      { key: "distance", type: "monitored", quantityKind: "distance", unit: "km" },
    ], entries: [makeEntry({ counts: false, carriedFromBatchId: "origin" })] });
    expect(addEntryRefusal(paired)).toBeNull();
    expect(addEntryRefusal({ ...single, entries: [makeEntry()] })).toBe("One manual entry per credit batch");
    expect(addEntryRefusal(makeLine({ entryPolicy: "none" }))).toBe("This component takes no manual entries");
  });

  it("splits a mass-distance input into mass and distance and sends the exact product", () => {
    const line = makeLine({ unit: "km * tonne", inputShape: [{ key: "md", type: "monitored", quantityKind: "mass_distance", unit: "km * tonne" }] });
    expect(entryFields(line).map((field) => `${field.label} ${field.unit}`)).toEqual(["Mass kg", "Distance km"]);
    expect(entryValues(line, { "md:mass": "12", "md:distance": "4600" })).toEqual([
      {
        inputKey: "md",
        quantityKind: "mass_distance",
        magnitude: "55.2",
        unit: "km * tonne",
        massDistanceDetail: { mass: { magnitude: "0.012", unit: "tonne" }, distance: { magnitude: "4600", unit: "km" } },
      },
    ]);
  });

  it("labels the paired gas inputs", () => {
    const gas = makeLine({
      entryPolicy: "single",
      inputShape: [
        { key: "c", type: "monitored", quantityKind: "mass_fraction", unit: "mg / kg" },
        { key: "m", type: "monitored", quantityKind: "mass", unit: "kg" },
      ],
    });
    expect(entryFields(gas).map((field) => field.label)).toEqual(["Concentration in emitted gas", "Total mass flow of gas"]);
  });
});

describe("dates", () => {
  const batch = { startDate: "2026-09-01", endDate: "2026-09-30" };
  it("defaults to today clamped into the batch period", () => {
    expect(defaultEntryDate("2026-10-16", batch)).toBe("2026-09-30");
    expect(defaultEntryDate("2026-09-12", batch)).toBe("2026-09-12");
    expect(defaultEntryDate("2026-08-01", batch)).toBe("2026-09-01");
  });
  it("refuses dates before the batch and in the future", () => {
    expect(validateEntryDate("2026-08-31", "2026-10-16", batch.startDate)).toMatch(/before the credit batch start/);
    expect(validateEntryDate("2026-10-17", "2026-10-16", batch.startDate)).toMatch(/future/);
    expect(validateEntryDate("2026-09-10", "2026-10-16", batch.startDate)).toBeNull();
  });
});

describe("filters and groups", () => {
  it("matches the state chips", () => {
    expect(lineMatches(makeLine({ state: "missingEvidence" }), "open")).toBe(true);
    expect(lineMatches(makeLine({ state: "confirmedZero" }), "done")).toBe(true);
    expect(lineMatches(makeLine({ state: "empty" }), "notRecorded")).toBe(true);
    expect(lineMatches(makeLine({ state: "filled" }), "open")).toBe(false);
  });
  it("groups template components in order under the server's group names", () => {
    const groups = groupLines([
      makeLine({ componentId: "a", groupKey: "co2-stored", groupName: "CO₂ stored" }),
      makeLine({ componentId: "b", groupKey: "co2-stored", groupName: "CO₂ stored" }),
      makeLine({ componentId: "c", groupKey: "sampling-required-for-mrv", groupName: "Sampling required for MRV" }),
    ]);
    expect(groups.map((group) => `${group.label} ${group.lines.length}`)).toEqual(["CO₂ stored 2", "Sampling required for MRV 1"]);
  });
  it("puts a line removed from the template at the end of its group, not in a second group", () => {
    const groups = groupLines([
      makeLine({ componentId: "a", groupKey: "pyrolysis", groupName: "Pyrolysis" }),
      makeLine({ componentId: "b", groupKey: "transport", groupName: "Transport" }),
      makeLine({ componentId: "removed", groupKey: "pyrolysis", groupName: "Pyrolysis" }),
    ]);
    expect(groups.map((group) => [group.key, group.lines.map((line) => line.componentId)])).toEqual([
      ["pyrolysis", ["a", "removed"]],
      ["transport", ["b"]],
    ]);
  });
});

describe("time-based lines", () => {
  const timeLine = (ratePerHour: number | null, overrides: Partial<EmissionLine> = {}) =>
    makeLine({
      state: "filled",
      blueprintKey: "time_based_emissions",
      co2eFactor: ratePerHour === null ? null : { magnitude: String(ratePerHour), unit: "kgCO2e / hour", kgPerInputUnit: ratePerHour, inputUnit: "h", inputKind: "time" },
      unit: "h",
      total: { magnitude: "12.5", unit: "h" },
      inputShape: [{ key: "time", type: "monitored", quantityKind: "time", unit: "h" }],
      ...overrides,
    } as never);

  it("labels the field Operating hours, and other lines keep Value", () => {
    expect(entryFields(timeLine(0.41264)).map((field) => field.label)).toEqual(["Operating hours"]);
    expect(entryFields(timeLine(null)).map((field) => field.label)).toEqual(["Operating hours"]);
    const other = makeLine({ inputShape: [{ key: "x", type: "monitored", quantityKind: "dimensionless", unit: "1" }] } as never);
    expect(entryFields(other).map((field) => field.label)).toEqual(["Value"]);
    const plainTime = makeLine({ inputShape: [{ key: "t", type: "monitored", quantityKind: "time", unit: "h" }] } as never);
    expect(entryFields(plainTime).map((field) => field.label)).toEqual(["Value"]);
  });

  it("shows the hours with their CO₂e", () => {
    expect(lineTotalText(timeLine(0.41264))).toBe("12.5 h · 5.2 kg CO₂e");
    const at = (hours: string, rate = 0.41264) => lineTotalText(timeLine(rate, { total: { magnitude: hours, unit: "h" } } as never));
    expect(at("1")).toBe("1 h · 0.4 kg CO₂e");
    expect(at("0.1")).toBe("0.1 h · <0.1 kg CO₂e");
    expect(at("0")).toBe("0 h · 0 kg CO₂e");
    expect(at("5000")).toBe("5,000 h · 2.063 t CO₂e");
  });

  it("shows the hours alone when the rate is unknown", () => {
    expect(lineTotalText(timeLine(null))).toBe("12.5 h");
  });
});

describe("CO2E_SEPARATOR", () => {
  it("is what withCo2ePreview joins with and splitCo2ePreview splits on", () => {
    const line = makeLine({ co2eFactor: { magnitude: "2.7", unit: "kgCO2e / liter", kgPerInputUnit: 2.7, inputUnit: "L", inputKind: "volume" } } as never);
    const text = withCo2ePreview(line, { magnitude: "9", unit: "L" });
    expect(text).toContain(CO2E_SEPARATOR);
    expect(splitCo2ePreview(text)).toEqual({ figure: "9 L", co2e: "24.3 kg CO₂e" });
    expect(splitCo2ePreview("9 L")).toEqual({ figure: "9 L", co2e: null });
  });
});

describe("CO₂e preview on every line with a fixed factor", () => {
  const litres = { magnitude: "2.7", unit: "kgCO2e / liter", kgPerInputUnit: 2.7, inputUnit: "L", inputKind: "volume" as const };
  const tonneKm = { magnitude: "0.27206", unit: "kgCO2e / kilometer / metric_ton", kgPerInputUnit: 0.27206, inputUnit: "km * tonne", inputKind: "mass_distance" as const };

  it("adds the preview to a litres total and to a records or entry figure", () => {
    const line = makeLine({ state: "filled", co2eFactor: litres, unit: "L", total: { magnitude: "46", unit: "L" } } as never);
    expect(lineTotalText(line)).toBe("46 L · 124.2 kg CO₂e");
    expect(withCo2ePreview(line, { magnitude: "9", unit: "L" })).toBe("9 L · 24.3 kg CO₂e");
    expect(co2ePreviewKg(line, { magnitude: "1000", unit: "L" })).toBeCloseTo(2700, 9);
  });

  it("previews tonne-km and reaches tonnes from 1 t", () => {
    const line = makeLine({ state: "filled", co2eFactor: tonneKm, unit: "km * tonne", total: { magnitude: "5000", unit: "km * tonne" } } as never);
    expect(lineTotalText(line)).toBe("5,000 t·km · 1.36 t CO₂e");
  });

  it("shows the activity alone on a line with no factor", () => {
    const line = makeLine({ state: "filled", co2eFactor: null, total: { magnitude: "42.5", unit: "kWh" } } as never);
    expect(lineTotalText(line)).toBe("42.5 kWh");
    expect(co2ePreviewKg(line, line.total)).toBeNull();
  });
});

describe("draftCo2eText", () => {
  const litres = { magnitude: "2.7", unit: "kgCO2e / liter", kgPerInputUnit: 2.7, inputUnit: "L", inputKind: "volume" as const };
  it("previews the typed litres and waits for a number", () => {
    const line = makeLine({ co2eFactor: litres, unit: "L", inputShape: [{ key: "volume_of_fuel", type: "monitored", quantityKind: "volume", unit: "L" }] } as never);
    expect(draftCo2eText(line, { volume_of_fuel: "9" })).toBe("24.3 kg CO₂e");
    expect(draftCo2eText(line, { volume_of_fuel: "" })).toBeNull();
    expect(draftCo2eText(makeLine(), { energy: "9" })).toBeNull();
  });
  it("previews a mass typed in kg times a distance", () => {
    const factor = { magnitude: "0.936", unit: "kgCO2e / kilometer / metric_ton", kgPerInputUnit: 0.936, inputUnit: "km * tonne", inputKind: "mass_distance" as const };
    const line = makeLine({ co2eFactor: factor, unit: "km * tonne", inputShape: [{ key: "mass_distance", type: "monitored", quantityKind: "mass_distance", unit: "km * tonne" }] } as never);
    expect(draftCo2eText(line, { "mass_distance:mass": "2", "mass_distance:distance": "6900" })).toBe("12.9 kg CO₂e");
  });
});

describe("recordsMassNote", () => {
  const margin = makeLine({ contract: { scope: "operating", automaticSource: "safety-margin", entryPolicy: "none", origin: "reviewed" } });
  const delivery = makeLine({ contract: { scope: "operating", automaticSource: "delivery-transport", entryPolicy: "additive", origin: "reviewed" } });
  const kg = (magnitude: string) => ({ magnitude, unit: "kg" });

  it("names the produced mass beside the applied row figure when they differ", () => {
    const note = recordsMassNote(margin, { figure: kg("3000"), producedDryMass: kg("5000") });
    expect(note?.inline).toBe("of 5,000 kg produced");
    expect(note?.hint).toContain("per tonne a Removal claims");
  });

  it("adds no inline line when everything produced is applied", () => {
    expect(recordsMassNote(margin, { figure: kg("5000"), producedDryMass: kg("5000") })?.inline).toBeNull();
  });

  it("explains on delivery transport which credit batch carries the whole trip", () => {
    const note = recordsMassNote(delivery, { figure: { magnitude: "100", unit: "km * tonne" } });
    expect(note?.inline).toBeNull();
    expect(note?.hint).toContain("whole transport counts once, with the Removal that sends it");
    expect(note?.hint).toContain("the one that starts first carries it");
    // No waiting group on the line: the rule alone.
    expect(note?.hint).not.toContain("Not in a Removal yet");
    expect(note?.hint).not.toContain("no delivery transport line");
    expect(note?.hint).not.toMatch(/map/);
    expect(note?.hint).not.toContain("share");
  });

  it("adds one sentence per waiting group present on the line", () => {
    const records = { figure: { magnitude: "0", unit: "km * tonne" }, notHeld: ["a"], noEligibleRemoval: ["b"] };
    const hint = recordsMassNote(delivery, records)?.hint ?? "";
    expect(hint).toContain("Not in a Removal yet: it counts once a Removal holds it.");
    expect(hint).toContain("its Removal template has no delivery transport line");
    expect(hint).not.toContain("first one sent");
    expect(hint.startsWith("A delivery's whole transport counts once")).toBe(true);
  });

  it("reads a delivery several drafts use as counted with the first one sent", () => {
    const records = { source: "deliveries" as const, count: 0, figure: { magnitude: "0", unit: "km * tonne" }, notHeld: ["d"] };
    expect(recordsText(records)).toBe("1 delivery, not in a Removal yet");
    expect(recordsText(records, true)).toBe("1 delivery, not in any Removal");
    expect(recordsChipText(records)).toBe(NOT_HELD);
    expect(recordsChipText(records, true)).toBe(NOT_HELD_READ_ONLY);
    expect(recordsStatusText(records)).toBe("Not in a Removal yet");
    expect(recordsSourceText(records)).toBe("1 delivery");
    expect(recordsText({ ...records, notHeld: undefined, awaitingFirstSend: ["contested"] })).toBe(`1 delivery, ${AWAITING_FIRST_SEND.replace("Counted", "counted")}`);
    expect(recordsChipText({ ...records, notHeld: undefined, awaitingFirstSend: ["contested"] }, true)).toBe(AWAITING_FIRST_SEND);
    expect(AWAITING_FIRST_SEND).toBe("Counted with the first Removal sent");
  });

  it("keeps the produced caption on the batch's own row, zero held and partly held included, and drops it on Counted on rows", () => {
    const heldOn = { source: "applications" as const, count: 0, figure: kg("0"), producedDryMass: kg("5000") };
    expect(recordsMassNote(margin, { ...heldOn, notHeld: ["a"] })).toMatchObject({ inline: "of 5,000 kg produced", hint: expect.stringContaining("applied biochar not in a Removal") });
    expect(recordsMassNote(margin, { ...heldOn, count: 2, figure: kg("1000"), notHeld: ["a"] })?.inline).toBe("of 5,000 kg produced");
    expect(recordsMassNote(margin, { ...heldOn, countedOn: [{ creditBatchId: "b", code: "CB-2" }] })?.inline).toBeNull();
    const dryMass = makeLine({ contract: { scope: "operating", automaticSource: "biochar-dry-mass", entryPolicy: "none", origin: "reviewed" } });
    expect(recordsMassNote(dryMass, heldOn)?.hint).toContain("drafts included");
    expect(recordsMassNote(dryMass, heldOn)?.hint).not.toContain("margin");
  });

  it("reads records no Removal can send after not-held and before awaiting, with a read-only form", () => {
    const base = { source: "deliveries" as const, count: 0, figure: { magnitude: "0", unit: "km * tonne" } };
    const both = { ...base, noEligibleRemoval: ["d1", "d2"], awaitingFirstSend: ["d3"] };
    expect(recordsStatusText(both)).toBe("In a Removal that cannot send delivery transport");
    expect(recordsStatusText(both, true)).toBe("In a Removal that does not send delivery transport");
    expect(recordsText(both)).toBe("2 deliveries, in a Removal that cannot send delivery transport");
    expect(recordsStatusText({ ...both, notHeld: ["d4"] })).toBe(NOT_HELD);
    expect(recordsFigureText({ ...base, noEligibleRemoval: ["d1"] })).toBe("0 t·km");
    expect(isRecordsGap({ ...base, noEligibleRemoval: ["d1"] })).toBe(true);
  });

  it("keeps a waiting record ahead of Counted on in the chip, label, gap and source text", () => {
    const records = { source: "deliveries" as const, count: 0, figure: { magnitude: "0", unit: "km * tonne" }, notHeld: ["d1"], countedOn: [{ creditBatchId: "b1", code: "CB-26-001" }] };
    expect(recordsChipText(records)).toBe(NOT_HELD);
    expect(recordsText(records)).toBe("1 delivery, not in a Removal yet");
    expect(isRecordsGap(records)).toBe(true);
    // Nothing waiting: Counted on still reads as handled.
    expect(recordsChipText({ ...records, notHeld: undefined })).toBe("Counted on CB-26-001");
    expect(isRecordsGap({ ...records, notHeld: undefined })).toBe(false);
  });

  it("never labels not-held records with the awaiting wording", () => {
    const records = { source: "deliveries" as const, count: 0, figure: { magnitude: "0", unit: "km * tonne" }, notHeld: ["d2"], awaitingFirstSend: ["d1"] };
    expect(recordsChipText(records)).toBe(NOT_HELD);
    expect(recordsStatusText(records)).toBe(NOT_HELD);
    expect(recordsText(records)).toBe("1 delivery, not in a Removal yet");
  });

  it("states a known zero held against positive production as 0 kg, not Not recorded", () => {
    const records = { source: "applications" as const, count: 2, figure: kg("0"), producedDryMass: kg("5000") };
    expect(recordsFigureText(records)).toBe("0 kg");
    expect(recordsFigureText({ ...records, count: 0 })).toBe("0 kg");
    expect(isRecordsGap(records)).toBe(false);
    expect(recordsMassNote(margin, records)?.inline).toBe("of 5,000 kg produced");
    expect(recordsFigureText({ ...records, producedDryMass: null })).not.toBe("0 kg");
  });

  it("takes the waiting look on a known zero held whenever a group waits, with or without unheld ids", () => {
    const records = { source: "applications" as const, count: 2, figure: kg("0"), producedDryMass: kg("5000") };
    expect(isRecordsGap(records)).toBe(false);
    const waiting = { ...records, count: 0, notHeld: ["a"] };
    expect(isRecordsGap(waiting)).toBe(true);
    expect(recordsFigureText(waiting)).toBe("0 kg");
    expect(recordsChipText(waiting)).toBe(NOT_HELD);
    expect(isRecordsGap({ ...records, count: 0, notHeld: ["a"], noEligibleRemoval: ["b"] })).toBe(true);
    expect(isRecordsGap({ ...records, count: 0, notHeld: [] })).toBe(false);
  });

  it("before the first application says No applications yet, since nothing waits on a Removal", () => {
    const records = { source: "applications" as const, count: 0, figure: kg("0"), producedDryMass: kg("5000") };
    expect(recordsChipText(records)).toBe("No applications yet");
    expect(recordsSourceText(records)).toBe("No applications yet");
    expect(recordsText(records)).toBe("0 kg, no applications yet");
    expect(recordsFigureText(records)).toBe("0 kg");
  });

  it("keeps the waiting tail on a delivery missing its mass", () => {
    const records = { source: "deliveries" as const, count: 1, figure: null, hasMissingReadings: true, noEligibleRemoval: ["d2"] };
    expect(recordsChipText(records)).toBe("None on 1 delivery, 1 in a Removal that cannot send delivery transport");
    expect(recordsText(records)).toBe("Not recorded on 1 delivery, 1 in a Removal that cannot send delivery transport");
  });

  it("keeps its own count when the batch carries some trips and another batch the rest", () => {
    const records = { source: "deliveries" as const, count: 1, figure: { magnitude: "480", unit: "km * tonne" }, countedOn: [{ creditBatchId: "b", code: "CB-2" }] };
    expect(isCountedElsewhere(records)).toBe(false);
    expect(recordsChipText(records)).not.toContain("Counted on");
    expect(isCountedElsewhere({ ...records, count: 0 })).toBe(true);
  });

  it("a missing local leg is not counted elsewhere: the chip reads Not recorded, in the gap tone", () => {
    const records = { source: "transportLegs" as const, count: 0, figure: null, hasMissingReadings: true, countedOn: [{ creditBatchId: "b", code: "CB-2" }] };
    expect(isCountedElsewhere(records)).toBe(false);
    expect(isRecordsGap(records)).toBe(true);
    expect(recordsChipText(records)).toBe("Not recorded");
  });

  it("a batch that counts some records and has one waiting says so in the chip, text and gap tone", () => {
    const records = { source: "applications" as const, count: 2, figure: kg("2000"), notHeld: ["a3"] };
    expect(recordsChipText(records)).toBe("2 applications, 1 not in a Removal yet");
    expect(recordsChipText(records, true)).toBe("2 applications, 1 not in any Removal");
    expect(recordsText(records)).toBe("2,000 kg from 2 applications, 1 not in a Removal yet");
    expect(isRecordsGap(records)).toBe(true);
  });

  it("says nothing on other lines", () => {
    expect(recordsMassNote(makeLine(), { figure: kg("1") })).toBeNull();
  });

  it("keeps the full ids link past 100 runs, up to the URL budget", () => {
    const ids = { facilityId: "fac", creditBatchId: "cb" };
    const uuids = (count: number) => Array.from({ length: count }, (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`);
    const hundredAndOne = { ...RUNS, count: 101, runIds: uuids(101), failedRunCount: 1 };
    expect(recordsHref(hundredAndOne, ids)).toBe(`/production-runs?facility=fac&ids=${uuids(101).join("%2C")}`);
    expect(runsNotListedNote(hundredAndOne)).toBeNull();
    expect(recordsHref({ ...hundredAndOne, runIds: uuids(EMISSIONS_RUN_LINK_MAX_IDS) }, ids)).toContain("ids=");
  });

  it("opens the batch members past the URL budget, and says when failed runs are not listed", () => {
    const ids = { facilityId: "fac", creditBatchId: "cb" };
    const many = Array.from({ length: EMISSIONS_RUN_LINK_MAX_IDS + 1 }, (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`);
    const members = { ...RUNS, count: many.length, runIds: many, failedRunCount: 0 };
    const withFailed = { ...members, failedRunCount: 1 };
    expect(recordsHref(members, ids)).toBe("/production-runs?facility=fac&creditBatch=cb");
    expect(recordsHref(withFailed, ids)).toBe("/production-runs?facility=fac&creditBatch=cb");
    expect(runsNotListedNote(members)).toBeNull();
    expect(runsNotListedNote(withFailed)).toBe("1 failed run is counted but not listed.");
    expect(runsNotListedNote({ ...withFailed, failedRunCount: 2 })).toBe("2 failed runs are counted but not listed.");
    expect(openRecordsLabel(withFailed)).toBe("Open credit batch members");
    expect(openRecordsLabel(members)).toBe("Open production runs");
  });
});
