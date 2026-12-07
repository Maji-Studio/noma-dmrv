import { describe, expect, it } from "vitest";
import { balanceSentence, buildCo2eBalance, isBlankRequiredLine, isEmptyBalance, co2eAmount, co2eContributionText, co2eStoredOf, netPreviewLine, netText, notInPreviewReason, notInRemovalLine, emissionsText, shareOfStored, stepNote, storedLabel } from "./co2e-balance-model";
import { buildChartModel, co2eCaptionDetail, tickLabel } from "./co2e-chart-model";
import { makeEntry, makeLine } from "./emission-line-test-fixtures";

const litres = { magnitude: "2.7", unit: "kgCO2e / liter", kgPerInputUnit: 2.7, inputUnit: "L", inputKind: "volume" as const };
const kwh = { magnitude: "0.5", unit: "kgCO2e / kilowatt_hour", kgPerInputUnit: 0.5, inputUnit: "kWh", inputKind: "energy" as const };

const diesel = makeLine({ componentId: "diesel", state: "filled", groupKey: "pyrolysis", groupName: "Pyrolysis", co2eFactor: litres, total: { magnitude: "100", unit: "L" } } as never);
const power = makeLine({ componentId: "power", state: "filled", groupKey: "pyrolysis", groupName: "Pyrolysis", co2eFactor: kwh, total: { magnitude: "200", unit: "kWh" } } as never);
const direct = makeLine({ componentId: "ch4", state: "filled", groupKey: "direct", groupName: "Direct emissions", co2eFactor: null, total: null, entries: [makeEntry()] } as never);
const empty = makeLine({ componentId: "flights", groupKey: "travel", groupName: "Staff travel", co2eFactor: kwh, total: null } as never);
// Records without any reading leave the line in state "empty", as production does.
const missingReading = makeLine({
  ...power, state: "empty", total: null, records: { source: "productionRuns", count: 1, figure: null },
});
const incompatibleReading = makeLine({
  ...diesel, total: { magnitude: "5", unit: "kg" }, automaticFigure: { magnitude: "5", unit: "kg" },
  records: { source: "productionRuns", count: 1, figure: { magnitude: "5", unit: "kg" } },
});

const allHeld = { heldCo2eStoredTonnes: 0, notInRemoval: { applicationIds: [], co2eStoredTonnes: 0, allOutside: false } };

describe("co2eStoredOf", () => {
  it("carries the batch's stored figure and its missing-input explanation", () => {
    expect(co2eStoredOf({ co2eStoredPreview: { missingInputs: [], ...allHeld } }))
      .toEqual({ tonnes: 0, gap: null, notInRemoval: null });
    expect(co2eStoredOf({ co2eStoredPreview: { missingInputs: ["applicationIds"], heldCo2eStoredTonnes: null, notInRemoval: { applicationIds: [], co2eStoredTonnes: null, allOutside: false } } }))
      .toEqual({ tonnes: null, gap: "No applications recorded for this batch yet.", notInRemoval: null });
    expect(co2eStoredOf({ co2eStoredPreview: null })).toEqual({ tonnes: null, gap: null, notInRemoval: null });
  });

  it("takes only the applications a Removal holds for the net and names the rest (#1779)", () => {
    const preview = { missingInputs: [], heldCo2eStoredTonnes: 2, notInRemoval: { applicationIds: ["a2"], co2eStoredTonnes: 0.5, allOutside: false } };
    expect(co2eStoredOf({ co2eStoredPreview: preview }))
      .toEqual({ tonnes: 2, gap: null, notInRemoval: { applicationIds: ["a2"], tonnes: 0.5, readOnly: false, allOutside: false } });
    expect(co2eStoredOf({ co2eStoredPreview: preview }, { readOnly: true }).notInRemoval?.readOnly).toBe(true);
  });
});

describe("stored side with no application in a Removal (#1779)", () => {
  const result = (applicationId: string, missingInputs: string[] = []) => ({ applicationId, missingInputs });
  const preview = (held: number | null, outsideIds: string[], results: ReturnType<typeof result>[], missingInputs: string[] = []) => ({
    missingInputs, heldCo2eStoredTonnes: held, notInRemoval: { applicationIds: outsideIds, co2eStoredTonnes: 0.5, allOutside: results.length > 0 && results.every((entry) => outsideIds.includes(entry.applicationId)) }, applicationResults: results,
  });

  it("has no stored figure, so the balance shows the emissions alone and the line", () => {
    const stored = co2eStoredOf({ co2eStoredPreview: preview(0, ["a1"], [result("a1")]) });
    expect(stored).toMatchObject({ tonnes: null, gap: null, notInRemoval: { applicationIds: ["a1"], allOutside: true } });
    const balance = buildCo2eBalance([diesel], stored);
    expect(balance.storedKg).toBeNull();
    expect(balance.netKg).toBeNull();
    expect(netPreviewLine(balance)).toBe("270 kg emissions (preview)");
    expect(balanceSentence(balance)).toBe("1 component with a preview. 1 application is not in a Removal yet.");
    expect(buildChartModel(balance, { perGroup: false, breakAxis: false }).columns.some((column) => column.kind === "start")).toBe(false);
  });

  it("keeps a held figure of 0 when a Removal holds an application", () => {
    const stored = co2eStoredOf({ co2eStoredPreview: preview(0, ["a2"], [result("a1"), result("a2")]) });
    expect(stored.tonnes).toBe(0);
    expect(stored.notInRemoval?.allOutside).toBe(false);
  });

  it("has no stored figure behind a batch-wide gate when nothing is held", () => {
    const stored = co2eStoredOf({ co2eStoredPreview: { ...preview(null, ["a1"], [], ["facilityCertifierProject"]), notInRemoval: { applicationIds: ["a1"], co2eStoredTonnes: null, allOutside: true } } });
    expect(stored).toMatchObject({ tonnes: null, gap: null, notInRemoval: { allOutside: true } });
    expect(balanceSentence(buildCo2eBalance([diesel], stored))).toBe("1 component with a preview. 1 application is not in a Removal yet.");
  });

  it("has no stored figure for a batch with no applications", () => {
    const stored = co2eStoredOf({ co2eStoredPreview: { ...preview(null, [], []), missingInputs: ["applicationIds"] } });
    expect(stored).toEqual({ tonnes: null, gap: "No applications recorded for this batch yet.", notInRemoval: null });
    expect(netPreviewLine(buildCo2eBalance([diesel], stored))).toBe("270 kg emissions (preview)");
  });

  it("names only the held applications' missing inputs in the net's gap, and batch-wide gates as they are", () => {
    const mixed = preview(null, ["a2"], [result("a1", ["organicCarbonPercent"]), result("a2", ["soilTemperatureC"])], ["organicCarbonPercent", "soilTemperatureC"]);
    expect(co2eStoredOf({ co2eStoredPreview: mixed }).gap).toBe("Missing: Organic carbon content.");
    const gated = preview(null, ["a2"], [], ["facilityCertifierProject"]);
    expect(co2eStoredOf({ co2eStoredPreview: gated }).gap).toBe("No certifier project is linked to this facility.");
  });
});

describe("applications not in a Removal (#1779)", () => {
  const stored = (count: number, tonnes: number | null, { held = 2, readOnly = false }: { held?: number | null; readOnly?: boolean } = {}) => ({
    tonnes: held, gap: null, notInRemoval: { applicationIds: Array.from({ length: count }, (_, index) => `a${index + 2}`), tonnes, readOnly, allOutside: false },
  });

  it("nets only the held stored figure and names the rest in one line", () => {
    const balance = buildCo2eBalance([diesel, power], stored(1, 0.1822));
    expect(balance.storedKg).toBe(2000);
    expect(balance.netKg).toBeCloseTo(1630, 9);
    expect(notInRemovalLine(balance)).toBe("1 application (182.2 kg CO₂e stored) is not in a Removal yet.");
    expect(balanceSentence(balance)).toBe("2 t CO₂e stored in Removals, less 370 kg CO₂e from 2 components. 1 application (182.2 kg CO₂e stored) is not in a Removal yet.");
    expect(netPreviewLine(balance)).toBe("1.63 t in Removals after emissions (preview)");
    expect(storedLabel(balance)).toBe("CO₂e stored in Removals");
    expect(buildChartModel(balance, { perGroup: true, breakAxis: false }).columns[0]).toMatchObject({ key: "stored", label: "CO₂e stored in Removals", kg: 2000 });
  });

  it("names the basis in the chart captions while applications are left out", () => {
    const balance = buildCo2eBalance([diesel, power], stored(1, 0.5));
    const columns = buildChartModel(balance, { perGroup: false, breakAxis: false }).columns;
    expect(co2eCaptionDetail(columns[0], balance)).toBe("Carbon stored in the biochar this credit batch's Removals hold, before emissions.");
    expect(co2eCaptionDetail(columns.at(-1)!, balance)).toBe("CO₂e stored in Removals less the previewed emissions.");
    expect(co2eCaptionDetail(columns.find((column) => column.key === "diesel")!, balance)).toContain("14% of CO₂e stored in Removals.");
    const whole = buildCo2eBalance([diesel], { tonnes: 4, gap: null });
    const wholeColumns = buildChartModel(whole, { perGroup: false, breakAxis: false }).columns;
    expect(co2eCaptionDetail(wholeColumns[0], whole)).toBe("Carbon stored in the biochar this credit batch applied, before emissions.");
    expect(co2eCaptionDetail(wholeColumns.at(-1)!, whole)).toBe("CO₂e stored less the previewed emissions.");
  });

  it("agrees with the count, leaves an unknown amount out and drops yet on a read-only batch", () => {
    expect(notInRemovalLine(buildCo2eBalance([diesel], stored(2, 3.25)))).toBe("2 applications (3.25 t CO₂e stored) are not in a Removal yet.");
    expect(notInRemovalLine(buildCo2eBalance([diesel], stored(2, null)))).toBe("2 applications are not in a Removal yet.");
    expect(notInRemovalLine(buildCo2eBalance([diesel], stored(1, 2, { readOnly: true })))).toBe("1 application (2 t CO₂e stored) is not in any Removal.");
  });

  it("names the left-out applications even without a numeric net", () => {
    const noStored = buildCo2eBalance([diesel], stored(1, null, { held: null }));
    expect(noStored.netKg).toBeNull();
    expect(balanceSentence(noStored)).toBe("1 component with a preview. 1 application is not in a Removal yet.");
    const noPreview = buildCo2eBalance([direct], stored(1, 2));
    expect(balanceSentence(noPreview)).toMatch(/1 application \(2 t CO₂e stored\) is not in a Removal yet\.$/);
  });

  it("says nothing when every application is in a Removal", () => {
    const held = buildCo2eBalance([diesel], { tonnes: 4, gap: null, notInRemoval: null });
    expect(notInRemovalLine(held)).toBeNull();
    expect(storedLabel(held)).toBe("CO₂e stored");
    expect(netPreviewLine(held)).toBe("3.73 t after emissions (preview)");
    expect(balanceSentence(held)).toBe("4 t CO₂e stored, less 270 kg CO₂e from 1 component.");
  });
});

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
    expect(netText(balance)).toBe("3.73 t CO₂e");
    expect(emissionsText(balance)).toBe("270 kg CO₂e");
  });

  it("describes the previewed emissions as a floor when net is an upper bound", () => {
    const balance = buildCo2eBalance([diesel, direct], { tonnes: 4, gap: null });
    expect(balanceSentence(balance)).toBe("4 t CO₂e stored, less 270 kg CO₂e from 1 component. One component has no preview, so the net can only be lower.");
  });

  it("names a blank required component in the reason line and keeps the figures plain", () => {
    const blank = makeLine({ ...empty, blocker: { code: "lineHasNoSource", message: "No source" } } as never);
    const noReading = makeLine({ ...power, componentId: "noreading", groupKey: "travel", automaticFigure: { magnitude: "0", unit: "kWh" }, total: { magnitude: "0", unit: "kWh" }, records: { source: "productionRuns", count: 1, figure: { magnitude: "0", unit: "kWh" }, hasMissingReadings: true } });
    const balance = buildCo2eBalance([diesel, noReading, blank], { tonnes: 4, gap: null });
    expect(balance).toMatchObject({ blankCount: 1, netIsUpperBound: true });
    expect(netText(balance)).toBe("3.73 t CO₂e");
    expect(emissionsText(balance)).toBe("270 kg CO₂e");
    expect(balanceSentence(balance)).toBe("4 t CO₂e stored, less 270 kg CO₂e from 2 components. One component has records without a reading and 1 component has nothing recorded yet, so the net can only be lower.");
    expect(buildChartModel(balance, { perGroup: false, breakAxis: false }).columns.at(-1)?.value).toBe("3.73 t");
  });

  it("opens the reason with a blank component when nothing else is missing, and counts several", () => {
    const blank = makeLine({ ...empty, blocker: { code: "lineHasNoSource", message: "No source" } } as never);
    const one = buildCo2eBalance([diesel, blank], { tonnes: 4, gap: null });
    expect(balanceSentence(one)).toBe("4 t CO₂e stored, less 270 kg CO₂e from 1 component. One component has nothing recorded yet, so the net can only be lower.");
    const two = buildCo2eBalance([diesel, blank, makeLine({ ...blank, componentId: "second" })], { tonnes: null, gap: null });
    expect(balanceSentence(two)).toBe("1 component with a preview. 2 components have nothing recorded yet, so emissions could be higher.");
  });

  it("does not count a confirmed zero or a removed component as blank", () => {
    const zero = makeLine({ ...empty, state: "confirmedZero", blocker: { code: "lineHasNoSource", message: "x" }, entries: [makeEntry({ kind: "zero", total: null, values: [] })] } as never);
    const removed = makeLine({ ...empty, componentId: "gone", removedFromTemplate: true, blocker: { code: "lineHasNoSource", message: "x" } } as never);
    const balance = buildCo2eBalance([diesel, zero, removed], { tonnes: 4, gap: null });
    expect(balance).toMatchObject({ blankCount: 0, netIsUpperBound: false });
    expect(balanceSentence(balance)).toBe("4 t CO₂e stored, less 270 kg CO₂e from 2 components.");
  });

  it("previews delivery transport from the delivered load, so the net stays exact", () => {
    // The tab reads 50 tonne-km for the full 1,000 kg load travelling 50 km one way.
    const delivered = { magnitude: "50", unit: "km * tonne" };
    const delivery = makeLine({
      componentId: "delivery-transport", groupKey: "transport", groupName: "Transport", state: "filled",
      contract: { scope: "operating", entryPolicy: "additive", automaticSource: "delivery-transport", origin: "reviewed" },
      records: { source: "deliveries", count: 1, figure: delivered },
      automaticFigure: delivered, total: delivered,
      co2eFactor: { magnitude: "0.5", unit: "kgCO2e / (km * tonne)", inputUnit: "km * tonne", inputKind: "mass_distance", kgPerInputUnit: 0.5 },
    });
    const balance = buildCo2eBalance([power, delivery], { tonnes: 1, gap: null });

    expect(balance).toMatchObject({ emissionsKg: 125, notInPreviewCount: 0, netKg: 875, netIsUpperBound: false });
    expect(netText(balance)).toBe("875 kg CO₂e");
    expect(balance.groups.find((group) => group.key === "transport")?.lines[0]).toMatchObject({
      componentId: "delivery-transport", kg: 25,
    });
  });

  it("previews the safety margin from the applied dry biochar mass", () => {
    const applied = { magnitude: "3000", unit: "kg" };
    const margin = makeLine({
      componentId: "safety-margin", groupKey: "storage", groupName: "Storage",
      contract: { scope: "operating", automaticSource: "safety-margin", entryPolicy: "none", origin: "reviewed" },
      records: { source: "applications", count: 1, figure: applied, producedDryMass: { magnitude: "5000", unit: "kg" } },
      automaticFigure: applied, total: applied,
      co2eFactor: { magnitude: "0.01", unit: "kgCO2e / kg", inputUnit: "kg", inputKind: "mass", kgPerInputUnit: 0.01 },
    });
    const balance = buildCo2eBalance([margin], { tonnes: 4, gap: null });
    expect(balance).toMatchObject({ emissionsKg: 30, notInPreviewCount: 0, netKg: 3970, netIsUpperBound: false });
  });

  it("bounds the net when deliveries exist but have no activity figure", () => {
    const delivery = makeLine({
      componentId: "delivery-transport", groupKey: "transport", groupName: "Transport",
      records: { source: "deliveries", count: 1, figure: null },
    });
    const noDeliveries = makeLine({
      ...delivery, componentId: "no-deliveries", records: { source: "deliveries", count: 0, figure: null },
    });
    const recorded = makeLine({ ...power, total: { magnitude: "20", unit: "kWh" } });
    const balance = buildCo2eBalance([recorded, delivery, noDeliveries], { tonnes: 1, gap: null });
    expect(netPreviewLine(balance)).toBe("990 kg after emissions (preview)");
    expect(balance.notInPreviewCount).toBe(1);
    expect(balance.groups.find((group) => group.key === "transport")?.notInPreview.map((step) => step.componentId)).toEqual(["delivery-transport"]);
  });

  it("keeps a counting manual delivery amount as a floor when a delivery has no load mass", () => {
    const total = { magnitude: "8", unit: "km * tonne" };
    const delivery = makeLine({
      componentId: "delivery-transport", groupKey: "transport", groupName: "Transport",
      records: { source: "deliveries", count: 1, figure: null },
      co2eFactor: { magnitude: "0.5", unit: "kgCO2e / (km * tonne)", inputUnit: "km * tonne", inputKind: "mass_distance", kgPerInputUnit: 0.5 },
      entries: [makeEntry({ total })], total,
    });
    const balance = buildCo2eBalance([delivery], { tonnes: 1, gap: null });
    expect(balance).toMatchObject({ emissionsKg: 4, incompleteCount: 1, notInPreviewCount: 0, netIsUpperBound: true });
    expect(netPreviewLine(balance)).toBe("996 kg after emissions (preview)");
    expect(buildChartModel(balance, { perGroup: false, breakAxis: false }).columns[1]).toMatchObject({ key: "delivery-transport", kind: "step", kg: 4 });
  });

  it("keeps an incomplete component's recorded zero visible as a floor", () => {
    const figure = { magnitude: "0", unit: "kWh" };
    const balance = buildCo2eBalance([makeLine({
      ...power, total: figure, automaticFigure: figure,
      records: { source: "productionRuns", count: 2, figure, hasMissingReadings: true },
    })], { tonnes: 4, gap: null });
    expect(balance).toMatchObject({ hasPreview: true, emissionsKg: 0, incompleteCount: 1, netIsUpperBound: true });
    expect(buildChartModel(balance, { perGroup: false, breakAxis: false }).columns[1]).toMatchObject({ key: "power", kind: "step", kg: 0 });
    expect(balanceSentence(balance)).toBe("4 t CO₂e stored, less 0 kg CO₂e from 1 component. One component has records without a reading, so the net can only be lower.");
  });

  it("marks the partial line and its group when some records have no reading", () => {
    const figure = { magnitude: "200", unit: "kWh" };
    const partialPower = makeLine({
      ...power, automaticFigure: figure,
      records: { source: "productionRuns", count: 2, figure, hasMissingReadings: true },
    });
    const balance = buildCo2eBalance([diesel, partialPower, direct], { tonnes: 4, gap: null });
    const [partialGroup, gapGroup] = balance.groups;
    const [complete, partial] = partialGroup.lines;

    expect(partialGroup).toMatchObject({ incomplete: true, kg: 370 });
    expect(partial).toMatchObject({ incomplete: true, kg: 100 });
    expect(complete.incomplete).toBe(false);
    expect(gapGroup.incomplete).toBe(false);
    expect(stepNote(partial)).toBe("Some records have no reading, so this is a partial amount.");
    expect(stepNote(partialGroup)).toBe(stepNote(partial));
    expect(stepNote(complete)).toBeNull();
  });

  it("says both reasons when components have no preview and others have unread records", () => {
    const figure = { magnitude: "20", unit: "kWh" };
    const unread = makeLine({ ...power, total: figure, automaticFigure: figure, records: { source: "productionRuns", count: 2, figure, hasMissingReadings: true } });
    const balance = buildCo2eBalance([unread, direct], { tonnes: 4, gap: null });
    expect(balanceSentence(balance)).toMatch(/One component has no preview and 1 component has records without a reading, so the net can only be lower\.$/);
  });

  it("names a manual entry awaiting confirmation, not a missing reading, when every reading is present", () => {
    const awaiting = makeLine({ ...power, state: "needsReview", entries: [makeEntry({ counts: false })] });
    const balance = buildCo2eBalance([awaiting], { tonnes: 4, gap: null });
    expect(balance).toMatchObject({ incompleteCount: 1, missingReadingCount: 0, awaitingConfirmationCount: 1 });
    const sentence = balanceSentence(balance);
    expect(sentence).toMatch(/One component has a manual entry awaiting confirmation, so the net can only be lower\.$/);
    expect(sentence).not.toContain("without a reading");
    expect(stepNote(balance.groups[0].lines[0])).toBe("A manual entry awaits confirmation, so this is a partial amount.");
  });

  it("names each reason only when it applies and both when a line has both", () => {
    const figure = { magnitude: "20", unit: "kWh" };
    const both = makeLine({
      ...power, total: figure, automaticFigure: figure, state: "needsReview", entries: [makeEntry({ counts: false })],
      records: { source: "productionRuns", count: 2, figure, hasMissingReadings: true },
    });
    const balance = buildCo2eBalance([both], { tonnes: 4, gap: null });
    expect(balanceSentence(balance)).toMatch(/One component has records without a reading and 1 component has a manual entry awaiting confirmation, so the net can only be lower\.$/);
    expect(stepNote(balance.groups[0])).toBe("Some records have no reading and a manual entry awaits confirmation, so this is a partial amount.");
  });

  it("names the re-entry needed for an incompatible manual entry alongside a valid automatic reading", () => {
    const figure = { magnitude: "200", unit: "kWh" };
    const invalid = makeLine({
      ...power, state: "needsReview", automaticFigure: figure,
      records: { source: "productionRuns", count: 1, figure },
      entries: [makeEntry({ counts: false, canConfirm: false, total: { magnitude: "5", unit: "L" } })],
    });
    const stored = { tonnes: 4, gap: null };
    const balance = buildCo2eBalance([invalid], stored);
    const [group] = balance.groups;
    expect(balance).toMatchObject({ emissionsKg: 100, incompleteCount: 1, needsReentryCount: 1, awaitingConfirmationCount: 0, missingReadingCount: 0 });
    expect(group).toMatchObject({ incomplete: true, needsReentry: true, awaitingConfirmation: false });
    expect(group.lines[0]).toMatchObject({ incomplete: true, needsReentry: true, awaitingConfirmation: false });
    expect(stepNote(group.lines[0])).toBe("A manual entry must be entered again, so this is a partial amount.");
    expect(balanceSentence(balance)).toMatch(/One component has a manual entry that must be entered again, so the net can only be lower\.$/);

    const two = buildCo2eBalance([invalid, makeLine({ ...invalid, componentId: "second" })], stored);
    expect(balanceSentence(two)).toMatch(/2 components have manual entries that must be entered again, so the net can only be lower\.$/);
  });

  it("keeps the preview partial when a manual entry can no longer count", () => {
    const stopped = makeLine({
      ...power, state: "needsReview", entryPolicy: "none",
      entries: [makeEntry({ counts: false, canConfirm: false })],
    });
    const stored = { tonnes: 4, gap: null };
    const balance = buildCo2eBalance([stopped], stored);
    expect(balance).toMatchObject({ emissionsKg: 100, netIsUpperBound: true, incompleteCount: 1, stoppedEntryCount: 1, needsReentryCount: 0 });
    expect(stepNote(balance.groups[0].lines[0])).toBe("A manual entry no longer counts, so this is a partial amount.");
    expect(balanceSentence(balance)).toMatch(/One component has a manual entry that no longer counts, so the net can only be lower\.$/);

    const two = buildCo2eBalance([stopped, makeLine({ ...stopped, componentId: "second" })], stored);
    expect(balanceSentence(two)).toMatch(/2 components have manual entries that no longer count, so the net can only be lower\.$/);
  });

  it("names unresolved automatic sources separately from other gaps in a partial preview", () => {
    const unresolved = makeLine({ ...empty, state: "needsReview", hasUnresolvedAutomaticSource: true });
    const stored = { tonnes: 4, gap: null };
    const mixed = buildCo2eBalance([diesel, direct, unresolved], stored);
    expect(balanceSentence(mixed)).toMatch(/One component has no preview and 1 component's automatic source needs review, so the net can only be lower\.$/);

    const two = buildCo2eBalance([diesel, unresolved, makeLine({ ...unresolved, componentId: "second" })], stored);
    expect(balanceSentence(two)).toMatch(/2 components have automatic sources that need review, so the net can only be lower\.$/);
  });

  it("keeps registry-calculated sequestration out of the balance even when a comment makes it visible", () => {
    const sequestration = makeLine({
      componentId: "sequestration", state: "filled",
      records: { source: "applications", count: 1, figure: null, calculatedBy: "isometric" },
      comment: { id: "comment", body: "Reviewed", version: 1, updatedAt: new Date("2026-10-01"), updatedBy: null },
    });
    const stored = { tonnes: 4, gap: null };
    const balance = buildCo2eBalance([diesel, sequestration], stored);
    expect(balance).toEqual(buildCo2eBalance([diesel], stored));
    expect(buildChartModel(balance, { perGroup: false, breakAxis: false }).columns.map((column) => column.key)).toEqual(["stored", "diesel", "net"]);
  });

  it("keeps retired entries out of coverage and the chart", () => {
    const retired = makeLine({
      componentId: "retired", state: "needsReview", removedFromTemplate: true,
      entries: [makeEntry({ counts: false })],
    });
    const balance = buildCo2eBalance([diesel, retired], { tonnes: 4, gap: null });
    expect(balance).toMatchObject({ countedLines: 1, previewedLines: 1, notInPreviewCount: 0, netIsUpperBound: false });
    expect(buildChartModel(balance, { perGroup: false, breakAxis: false }).columns.map((column) => column.key)).toEqual(["stored", "diesel", "net"]);
  });

  it("counts a confirmed zero as previewed without drawing a step", () => {
    const zero = makeLine({
      componentId: "zero", state: "confirmedZero", co2eFactor: null,
      entries: [makeEntry({ kind: "zero", total: null, values: [] })],
    });
    const balance = buildCo2eBalance([zero], { tonnes: 4, gap: null });
    expect(balance).toMatchObject({ countedLines: 1, previewedLines: 1, hasPreview: true, emissionsKg: 0, notInPreviewCount: 0, netIsUpperBound: false });
    expect(netPreviewLine(balance)).toBe("4 t after emissions (preview)");
    for (const perGroup of [false, true]) {
      expect(buildChartModel(balance, { perGroup, breakAxis: false }).columns.map((column) => column.key)).toEqual(["stored", "net"]);
    }
  });

  it.each([4, null])("omits figures when activity is recorded but never converts (stored tonnes %s)", (tonnes) => {
    const balance = buildCo2eBalance([direct], { tonnes, gap: null });
    expect(balance).toMatchObject({ countedLines: 1, previewedLines: 0, hasPreview: false, netKg: null });
    expect(netText(balance)).toBeNull();
    expect(emissionsText(balance)).toBeNull();
    expect(netPreviewLine(balance)).toBeNull();
    expect(balanceSentence(balance)).toBe("One component cannot be converted.");
    expect(buildChartModel(balance, { perGroup: false, breakAxis: false }).columns.map((column) => column.kind))
      .toEqual(tonnes === null ? ["gap"] : ["start", "gap"]);
  });

  it("describes why a balance has no preview by the gaps on its components", () => {
    const stored = { tonnes: 4, gap: null };
    expect(balanceSentence(buildCo2eBalance([missingReading], stored)))
      .toBe("One component has records without a reading.");
    expect(balanceSentence(buildCo2eBalance([missingReading, incompatibleReading, direct], stored)))
      .toBe("One component has records without a reading and 2 components cannot be converted.");
    const awaiting = makeLine({ ...empty, state: "needsReview", entries: [makeEntry({ counts: false })] });
    const manualOnly = buildCo2eBalance([awaiting], stored);
    expect(balanceSentence(manualOnly)).toBe("One component has a manual entry awaiting confirmation.");
    expect(manualOnly.groups[0].notInPreview[0]).toMatchObject({ awaitingConfirmation: true, kg: null });
    expect(notInPreviewReason(awaiting)).toBe("A manual entry awaits confirmation.");
    // With another previewed line the headline names the reason once, in place of "no preview".
    expect(balanceSentence(buildCo2eBalance([power, awaiting], { tonnes: 4, gap: null })))
      .toMatch(/\.\ One component has a manual entry awaiting confirmation, so the net can only be lower\.$/);
  });

  it("has no net without a stored figure or without activity", () => {
    expect(buildCo2eBalance([diesel], { tonnes: null, gap: "Missing: lab data." })).toMatchObject({ netKg: null, storedGap: "Missing: lab data." });
    expect(buildCo2eBalance([empty], { tonnes: 4, gap: null }).netKg).toBeNull();
  });
});

describe("netPreviewLine", () => {
  it("rounds the plain figures at the displayed precision across the preview surfaces", () => {
    const recorded = makeLine({ ...power, total: { magnitude: "20.12", unit: "kWh" } });
    const balance = buildCo2eBalance([recorded, direct], { tonnes: 0.1, gap: null });
    expect(netPreviewLine(balance)).toBe("89.9 kg after emissions (preview)");
    expect(netText(balance)).toBe("89.9 kg CO₂e");
    expect(balanceSentence(balance)).toContain("less 10.1 kg CO₂e");
    expect(buildChartModel(balance, { perGroup: true, breakAxis: false }).columns.at(-1)?.value).toBe("89.9 kg");
    expect(netPreviewLine(buildCo2eBalance([recorded], { tonnes: 0.1, gap: null }))).toBe("89.9 kg after emissions (preview)");
  });

  it.each([
    [999.96, "1 t"],
    [1000.4, "1 t"],
  ])("keeps the net and the emissions plain for %s kg, whatever is left out", (kg, figure) => {
    expect(netText({ netKg: kg })).toBe(`${figure} CO₂e`);
    const balance = { ...buildCo2eBalance([], { tonnes: null, gap: null }), emissionsKg: kg, hasPreview: true, netIsUpperBound: true };
    expect(netPreviewLine(balance)).toBe(`${emissionsText(balance)!.replace(" CO₂e", "")} emissions (preview)`);
    expect(buildChartModel(balance, { perGroup: false, breakAxis: false }).columns.at(-1)?.value).toBe(co2eAmount(kg));
  });

  it("reads the net after emissions on a full preview", () => {
    expect(netPreviewLine(buildCo2eBalance([diesel, power], { tonnes: 4, gap: null }))).toBe("3.63 t after emissions (preview)");
  });

  it("shows a plain net when a recorded component has no preview", () => {
    expect(netPreviewLine(buildCo2eBalance([diesel, direct], { tonnes: 4, gap: null }))).toBe("3.73 t after emissions (preview)");
  });

  it("gives the emissions alone, bounded below, when there is no stored figure", () => {
    expect(netPreviewLine(buildCo2eBalance([diesel, power], { tonnes: null, gap: null }))).toBe("370 kg emissions (preview)");
    expect(netPreviewLine(buildCo2eBalance([diesel, direct], { tonnes: null, gap: null }))).toBe("270 kg emissions (preview)");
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

describe("co2eContributionText", () => {
  it("uses a minus sign whenever CO₂e stored is available", () => {
    expect(co2eContributionText(78.4, { storedKg: 1000 })).toBe("−78.4 kg CO₂e");
    expect(co2eContributionText(78.4, { storedKg: 0 })).toBe("−78.4 kg CO₂e");
  });

  it("shows a positive amount when the chart rises to the emissions total", () => {
    expect(co2eContributionText(78.4, { storedKg: null })).toBe("78.4 kg CO₂e");
  });
});

describe("buildChartModel", () => {
  it.each([[4, "Pyrolysis. 9% of CO₂e stored."], [null, "Pyrolysis."]] as const)(
    "omits an empty activity sentence from the step caption with %s stored tonnes",
    (tonnes, expected) => {
      const figure = { magnitude: "100", unit: "L" };
      const mixed = makeLine({
        ...diesel, total: null, automaticFigure: figure,
        records: { source: "productionRuns", count: 1, figure },
        entries: [makeEntry({ total: { magnitude: "0.035", unit: "m^3" } })],
      });
      const balance = buildCo2eBalance([mixed], { tonnes, gap: null });
      const model = buildChartModel(balance, { perGroup: false, breakAxis: false });

      expect(co2eCaptionDetail(model.columns.find((column) => column.key === "diesel")!, balance)).toBe(expected);
    },
  );

  it("labels each tick distinctly when 1 kg of emissions is drawn against 4 t stored", () => {
    const oneKg = makeLine({ ...power, total: { magnitude: "2", unit: "kWh" } });
    const model = buildChartModel(buildCo2eBalance([oneKg], { tonnes: 4, gap: null }), { perGroup: false, breakAxis: true });
    const step = model.tickStep;
    const ticks = Array.from({ length: Math.round((model.axisMax - model.axisMin) / step) + 1 }, (_, index) => model.axisMin + index * step);
    const labels = ticks.map((tick) => tickLabel(tick, 1000, step));
    expect(new Set(labels).size).toBe(ticks.length);
  });

  it("breaks the axis below the net when the emissions are a sliver", () => {
    const model = buildChartModel(buildCo2eBalance([diesel, power], { tonnes: 4, gap: null }), { perGroup: false, breakAxis: true });
    expect(model.columns.map((column) => column.kind)).toEqual(["start", "step", "step", "end"]);
    expect(model.broken).toBe(true);
    expect(model.axisMin).toBeGreaterThan(0);
    expect(model.axisMin).toBeLessThan(3630);
  });

  it("marks a component without a preview as a gap step and keeps the net plain", () => {
    const model = buildChartModel(buildCo2eBalance([diesel, direct], { tonnes: 4, gap: null }), { perGroup: false, breakAxis: false });
    expect(model.columns.map((column) => [column.key, column.kind])).toEqual([["stored", "start"], ["diesel", "step"], ["ch4", "gap"], ["net", "end"]]);
    expect(model.columns.at(-1)?.value).toBe("3.73 t");
    expect(model.columns.find((column) => column.key === "ch4")?.value).toBe("Not in preview");
  });

  it("shows a plain figure on a step with records without a reading", () => {
    const figure = { magnitude: "200", unit: "kWh" };
    const partialPower = makeLine({ ...power, automaticFigure: figure, records: { source: "productionRuns", count: 2, figure, hasMissingReadings: true } });
    const balance = buildCo2eBalance([diesel, partialPower], { tonnes: 4, gap: null });
    const columns = buildChartModel(balance, { perGroup: false, breakAxis: false }).columns;
    expect(columns.find((column) => column.key === "diesel")?.value).toBe("−270 kg");
    expect(columns.find((column) => column.key === "power")?.value).toBe("−100 kg");
  });

  it("rounds a partial step's label to the nearest displayed digit", () => {
    // 0.399 kWh at 0.5 kg per kWh is 0.1995 kg: the nearest tenth is 0.2.
    const figure = { magnitude: "0.399", unit: "kWh" };
    const floor = makeLine({ ...power, total: figure, automaticFigure: figure, records: { source: "productionRuns", count: 2, figure, hasMissingReadings: true } });
    const model = buildChartModel(buildCo2eBalance([floor], { tonnes: 4, gap: null }), { perGroup: false, breakAxis: false });
    expect(model.columns.find((column) => column.key === "power")?.value).toBe("−0.2 kg");
  });

  it("uses the same words, not a trailing plus, for a group with a component left out", () => {
    const leftOut = makeLine({ ...direct, componentId: "leftout", groupKey: "pyrolysis", groupName: "Pyrolysis" } as never);
    const together = buildChartModel(buildCo2eBalance([diesel, leftOut], { tonnes: 4, gap: null }), { perGroup: true, breakAxis: false });
    expect(together.columns.find((column) => column.key === "group:pyrolysis")?.value).toBe("−270 kg");
    expect(together.columns.find((column) => column.key === "group:pyrolysis")?.value).not.toContain("+");
  });

  it("uses the same wording for a group without a preview", () => {
    const balance = buildCo2eBalance([diesel, direct], { tonnes: 4, gap: null });
    const model = buildChartModel(balance, { perGroup: true, breakAxis: false });
    expect(model.columns.find((column) => column.key === "group:direct")?.value).toBe("Not in preview");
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

  it("ends the floor sentence on higher emissions when there is no stored figure", () => {
    const balance = buildCo2eBalance([diesel, direct], { tonnes: null, gap: null });
    expect(balanceSentence(balance)).toBe("1 component with a preview. One component has no preview, so emissions could be higher.");
  });

  it("gives each line without a preview only the reason the line knows", () => {
    expect(notInPreviewReason(missingReading)).toBe("Its records have no reading yet.");
    expect(notInPreviewReason(incompatibleReading)).toBe("The activity could not be converted using the template's factor.");
    expect(notInPreviewReason(direct)).toBeNull();
  });

  it("shows a partial amount as a plain figure", () => {
    expect(co2eContributionText(50, { storedKg: 1000 })).toBe("−50 kg CO₂e");
    expect(co2eContributionText(50, { storedKg: 1000 }, { short: true })).toBe("−50 kg");
  });
});

const missingVehicleReason = "A delivery has no vehicle. Select one on the delivery.";
const unmappedTypeReason = "A delivery's vehicle type has no component. Map it in the Removal template setup.";
it.each([
  { missingVehicle: 1, unmappedType: 0, reason: missingVehicleReason },
  { missingVehicle: 0, unmappedType: 1, reason: unmappedTypeReason },
  { missingVehicle: 1, unmappedType: 1, reason: `${missingVehicleReason} ${unmappedTypeReason}` },
])("explains $reason once in missing and partial preview captions", ({ missingVehicle, unmappedType, reason }) => {
  const unownedDeliveryCounts = { missingVehicle, unmappedType };
  for (const figure of [null, power.total!]) {
    const line = makeLine({ ...power, total: figure, automaticFigure: figure,
      records: { source: "deliveries", count: figure ? 1 : 0, figure, unownedDeliveryCounts } });
    const balance = buildCo2eBalance([line], { tonnes: null, gap: null });
    const group = balance.groups[0];
    const step = figure ? group.lines[0] : group.notInPreview[0];
    expect([stepNote(step), notInPreviewReason(line)].filter(Boolean).join(" ")).toBe(reason);
    expect(balanceSentence(balance)).not.toContain(missingVehicleReason);
    expect(balanceSentence(balance)).not.toContain(unmappedTypeReason);
  }
});

describe("unowned delivery trips in the reason line", () => {
  const stored = { tonnes: 4, gap: null };
  const unowned = (componentId: string, missingVehicle: number, unmappedType: number) => makeLine({
    ...power, componentId, total: power.total, automaticFigure: power.total,
    records: { source: "deliveries", count: 1, figure: power.total, unownedDeliveryCounts: { missingVehicle, unmappedType } },
  });

  it("names trips with no vehicle and trips with an unmapped vehicle type", () => {
    const one = buildCo2eBalance([unowned("a", 1, 0)], stored);
    expect(balanceSentence(one)).toMatch(/One delivery trip has no vehicle, so the net can only be lower\.$/);
    const both = buildCo2eBalance([unowned("a", 3, 2)], stored);
    expect(balanceSentence(both)).toMatch(/3 delivery trips have no vehicle and 2 delivery trips have a vehicle type with no component, so the net can only be lower\.$/);
    expect(netText(both)).not.toMatch(/at most/);
    const unmapped = buildCo2eBalance([unowned("a", 0, 1)], stored);
    expect(balanceSentence(unmapped)).toMatch(/One delivery trip has a vehicle type with no component, so/);
  });

  it("counts a trip once when several delivery components carry the same counts", () => {
    const balance = buildCo2eBalance([unowned("a", 2, 1), unowned("b", 2, 1)], stored);
    expect(balance.unownedTrips).toEqual({ missingVehicle: 2, unmappedType: 1 });
    expect(balanceSentence(balance)).toContain("2 delivery trips have no vehicle and 1 delivery trip");
  });

  it("names them in the no-preview sentence too", () => {
    const line = makeLine({ ...power, total: null, automaticFigure: null,
      records: { source: "deliveries", count: 0, figure: null, unownedDeliveryCounts: { missingVehicle: 2, unmappedType: 0 } } });
    expect(balanceSentence(buildCo2eBalance([line], stored))).toContain("2 delivery trips have no vehicle");
  });
});

describe("net caption cause for unowned delivery trips", () => {
  const stored = { tonnes: 4, gap: null };
  const unowned = (missingVehicle: number, unmappedType: number, figure: typeof power.total | null = power.total) => makeLine({
    ...power, componentId: "delivery", total: figure, automaticFigure: figure,
    records: { source: "deliveries", count: 1, figure, unownedDeliveryCounts: { missingVehicle, unmappedType } },
  });
  const caption = (balance: ReturnType<typeof buildCo2eBalance>) =>
    co2eCaptionDetail(buildChartModel(balance, { perGroup: false, breakAxis: false }).columns.find((column) => column.kind === "end")!, balance);
  const TRIPS = "CO₂e stored less the previewed emissions. Some delivery trips are not in the preview, so the net can only be lower.";

  it.each([
    ["no vehicle", 1, 0],
    ["an unmapped vehicle type", 0, 1],
  ])("names trips only when the only cause is a trip with %s", (_name, missingVehicle, unmappedType) => {
    const balance = buildCo2eBalance([unowned(missingVehicle, unmappedType)], stored);
    expect(balance.netLowerCauses).toEqual({ components: false, trips: true });
    expect(caption(balance)).toBe(TRIPS);
  });

  describe("a retained delivery line with displaced trips", () => {
    const displaced = [{ componentId: "delivery", tripCount: 2, fact: "", instruction: "", href: "", eligible: false }];
    const retained = (overrides: Record<string, unknown> = {}, records: Record<string, unknown> = {}) => makeLine({
      ...power, componentId: "delivery", state: "empty", total: null, automaticFigure: null,
      records: { source: "deliveries", count: 0, figure: null, displacedTrips: true, ...records }, ...overrides } as never);

    it.each([
      ["a blank component", {}],
      ["a not-in-preview component with a generated zero", { state: "filled", total: { magnitude: "0", unit: "kWh" } }],
    ])("is a trip cause only as %s", (_name, overrides) => {
      const balance = buildCo2eBalance([diesel, retained(overrides)], stored, displaced);
      expect(balance.netLowerCauses).toEqual({ components: false, trips: true });
      expect(caption(balance)).toBe(TRIPS);
      expect(balanceSentence(balance)).not.toMatch(/no preview|nothing recorded/);
    });

    it("leaves a retained line that cannot be converted to the trip warning when nothing has a preview", () => {
      const balance = buildCo2eBalance([retained({ state: "filled", co2eFactor: null, total: { magnitude: "0", unit: "kWh" } })], stored, displaced);
      expect(balanceSentence(balance)).toBe("");
    });

    it("still names components when the line has records of its own", () => {
      const balance = buildCo2eBalance([diesel, retained({ state: "filled" }, { count: 1, figure: null })], stored, displaced);
      expect(balance.netLowerCauses.components).toBe(true);
    });

    it("still names components when the line has a manual entry", () => {
      const balance = buildCo2eBalance([diesel, retained({ state: "filled", co2eFactor: null, total: power.total, entries: [makeEntry()] })], stored, displaced);
      expect(balance.netLowerCauses.components).toBe(true);
    });
  });

  it("names both when a delivery line has activity but no factor next to an unowned trip", () => {
    const noFactor = makeLine({ ...power, componentId: "delivery", co2eFactor: null, total: power.total, automaticFigure: power.total,
      records: { source: "deliveries", count: 1, figure: power.total, unownedDeliveryCounts: { missingVehicle: 1, unmappedType: 0 } } });
    const balance = buildCo2eBalance([diesel, noFactor], stored);
    expect(balance.netLowerCauses).toEqual({ components: true, trips: true });
    expect(caption(balance)).toContain("Some components are still missing figures and some delivery trips");
  });

  it("keeps a trip-only line with no preview out of the component count and the caption", () => {
    const tripOnly = makeLine({ ...power, componentId: "delivery", total: null, automaticFigure: null,
      records: { source: "deliveries", count: 0, figure: null, unownedDeliveryCounts: { missingVehicle: 2, unmappedType: 0 } } });
    const balance = buildCo2eBalance([diesel, tripOnly], stored);
    expect(balance.netLowerCauses).toEqual({ components: false, trips: true });
    expect(caption(balance)).toBe(TRIPS);
    expect(balanceSentence(balance)).not.toContain("no preview");
    expect(balanceSentence(balance)).toContain("2 delivery trips have no vehicle");
  });

  it("names both when an unowned trip comes with a component that has no reading", () => {
    const unread = makeLine({ ...power, componentId: "unread", total: power.total, automaticFigure: power.total,
      records: { source: "productionRuns", count: 2, figure: power.total, hasMissingReadings: true } });
    const balance = buildCo2eBalance([unowned(1, 0), unread], stored);
    expect(balance.netLowerCauses).toEqual({ components: true, trips: true });
    expect(balance.netIsUpperBound).toBe(true);
    expect(caption(balance)).toContain("Some components are still missing figures and some delivery trips are not in the preview");
  });
});

describe("isBlankRequiredLine", () => {
  const delivery = makeLine({
    componentId: "delivery-transport", state: "empty", blocker: undefined,
    contract: { scope: "operating", entryPolicy: "additive", automaticSource: "delivery-transport", origin: "reviewed" },
  } as never);

  it("counts an empty reviewed operating component with an automatic source and no blocker", () => {
    expect(isBlankRequiredLine(delivery)).toBe(true);
    expect(buildCo2eBalance([diesel, delivery], { tonnes: 4, gap: null }).blankCount).toBe(1);
  });

  it("does not count entryPolicy none, a removed component, or a filled one", () => {
    expect(isBlankRequiredLine({ ...delivery, contract: { ...delivery.contract!, entryPolicy: "none" } } as never)).toBe(false);
    expect(isBlankRequiredLine({ ...delivery, removedFromTemplate: true } as never)).toBe(false);
    expect(isBlankRequiredLine({ ...delivery, state: "filled" } as never)).toBe(false);
  });
});

describe("displaced sent trips", () => {
  const gap = (tripCount: number, componentId = "truck") => ({
    componentId, tripCount, fact: `${tripCount} trips`, instruction: "Fix it.", href: `/fix/${componentId}`, eligible: true,
  });
  const stored = { tonnes: 4, gap: null };

  it("counts the trips as one reason in the sentence and leaves countedLines alone", () => {
    const one = buildCo2eBalance([diesel], stored, [gap(1)]);
    expect(balanceSentence(one)).toBe("4 t CO₂e stored, less 270 kg CO₂e from 1 component. One delivery trip is not in this preview, so the net can only be lower.");
    expect(one.countedLines).toBe(1);
    expect(one.netIsUpperBound).toBe(true);
    expect(balanceSentence(buildCo2eBalance([diesel], stored, [gap(4)]))).toContain("4 delivery trips are not in this preview, so the net can only be lower.");
    // Two components add up: the sentence counts trips, the notices say which component.
    expect(balanceSentence(buildCo2eBalance([diesel], stored, [gap(3), gap(2, "van")]))).toContain("5 delivery trips are not in this preview");
    expect(balanceSentence(buildCo2eBalance([diesel, direct], stored, [gap(1)])))
      .toContain("One component has no preview and 1 delivery trip is not in this preview, so the net can only be lower.");
  });

  it("does not repeat the repair text in the sentence", () => {
    expect(balanceSentence(buildCo2eBalance([diesel], stored, [gap(2)]))).not.toContain("Fix it.");
  });

  it("is not 'No emissions recorded yet' when only trips are left out", () => {
    const only = buildCo2eBalance([], stored, [gap(2)]);
    expect(only.countedLines).toBe(0);
    expect(isEmptyBalance(only)).toBe(false);
    expect(isEmptyBalance(buildCo2eBalance([], stored))).toBe(true);
    // No preview yet: the warning says it, the sentence does not repeat it.
    expect(balanceSentence(only)).toBe("");
    expect(balanceSentence(buildCo2eBalance([], stored))).toBe("No emissions recorded yet.");
  });

  it("shows a gap line on the batch summary when nothing has a preview", () => {
    expect(netPreviewLine(buildCo2eBalance([], stored, [gap(1)]))).toBe("One sent delivery trip is not in the preview");
    expect(netPreviewLine(buildCo2eBalance([], stored, [gap(3), gap(2, "van")]))).toBe("5 sent delivery trips are not in the preview");
    expect(netPreviewLine(buildCo2eBalance([], stored))).toBeNull();
    expect(netPreviewLine(buildCo2eBalance([diesel], stored, [gap(1)]))).toBe("3.73 t after emissions (preview)");
  });
});

describe("net column caption cause", () => {
  const gap = [{ componentId: "transport", tripCount: 2, fact: "", instruction: "", href: "", eligible: false }];
  const netColumn = (balance: ReturnType<typeof buildCo2eBalance>) =>
    buildChartModel(balance, { perGroup: false, breakAxis: false }).columns.find((column) => column.kind === "end")!;

  it("names missing component figures", () => {
    const balance = buildCo2eBalance([diesel, direct], { tonnes: 4, gap: null });
    expect(co2eCaptionDetail(netColumn(balance), balance)).toBe("CO₂e stored less the previewed emissions. Some components are still missing figures, so the net can only be lower.");
  });

  it("names delivery trips the preview cannot place", () => {
    const balance = buildCo2eBalance([diesel], { tonnes: 4, gap: null }, gap);
    expect(co2eCaptionDetail(netColumn(balance), balance)).toBe("CO₂e stored less the previewed emissions. Some delivery trips are not in the preview, so the net can only be lower.");
  });

  it("names both causes", () => {
    const balance = buildCo2eBalance([diesel, direct], { tonnes: 4, gap: null }, gap);
    expect(co2eCaptionDetail(netColumn(balance), balance)).toBe("CO₂e stored less the previewed emissions. Some components are still missing figures and some delivery trips are not in the preview, so the net can only be lower.");
  });

  it("adds no cause when nothing is left out", () => {
    const balance = buildCo2eBalance([diesel], { tonnes: 4, gap: null });
    expect(co2eCaptionDetail(netColumn(balance), balance)).toBe("CO₂e stored less the previewed emissions.");
  });
});
