import { lateEntryRows } from "@/lib/certification/late-entry-list";
import { batchAutomaticFigures } from "@/lib/certification/batch-automatic-figures";
import { co2eFloorReasons, hasValuesToReview, co2ePreviewKg, lineCo2eKg, sumBatchCo2ePreview } from "@/lib/certification/emission-co2e-preview";
import { deriveEmissionEntryFacts } from "@/lib/certification/emission-entry-facts";
import { balanceSentence, buildCo2eBalance, netPreviewLine, notInPreviewReason } from "@/components/emissions/co2e-balance-model";
import { buildChartModel, co2eCaptionDetail } from "@/components/emissions/co2e-chart-model";
import { validateLineSources } from "@/lib/isometric/template-observations/line-sources";
import { listEmissionEntryDraftContenders } from "@/data-access/emission-entry-contenders";
vi.mock("@/data-access/emission-entry-contenders", () => ({ listEmissionEntryDraftContenders: vi.fn() }));
import { loadComponentFileReservations } from "@/data-access/component-file-reservations";
vi.mock("@/data-access/component-file-reservations", () => ({ loadComponentFileReservations: vi.fn() }));
import { listEmissionLineFilesForBatches } from "@/data-access/emission-line-files";
import { loadBatchEmissionEntryCarry } from "@/data-access/emission-entry-carry";
vi.mock("@/data-access/emission-entry-carry", () => ({ loadBatchEmissionEntryCarry: vi.fn() }));
import { listDocumentUploadsForDocuments } from "@/data-access/certifier-document-uploads";
vi.mock("@/data-access/certifier-document-uploads", () => ({ listDocumentUploadsForDocuments: vi.fn() }));
import { assert, beforeEach, describe, expect, it, vi } from "vitest";
import { makeTestOrgContext } from "../../../tests/helpers/test-org";
import type { EntryObservation } from "@/lib/certification/emission-entry-rules";

vi.mock("@/data-access/emission-entries", () => ({ listEmissionEntriesForBatches: vi.fn() }));
vi.mock("@/data-access/emission-line-comments", () => ({ listEmissionLineCommentsForBatches: vi.fn() }));
vi.mock("@/data-access/removal-template-observations", () => ({ getLatestObservedComponentNames: vi.fn(), getLatestTemplateObservations: vi.fn(), getTemplateObservationsByIds: vi.fn() }));
vi.mock("@/data-access/batch-emission-automatic-figures", () => ({ loadBatchesEmissionAutomaticFacts: vi.fn() }));
import { listEmissionEntriesForBatches } from "@/data-access/emission-entries";
import { listEmissionLineCommentsForBatches } from "@/data-access/emission-line-comments";
import { getLatestObservedComponentNames, getLatestTemplateObservations, getTemplateObservationsByIds } from "@/data-access/removal-template-observations";
import { loadBatchesEmissionAutomaticFacts } from "@/data-access/batch-emission-automatic-figures";
import { removalTemplatesSettingsHref } from "@/lib/certification/links";
import { buildBatchEmissionLines, loadBatchesEmissionLines } from "./batches-emission-lines";

const ctx = makeTestOrgContext();
const observation: EntryObservation & { id: string } = {
  id: "observation", externalTemplateId: "template",
  definition: { groups: [{ id: "group", key: "pyrolysis", displayName: "Pyrolysis", description: "", components: [{
    id: "electricity", displayName: "Electricity", description: null, blueprintKey: "grid_electricity_use",
    inputs: [{ key: "electricity_use", type: "monitored", quantityKind: "energy" }],
  }] }] },
  enrichment: { electricity: { electricity_use: { unit: "kWh" } } },
  lineSources: { electricity: { scope: "operating", entryPolicy: "additive", origin: "reviewed" } },
};
const batches = [
  { id: "ready", facilityId: "facility", removalTemplateId: "template" },
  { id: "unread", facilityId: "facility", removalTemplateId: "unread-template" },
  { id: "unpinned", facilityId: "facility", removalTemplateId: null },
];
const stored = { id: "stored", creditBatchId: "unread", observationId: "previous" };

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(loadComponentFileReservations).mockResolvedValue([]);
  vi.mocked(listEmissionEntryDraftContenders).mockResolvedValue([]);
  vi.mocked(listEmissionLineFilesForBatches).mockResolvedValue([]);
  vi.mocked(listDocumentUploadsForDocuments).mockResolvedValue([]);
  vi.mocked(loadBatchEmissionEntryCarry).mockResolvedValue([]);
  vi.mocked(getLatestTemplateObservations).mockResolvedValue([observation] as never);
  vi.mocked(getTemplateObservationsByIds).mockResolvedValue([]);
  vi.mocked(listEmissionEntriesForBatches).mockResolvedValue([stored] as never);
  vi.mocked(loadBatchesEmissionAutomaticFacts).mockResolvedValue({ ready: { automaticFigures: {} }, sibling: { automaticFigures: {} } });
  vi.mocked(listEmissionLineCommentsForBatches).mockResolvedValue([]);
});

it("returns the union per batch and retains stored entries on blocked batches", async () => {
  const results = await loadBatchesEmissionLines(ctx, batches);
  const ready = results.get("ready")!;
  assert(ready.status === "ready");
  expect(ready.storedEntries).toEqual([]);
  expect(ready.lines.map(line => line.componentId)).toEqual(["electricity"]);
  expect(ready.lines[0].co2eFactor).toBeNull();
  expect(results.get("unread")).toEqual({ status: "blocked", blocker: "templateNotFullyRead", storedEntries: [stored] });
  expect(results.get("unpinned")).toEqual({ status: "blocked", blocker: "unpinnedTemplate", storedEntries: [] });
  expect(getLatestTemplateObservations).toHaveBeenCalledExactlyOnceWith(ctx, "isometric", ["template", "unread-template"]);
  expect(listEmissionEntriesForBatches).toHaveBeenCalledExactlyOnceWith(ctx, ["ready", "unread", "unpinned"]);
  expect(getTemplateObservationsByIds).toHaveBeenCalledExactlyOnceWith(ctx, []);
  expect(loadBatchesEmissionAutomaticFacts).toHaveBeenCalledExactlyOnceWith(ctx, ["ready"], { useArchivedSubmission: true, templatesByBatch: { ready: observation }, excludeDisplacedTrips: true });
  expect(listEmissionLineCommentsForBatches).not.toHaveBeenCalled();
});

it("loads previous observations only for entries belonging to ready batches", async () => {
  vi.mocked(listEmissionEntriesForBatches).mockResolvedValue([
    stored, { id: "ready-entry", creditBatchId: "ready", observationId: "ready-previous", componentId: "electricity", values: [] },
    { id: "current-entry", creditBatchId: "ready", observationId: observation.id, componentId: "electricity", values: [] },
  ] as never);
  await loadBatchesEmissionLines(ctx, batches, { comments: true });
  expect(getTemplateObservationsByIds).toHaveBeenCalledExactlyOnceWith(ctx, ["ready-previous"]);
  expect(listEmissionLineCommentsForBatches).toHaveBeenCalledExactlyOnceWith(ctx, ["ready"]);
});

it("skips comments and requests no previous observations or automatic facts when every batch is blocked", async () => {
  const results = await loadBatchesEmissionLines(ctx, batches.slice(1), { comments: true });
  expect(results.get("unread")).toEqual({ status: "blocked", blocker: "templateNotFullyRead", storedEntries: [stored] });
  expect(results.get("unpinned")).toEqual({ status: "blocked", blocker: "unpinnedTemplate", storedEntries: [] });
  expect(getTemplateObservationsByIds).toHaveBeenCalledExactlyOnceWith(ctx, []);
  expect(loadBatchesEmissionAutomaticFacts).toHaveBeenCalledExactlyOnceWith(ctx, [], { useArchivedSubmission: true, templatesByBatch: {}, excludeDisplacedTrips: true });
  expect(listEmissionLineCommentsForBatches).not.toHaveBeenCalled();
});

it("keeps incomplete observations ready with templateNotFullyRead on their lines", async () => {
  vi.mocked(getLatestTemplateObservations).mockResolvedValue([{
    ...observation, enrichment: { electricity: { electricity_use: { status: "unknown" } } },
  }] as never);
  const result = (await loadBatchesEmissionLines(ctx, batches)).get("ready")!;
  assert(result.status === "ready");
  expect(result.lines).toHaveLength(1);
  expect(result.lines[0]).toMatchObject({ componentId: "electricity", state: "needsReview", blocker: { code: "templateNotFullyRead" } });
});

it("loads comments once in bulk only when requested and isolates them by batch", async () => {
  const inputs = [batches[0], { id: "sibling", facilityId: "facility", removalTemplateId: "template" }];
  const comment = { id: "comment", creditBatchId: "ready", componentId: "electricity", body: "Context", version: 1,
    updatedAt: new Date("2026-10-15T00:00:00Z"), updatedBy: "user-id" };
  vi.mocked(listEmissionLineCommentsForBatches).mockResolvedValue([comment] as never);
  const without = await loadBatchesEmissionLines(ctx, inputs);
  expect(listEmissionLineCommentsForBatches).not.toHaveBeenCalled();
  const withComments = await loadBatchesEmissionLines(ctx, inputs, { comments: true });
  expect(listEmissionLineCommentsForBatches).toHaveBeenCalledExactlyOnceWith(ctx, ["ready", "sibling"]);
  for (const batch of inputs) {
    const plain = without.get(batch.id)!;
    const result = withComments.get(batch.id)!;
    assert(plain.status === "ready" && result.status === "ready");
    expect(result.lines.map(line => ({ ...line, comment: null }))).toEqual(plain.lines);
    expect(result.lines[0].comment).toEqual(batch.id === "ready" ? {
      id: comment.id, body: comment.body, version: comment.version, updatedAt: comment.updatedAt, updatedBy: comment.updatedBy,
    } : null);
  }
});

it("derives different template pins independently", async () => {
  vi.mocked(getLatestTemplateObservations).mockResolvedValue([
    observation, { ...observation, id: "other-observation", externalTemplateId: "other-template", definition: { groups: [] } },
  ] as never);
  const results = await loadBatchesEmissionLines(ctx, [batches[0], { id: "sibling", facilityId: "facility", removalTemplateId: "other-template" }]);
  expect(results.get("ready")).toMatchObject({ status: "ready", lines: [expect.objectContaining({ componentId: "electricity" })] });
  expect(results.get("sibling")).toEqual({ status: "ready", lines: [], storedEntries: [] });
});

it("exposes the factor from each batch's own template enrichment", async () => {
  const first = structuredClone(observation);
  first.definition.groups[0].components[0].inputs.push({
    key: "intensity", type: "fixed", quantityKind: "energy_carbon_emission_factor", fixedDatapointId: "datapoint",
  });
  first.enrichment.electricity.intensity = { unit: "gCO2e / kWh", fixedValue: "500.0" };
  const second = structuredClone(first);
  second.id = "other-observation";
  second.externalTemplateId = "other-template";
  second.enrichment.electricity.intensity = { unit: "kgCO2e / MWh", fixedValue: 800 };
  vi.mocked(getLatestTemplateObservations).mockResolvedValue([first, second] as never);
  const result = await loadBatchesEmissionLines(ctx, [batches[0], { id: "sibling", facilityId: "facility", removalTemplateId: second.externalTemplateId }]);
  expect(result.get("ready")).toMatchObject({ status: "ready", lines: [{ co2eFactor: {
    magnitude: "500.0", unit: "gCO2e / kWh", inputUnit: "kWh", inputKind: "energy", kgPerInputUnit: 0.5,
  } }] });
  expect(result.get("sibling")).toMatchObject({ status: "ready", lines: [{ co2eFactor: {
    magnitude: "800", unit: "kgCO2e / MWh", inputUnit: "kWh", inputKind: "energy", kgPerInputUnit: 0.8,
  } }] });
});

it("keeps the known electricity preview when another production run lacks a reading", () => {
  const template = structuredClone(observation);
  template.definition.groups[0].components[0].inputs.push({
    key: "intensity", type: "fixed", quantityKind: "energy_carbon_emission_factor", fixedDatapointId: "datapoint",
  });
  template.enrichment.electricity.intensity = { unit: "kgCO2e / kWh", fixedValue: "0.5" };
  template.lineSources.electricity.automaticSource = "run-electricity";
  const automatic = batchAutomaticFigures(
    [{ id: "measured", electricityKwh: 100 }, { id: "missing", electricityKwh: null }] as Parameters<typeof batchAutomaticFigures>[0],
    { feedstock: [], biochar: [], sample: [] }, undefined, [], [250, 150],
  );

  const lines = buildBatchEmissionLines(template, [], new Map(), {
    ...automatic,
    automaticRecordCounts: { "run-electricity": 2 },
  });

  expect(sumBatchCo2ePreview(lines)).toMatchObject({ kg: 50, previewedLines: 1, missing: [], incomplete: ["electricity"] });
});

it.each(["proposed", "unassigned", "missing"] as const)("bounds the net while a recorded automatic source is %s", (binding) => {
  const template = structuredClone(observation);
  const [group] = template.definition.groups;
  group.components[0].inputs.push({
    key: "intensity", type: "fixed", quantityKind: "energy_carbon_emission_factor", fixedDatapointId: "electricity-factor",
  });
  group.components.push({
    id: "diesel", displayName: "Startup diesel", description: null, blueprintKey: "liquid_fuel_use",
    inputs: [
      { key: "volume", type: "monitored", quantityKind: "volume" },
      { key: "intensity", type: "fixed", quantityKind: "volume_carbon_emission_factor", fixedDatapointId: "diesel-factor" },
    ],
  });
  template.enrichment.electricity.intensity = { unit: "kgCO2e / kWh", fixedValue: "0.5" };
  template.enrichment.diesel = { volume: { unit: "L" }, intensity: { unit: "kgCO2e / L", fixedValue: "2" } };
  template.lineSources.diesel = { scope: "operating", entryPolicy: "none", origin: "reviewed", automaticSource: "run-startup-diesel" };
  const reviewed = { ...template.lineSources.electricity, automaticSource: "run-electricity" } as const;
  template.lineSources.electricity = binding === "proposed" ? { ...reviewed, origin: "proposed" }
    : { scope: "unassigned", entryPolicy: "none", origin: "proposed" };
  if (binding === "missing") delete template.lineSources.electricity;
  const automatic = {
    automaticFigures: { "run-startup-diesel": { magnitude: "10", unit: "L" }, "run-electricity": { magnitude: "100", unit: "kWh" } },
    automaticRecordCounts: { "run-startup-diesel": 1, "run-electricity": 1 },
  };
  const stored = { tonnes: 1, gap: null };

  const pending = buildBatchEmissionLines(template, [], new Map(), automatic);
  const unresolved = pending.find((line) => line.componentId === "electricity")!;
  expect(unresolved).toMatchObject({
    state: "needsReview", hasUnresolvedAutomaticSource: true, records: null, automaticFigure: null, total: null,
  });
  expect(sumBatchCo2ePreview(pending)).toMatchObject({ kg: 20, previewedLines: 1, missing: ["electricity"] });
  const balance = buildCo2eBalance(pending, stored);
  expect(balance.groups[0].notInPreview).toMatchObject([{ componentId: "electricity", kg: null }]);
  expect(balanceSentence(balance)).toBe("1 t CO₂e stored, less at least 20 kg CO₂e from 1 component. One component's automatic source needs review, so the net can only be lower.");
  expect(netPreviewLine(balance)).toBe("at most 980 kg after emissions (preview)");
  const gapOnly = buildCo2eBalance([unresolved], stored);
  const reason = "The component's automatic source needs review.";
  expect(balanceSentence(gapOnly)).toBe(reason);
  expect(notInPreviewReason(unresolved)).toBe(reason);
  const gapColumn = buildChartModel(gapOnly, { perGroup: false, breakAxis: false }).columns.find((column) => column.kind === "gap")!;
  const detail = co2eCaptionDetail(gapColumn, gapOnly);
  expect(detail).toContain(reason);
  expect(detail).not.toContain("Not recorded");

  const countedWithoutFigure = buildBatchEmissionLines(template, [], new Map(), {
    ...automatic, automaticFigures: { ...automatic.automaticFigures, "run-electricity": null },
  });
  expect(sumBatchCo2ePreview(countedWithoutFigure).missing).toEqual(["electricity"]);

  const empty = buildBatchEmissionLines(template, [], new Map(), {
    automaticFigures: { "run-startup-diesel": automatic.automaticFigures["run-startup-diesel"] },
  });
  expect(netPreviewLine(buildCo2eBalance(empty, stored))).toBe("980 kg after emissions (preview)");

  template.lineSources.electricity = reviewed;
  const accepted = buildBatchEmissionLines(template, [], new Map(), automatic);
  expect(netPreviewLine(buildCo2eBalance(accepted, stored))).toBe("930 kg after emissions (preview)");

  group.components.push({ ...group.components[0], id: "alternate" });
  template.enrichment.alternate = template.enrichment.electricity;
  template.lineSources.alternate = { scope: "unassigned", entryPolicy: "none", origin: "proposed" };
  const alreadyCovered = buildBatchEmissionLines(template, [], new Map(), automatic);
  expect(sumBatchCo2ePreview(alreadyCovered).missing).toEqual([]);

  template.lineSources.electricity = { ...reviewed, entryPolicy: "single" };
  expect(validateLineSources(template.definition, template.lineSources)).toContainEqual({
    code: "disallowed-entry-policy", componentId: "electricity",
  });
  const withPolicyProblem = buildBatchEmissionLines(template, [], new Map(), automatic);
  expect(withPolicyProblem.find((line) => line.componentId === "electricity")).toMatchObject({
    state: "needsReview", automaticFigure: automatic.automaticFigures["run-electricity"],
  });
  expect(withPolicyProblem.every((line) => !line.hasUnresolvedAutomaticSource)).toBe(true);
  expect(sumBatchCo2ePreview(withPolicyProblem)).toMatchObject({ kg: 70, previewedLines: 2, missing: [], incomplete: [] });
});

it("requires a pending feedstock transport source only when there is local activity", () => {
  const template: EntryObservation = {
    ...observation,
    definition: { groups: [{
      id: "transport", key: "biomass-feedstock-transport", displayName: "Feedstock transport", description: "",
      components: [{
        id: "transport", displayName: "Feedstock transport", description: null, blueprintKey: "mass_distance_based_ci_emissions",
        inputs: [{ key: "mass_distance", type: "monitored", quantityKind: "mass_distance" }],
      }],
    }] },
    enrichment: { transport: { mass_distance: { unit: "km * tonne" } } },
    lineSources: { transport: { scope: "operating", entryPolicy: "none", origin: "proposed", automaticSource: "feedstock-transport" } },
  };
  const elsewhere = {
    ...batchAutomaticFigures([], { feedstock: [], biochar: [], sample: [], feedstockTransportOwnedElsewhere: true }),
    feedstockTransportCountedOn: [{ creditBatchId: "owner", code: "CB-001" }],
    automaticRecordCounts: { "feedstock-transport": 0 },
  };
  expect(elsewhere.automaticFigures["feedstock-transport"]).toEqual({ magnitude: "0", unit: "km * tonne" });
  const lines = buildBatchEmissionLines(template, [], new Map(), elsewhere);
  expect(lines[0].hasUnresolvedAutomaticSource).toBeUndefined();
  expect(sumBatchCo2ePreview(lines).missing).toEqual([]);

  const missing = buildBatchEmissionLines(template, [], new Map(), {
    ...elsewhere, automaticSourcesWithMissingReadings: ["feedstock-transport"],
  });
  expect(missing[0].hasUnresolvedAutomaticSource).toBe(true);
  expect(sumBatchCo2ePreview(missing).missing).toEqual(["transport"]);

  const recordedZero = buildBatchEmissionLines(template, [], new Map(), {
    ...elsewhere, automaticRecordCounts: { "feedstock-transport": 1 },
  });
  expect(sumBatchCo2ePreview(recordedZero).missing).toEqual(["transport"]);
});

it.each(["value", "zero"] as const)("reports an unresolved source without previewing the stored %s entry", (kind) => {
  const previous = structuredClone(observation);
  const { electricity } = previous.lineSources;
  electricity.automaticSource = "run-electricity";
  const component = previous.definition.groups[0].components[0];
  component.inputs.push({
    key: "intensity", type: "fixed", quantityKind: "energy_carbon_emission_factor", fixedDatapointId: "electricity-factor",
  });
  previous.enrichment.electricity.intensity = { unit: "kgCO2e / kWh", fixedValue: "0.5" };

  const current = { ...structuredClone(previous), id: "current-observation" };
  current.lineSources.electricity = { scope: "unassigned", entryPolicy: "none", origin: "proposed" };
  const observations = new Map([[previous.id, previous]]);
  const isValue = kind === "value";
  const entry: Parameters<typeof deriveEmissionEntryFacts>[0][number] = {
    id: "electricity-entry", organizationId: ctx.organizationId, creditBatchId: "ready",
    observationId: previous.id, removalTemplateId: previous.externalTemplateId, componentId: component.id,
    kind, occurredOn: "2026-10-01", inputShape: component.inputs.filter((input) => input.type === "monitored"),
    lineRule: "additive", confirmedForRemovalId: isValue ? null : "removal",
    note: null, createdBy: null, version: 1, contentRevision: 1, deletedAt: null,
    sentByRemovalId: null, replacesEntryId: null, sendReservedBySubmissionId: null, heldForRemovalId: null,
    createdAt: new Date("2026-10-01"), updatedAt: new Date("2026-10-01"),
    values: isValue ? [{
      id: "entry-value", organizationId: ctx.organizationId, entryId: "electricity-entry",
      inputKey: "electricity_use", magnitude: "10", unit: "kWh", massDistanceDetail: null,
    }] : [],
    documentCount: isValue ? 1 : 0, evidenceDocumentIds: isValue ? ["entry-evidence"] : [],
  };
  expect(deriveEmissionEntryFacts([entry], previous, observations)[0].counts).toBe(true);

  const entries = deriveEmissionEntryFacts([entry], current, observations);
  const lines = buildBatchEmissionLines(current, entries, observations, {
    automaticFigures: { "run-electricity": { magnitude: "100", unit: "kWh" } },
    automaticRecordCounts: { "run-electricity": 1 },
  });
  const [line] = lines;
  expect(line).toMatchObject({
    state: "needsReview", hasUnresolvedAutomaticSource: true, records: null, automaticFigure: null, total: null,
    co2eFactor: { kgPerInputUnit: 0.5 },
    entries: [{ id: entry.id, kind, counts: false, canConfirm: false, total: isValue ? { magnitude: "10", unit: "kWh" } : null }],
  });
  expect(lineCo2eKg(line)).toBeNull();
  expect(sumBatchCo2ePreview(lines)).toEqual({
    kg: 0, previewedLines: 0, countedLines: 1, missing: ["electricity"], incomplete: [],
  });

  const balance = buildCo2eBalance(lines, { tonnes: 1, gap: null });
  expect(balance.groups[0]).toMatchObject({
    lines: [], notInPreview: [{ componentId: "electricity", kg: null, needsReentry: false, stoppedEntry: isValue }],
  });
  expect(notInPreviewReason(line)).toBe(isValue
    ? "The component's automatic source needs review. A manual entry no longer counts."
    : "The component's automatic source needs review.");
  expect(netPreviewLine(balance)).toBeNull();
});

it.each([
  { secondDryMass: 200, produced: { magnitude: "1200", unit: "kg" } },
  { secondDryMass: null, produced: null },
])("previews applied dry mass for the safety margin when the second run produced $secondDryMass kg", ({ secondDryMass, produced }) => {
  const template: EntryObservation = {
    ...observation,
    definition: { groups: [
      { id: "misc", key: "miscellaneous", displayName: "Miscellaneous", description: "", components: [{
        id: "margin", displayName: "Safety margin", description: null, blueprintKey: "mass_based_ci_emissions",
        inputs: [
          { key: "mass", type: "monitored", quantityKind: "mass" },
          { key: "intensity", type: "fixed", quantityKind: "mass_carbon_emission_factor", fixedDatapointId: "margin-factor" },
        ],
      }] },
      { id: "pyrolysis", key: "pyrolysis", displayName: "Pyrolysis", description: "", components: [{
        id: "diesel", displayName: "Startup diesel", description: null, blueprintKey: "liquid_fuel_use",
        inputs: [
          { key: "volume", type: "monitored", quantityKind: "volume" },
          { key: "intensity", type: "fixed", quantityKind: "volume_carbon_emission_factor", fixedDatapointId: "diesel-factor" },
        ],
      }] },
    ] },
    lineSources: {
      margin: { scope: "operating", entryPolicy: "none", origin: "reviewed", automaticSource: "safety-margin" },
      diesel: { scope: "operating", entryPolicy: "none", origin: "reviewed", automaticSource: "run-startup-diesel" },
    },
    enrichment: {
      margin: { mass: { unit: "kg" }, intensity: { unit: "kgCO2e / kg", fixedValue: "0.1" } },
      diesel: { volume: { unit: "L" }, intensity: { unit: "kgCO2e / L", fixedValue: "2" } },
    },
  };
  const automatic = batchAutomaticFigures(
    [{ id: "partially-applied", biocharDryMassKg: 1000, dieselOperationLiters: 10 },
      { id: "second", biocharDryMassKg: secondDryMass, dieselOperationLiters: 0 }] as Parameters<typeof batchAutomaticFigures>[0],
    { feedstock: [], biochar: [], sample: [] }, undefined, [], [250, 150],
  );

  const lines = buildBatchEmissionLines(template, [], new Map(), {
    ...automatic, automaticRecordCounts: { "safety-margin": 2, "run-startup-diesel": 2 },
  });

  const margin = lines.find((line) => line.componentId === "margin");
  assert(margin);
  expect(margin.records?.producedDryMass).toEqual(produced);
  expect(margin.total).toEqual({ magnitude: "400", unit: "kg" });
  expect(co2ePreviewKg(margin, margin.total)).toBe(40);
  const zero = { magnitude: "0", unit: "kg" };
  const zeroLine = buildBatchEmissionLines(template, [], new Map(), {
    ...automatic, automaticFigures: { "safety-margin": zero }, applicationNotHeld: ["application"],
  }).find(line => line.componentId === "margin");
  expect(zeroLine?.records).toMatchObject({ figure: zero, producedDryMass: produced });
  expect(sumBatchCo2ePreview(lines)).toMatchObject({ kg: 60, previewedLines: 2, missing: [], incomplete: [] });
});

it("avoids all reads for an empty set", async () => {
  expect(await loadBatchesEmissionLines(ctx, [], { comments: true })).toEqual(new Map());
  expect(getLatestTemplateObservations).not.toHaveBeenCalled();
  expect(listEmissionEntriesForBatches).not.toHaveBeenCalled();
  expect(listEmissionLineCommentsForBatches).not.toHaveBeenCalled();
  expect(loadBatchesEmissionAutomaticFacts).not.toHaveBeenCalled();
});

it.each(["receiver", "reportedIn"])("moves an entry to its %s batch even when each tab is read alone", async kind => {
  const carryingBatch = { creditBatchId: "sibling", code: "CB-002" };
  const destination = { removalId: "removal", removalCode: "RM-002", creditBatchCodes: ["CB-002"], creditBatchIds: ["sibling"], anotherCreditBatch: true };
  const entry = { id: "late", occurredOn: "2026-06-10", creditBatchId: "ready", observationId: observation.id, componentId: "electricity", kind: "value",
    values: [{ inputKey: "electricity_use", magnitude: "120", unit: "kWh" }], documentCount: 1 };
  vi.mocked(listEmissionEntriesForBatches).mockResolvedValueOnce([entry] as never).mockResolvedValueOnce([]);
  vi.mocked(loadBatchEmissionEntryCarry).mockResolvedValue([{ ...entry, carryingBatch, creditBatchCode: "CB-001", entryObservation: observation,
    carry: { receiver: kind === "receiver" ? destination : null, waitingReason: null }, reportedIn: kind === "reportedIn" ? destination : null }] as never);
  for (const id of ["ready", "sibling"]) {
    const result = (await loadBatchesEmissionLines(ctx, [{ ...batches[0], id }])).get(id)!;
    assert(result.status === "ready");
    expect(result.lines[0].total).toEqual({ magnitude: id === "ready" ? "0" : "120", unit: "kWh" });
    expect(lateEntryRows(result.lines, "facility").map(row => [row.id, row.total])).toEqual(
      id === "ready" ? [["late", { magnitude: "120", unit: "kWh" }]] : [],
    );
    expect(result.lines[0].entries[0].countedOn).toEqual(id === "ready" ? carryingBatch : undefined);
  }
});

it.each([true, false])("preserves the recorded reading and previews a waiting entry according to its late status (%s)", async waitingAfterClaim => {
  const template = structuredClone(observation);
  template.definition.groups[0].components[0].inputs.push({
    key: "intensity", type: "fixed", quantityKind: "energy_carbon_emission_factor", fixedDatapointId: "factor",
  });
  template.enrichment.electricity.intensity = { unit: "kgCO2e / kWh", fixedValue: "0.5" };
  const entry = { id: "waiting", creditBatchId: "ready", observationId: template.id, componentId: "electricity", kind: "value",
    values: [{ inputKey: "electricity_use", magnitude: "120", unit: "kWh" }], documentCount: 1 };
  vi.mocked(getLatestTemplateObservations).mockResolvedValue([template] as never);
  vi.mocked(listEmissionEntriesForBatches).mockResolvedValue([entry] as never);
  vi.mocked(loadBatchEmissionEntryCarry).mockResolvedValue([{ ...entry, waitingAfterClaim,
    carry: { receiver: null, waitingReason: waitingAfterClaim ? "noDraft" : null } }] as never);
  const result = (await loadBatchesEmissionLines(ctx, [batches[0]])).get("ready")!;
  assert(result.status === "ready");
  const [line] = result.lines;
  expect(line.entries[0].values).toEqual(entry.values);
  expect(line.total).toEqual({ magnitude: waitingAfterClaim ? "0" : "120", unit: "kWh" });
  expect(lineCo2eKg(line)).toBe(waitingAfterClaim ? 0 : 60);
});

it("exposes carry destinations, revisions, waiting reasons and actual senders on the existing batch lines", async () => {
  const destination = { removalId: "receiver", removalCode: "RM-010", creditBatchCodes: ["CB-010"], creditBatchIds: ["cb-010"], anotherCreditBatch: true };
  const carry = { receiver: destination, waitingReason: null };
  const entry = { id: "carry-entry", creditBatchId: "ready", observationId: observation.id, componentId: "electricity", kind: "value",
    values: [{ inputKey: "electricity_use", magnitude: "120", unit: "kWh" }], documentCount: 1 };
  vi.mocked(listEmissionEntriesForBatches).mockResolvedValue([entry] as never);
  for (const state of [{ carry, reportedIn: null }, { carry: { receiver: null, waitingReason: "noDraft" }, reportedIn: null },
    { carry: { receiver: null, waitingReason: null }, reportedIn: destination },
    { carry: { receiver: null, waitingReason: null }, reportedIn: null, revisionOf: { removalId: "own", removalCode: "RM-009" } }]) {
    vi.mocked(loadBatchEmissionEntryCarry).mockResolvedValue([{ ...entry, ...state }] as never);
    const result = (await loadBatchesEmissionLines(ctx, [batches[0]])).get("ready")!;
    assert(result.status === "ready");
    expect(result.lines[0].entries[0]).toMatchObject(state);
  }
});

describe("time-based lines", () => {
  const timeObservation = (rate: { unit: string; fixedValue?: string | number | null } | { status: "unknown" } | undefined): EntryObservation => ({
    externalTemplateId: "template",
    definition: { groups: [{ id: "group", key: "direct", displayName: "Direct", description: "", components: [{
      id: "time", displayName: "Pyrolyzer CH4 time emissions", description: null, blueprintKey: "time_based_emissions",
      inputs: [
        { key: "emissions_per_unit_time", type: "fixed", quantityKind: "time_emission_factor", fixedDatapointId: "dtp" },
        { key: "time", type: "monitored", quantityKind: "time" },
      ],
    }] }] },
    enrichment: { time: { ...(rate ? { emissions_per_unit_time: rate } : {}), time: { unit: "hour" } } },
    lineSources: { time: { scope: "operating", entryPolicy: "additive", origin: "reviewed" } },
  });
  const lineOf = (observation: EntryObservation) =>
    buildBatchEmissionLines(observation, [], new Map(), { automaticFigures: {}, automaticRecordCounts: {}, feedstockTransportCountedOn: [] })[0];

  it("carries a single fixed CO₂e factor and the blueprint for the operating-hours label", () => {
    const hourly = lineOf(timeObservation({ unit: "kgCO2e / hour", fixedValue: "0.41264" }));
    expect(hourly).toMatchObject({
      blueprintKey: "time_based_emissions", co2eFactor: { kgPerInputUnit: 0.41264, inputUnit: "h" },
    });
    expect(hourly).not.toHaveProperty("timeEmission");
    expect(lineOf(timeObservation({ unit: "kgCO2e / day", fixedValue: 24 })).co2eFactor).toMatchObject({ kgPerInputUnit: 1, inputUnit: "h" });
  });

  it.each([undefined, { status: "unknown" }, { unit: "kgCO2e / furlong", fixedValue: 1 }] as const)(
    "keeps the time blueprint with an unreadable factor (%j)", (rate) => {
      expect(lineOf(timeObservation(rate))).toMatchObject({ blueprintKey: "time_based_emissions", co2eFactor: null });
    },
  );
});

vi.mock("@/data-access/emission-line-files", () => ({ listEmissionLineFilesForBatches: vi.fn() }));

it.each(["claimed", "reserved"])("keeps locked %s records visible without a file blocker", async kind => {
  const proofObservation = structuredClone(observation);
  proofObservation.lineSources.electricity = { ...proofObservation.lineSources.electricity,
    automaticSource: "run-electricity", filePolicy: "lineFile" };
  vi.mocked(getLatestTemplateObservations).mockResolvedValue([proofObservation] as never);
  vi.mocked(loadBatchesEmissionAutomaticFacts).mockResolvedValue({ ready: { automaticFigures: {
    "run-electricity": { magnitude: "5", unit: "kWh" },
  } } });
  const result = (await loadBatchesEmissionLines(ctx, [{ ...batches[0],
    productionEmissionsClaimedByRemovalId: kind === "claimed" ? "sent" : null,
    productionEmissionsClaimReservedBySubmissionId: kind === "reserved" ? "submission" : null,
  }])).get("ready")!;
  assert(result.status === "ready");
  expect(result.lines[0].blocker).toBeUndefined();
  expect(result.lines[0]).toMatchObject({ records: { figure: { magnitude: "5", unit: "kWh" } },
    lineFile: { documents: [], needsFile: false, locked: true, canReplace: false } });
});

it("groups all uploaded documents under their one anchor in the read model", async () => {
  const proofObservation = structuredClone(observation);
  proofObservation.lineSources.electricity = { ...proofObservation.lineSources.electricity,
    automaticSource: "run-electricity", filePolicy: "lineFile" };
  vi.mocked(getLatestTemplateObservations).mockResolvedValue([proofObservation] as never);
  vi.mocked(loadBatchesEmissionAutomaticFacts).mockResolvedValue({ ready: { automaticFigures: {
    "run-electricity": { magnitude: "5", unit: "kWh" },
  } } });
  const documents = ["first", "second"].map(id => ({ id, fileName: id + ".pdf", version: 1 }));
  vi.mocked(listEmissionLineFilesForBatches).mockResolvedValue(documents.map(document => ({
    anchor: { id: "anchor", componentId: "electricity", creditBatchId: "ready", version: 3 }, document,
  })) as never);
  const result = (await loadBatchesEmissionLines(ctx, [batches[0]])).get("ready")!;
  assert(result.status === "ready");
  expect(result.lines[0].lineFile).toEqual({ anchorId: "anchor", version: 3, documents: documents.map(document => ({ ...document, sent: false })), locked: false, canReplace: false, needsFile: true, policy: "lineFile" });
  expect(result.lines[0].blocker).toBeUndefined();
});

it.each(["stale", "rejected", "correction", "closed", "other-removal", "other-batch", "reserved-correction"])("uses the component-file lock rule for %s", async state => {
  const reserved = ["stale", "rejected", "reserved-correction"].includes(state);
  const claimed = !["stale", "rejected"].includes(state);
  const locked = ["closed", "other-removal", "other-batch", "reserved-correction"].includes(state);
  vi.mocked(loadComponentFileReservations).mockResolvedValue(reserved ? [{
    id: "submission", provider: "isometric", submissionType: "removal", localEntityType: "removal", localEntityId: "sent",
    status: state === "rejected" ? "rejected" : "draft", lockedAt: state === "reserved-correction" ? new Date() : new Date(0), metadata: {},
  }] as never : []);
  vi.mocked(listEmissionEntryDraftContenders).mockResolvedValue(state === "closed" ? [] : [{
    contenderKind: "correction", removalId: state === "other-removal" ? "another" : "sent", createdAt: "2026-01-01",
    creditBatchIds: [state === "other-batch" ? "another-batch" : "ready"], window: { start: "2026-01-01", end: "2026-02-01" },
  }]);
  const proof = structuredClone(observation);
  Object.assign(proof.lineSources.electricity, { automaticSource: "run-electricity", filePolicy: "lineFile" });
  vi.mocked(getLatestTemplateObservations).mockResolvedValue([proof] as never);
  vi.mocked(loadBatchesEmissionAutomaticFacts).mockResolvedValue({ ready: { automaticFigures: { "run-electricity": { magnitude: "5", unit: "kWh" } } } });
  const result = (await loadBatchesEmissionLines(ctx, [{ ...batches[0],
    productionEmissionsClaimedByRemovalId: claimed ? "sent" : null,
    productionEmissionsClaimReservedBySubmissionId: reserved ? "submission" : null,
  }])).get("ready")!;
  assert(result.status === "ready");
  expect(result.lines[0].lineFile?.needsFile).toBe(!locked);
  expect(result.lines[0].lineFile?.locked).toBe(locked);
  // Only a claimed batch with an open correction window can replace its set; this fixture holds no files.
  expect(result.lines[0].lineFile?.canReplace).toBe(false);
  expect(result.lines[0].blocker?.code).toBe(locked ? undefined : "lineMissingEvidence");
  if (claimed) expect(listEmissionEntryDraftContenders).toHaveBeenCalledWith(ctx, ["ready"], undefined, undefined, { savedOnly: true, forComponentFiles: true });
  else expect(listEmissionEntryDraftContenders).not.toHaveBeenCalled();
});

it("offers Replace in the correction window only for a set Isometric holds a file of", async () => {
  vi.mocked(listEmissionEntryDraftContenders).mockResolvedValue([{
    contenderKind: "correction", removalId: "sent", createdAt: "2026-01-01",
    creditBatchIds: ["ready"], window: { start: "2026-01-01", end: "2026-02-01" },
  }] as never);
  const proof = structuredClone(observation);
  Object.assign(proof.lineSources.electricity, { automaticSource: "run-electricity", filePolicy: "lineFile" });
  vi.mocked(getLatestTemplateObservations).mockResolvedValue([proof] as never);
  vi.mocked(loadBatchesEmissionAutomaticFacts).mockResolvedValue({ ready: { automaticFigures: { "run-electricity": { magnitude: "5", unit: "kWh" } } } });
  vi.mocked(listEmissionLineFilesForBatches).mockResolvedValue(["sent-file", "new-file"].map(id => ({
    anchor: { id: "anchor", componentId: "electricity", creditBatchId: "ready", version: 2 }, document: { id, fileName: id + ".pdf", version: 1 },
  })) as never);
  vi.mocked(listDocumentUploadsForDocuments).mockResolvedValue([{ documentId: "sent-file" }] as never);
  const result = (await loadBatchesEmissionLines(ctx, [{ ...batches[0], productionEmissionsClaimedByRemovalId: "sent" }])).get("ready")!;
  assert(result.status === "ready");
  expect(listDocumentUploadsForDocuments).toHaveBeenCalledWith(ctx, "isometric", ["sent-file", "new-file"]);
  expect(result.lines[0].lineFile).toMatchObject({ locked: false, canReplace: true,
    documents: [{ id: "sent-file", sent: true }, { id: "new-file", sent: false }] });
});

it("keeps both waiting meter readings as detail and uses zero for their contribution", async () => {
  const template = structuredClone(observation);
  const keys = ["initial_readout", "final_readout"];
  template.definition.groups[0].components[0].inputs = keys.map(key => ({ key, type: "monitored", quantityKind: "energy" }));
  template.enrichment.electricity = Object.fromEntries(keys.map(key => [key, { unit: "kWh" }]));
  template.lineSources.electricity.entryPolicy = "single";
  const values = keys.map((inputKey, index) => ({ inputKey, unit: "kWh", magnitude: String(index + 1) }));
  const entry = { id: "meter", creditBatchId: "ready", observationId: template.id, componentId: "electricity", kind: "value", values, documentCount: 1 };
  vi.mocked(getLatestTemplateObservations).mockResolvedValue([template] as never);
  vi.mocked(listEmissionEntriesForBatches).mockResolvedValue([entry] as never);
  vi.mocked(loadBatchEmissionEntryCarry).mockResolvedValue([{ ...entry, waitingAfterClaim: true }] as never);
  const result = (await loadBatchesEmissionLines(ctx, [batches[0]])).get("ready")!;
  assert(result.status === "ready");
  const zero = { magnitude: "0", unit: "kWh" };
  expect(result.lines[0]).toMatchObject({ total: zero, entries: [{ total: zero, recordedTotal: null, values }] });
});

it("keeps the local MWh total and the stopped incoming kWh review facts", () => {
  const current = structuredClone(observation);
  current.id = "current";
  current.enrichment.electricity.electricity_use = { unit: "MWh" };
  const previous = new Map([[observation.id, observation], [current.id, current]]);
  const stored = [current, observation].map(obs => ({
    id: obs.id, observationId: obs.id, componentId: "electricity", kind: "value", documentCount: 1,
    values: [{ inputKey: "electricity_use", magnitude: "2", unit: obs === current ? "MWh" : "kWh" }],
  }));
  const [local, incoming] = deriveEmissionEntryFacts(stored as never, current, previous);
  const [line] = buildBatchEmissionLines(current, [local, { ...incoming, carriedFromBatchId: "origin", carriedFromBatchCode: "CB-origin" }], previous, { automaticFigures: {} });
  expect(line.total).toEqual({ magnitude: "2", unit: "MWh" });
  expect(line.entries[1]).toMatchObject({ counts: false, unitMismatch: true, recordedTotal: { unit: "kWh", magnitude: "2" } });
  expect(hasValuesToReview(line)).toBe(true);
  expect(co2eFloorReasons(line).needsReentry).toBe(true);
});

it("loads a removed trip component name only when requested without adding a task line", async () => {
  vi.mocked(getLatestTemplateObservations).mockResolvedValue([{ ...observation, definition: { groups: [] }, lineSources: {} }] as never);
  vi.mocked(loadBatchesEmissionAutomaticFacts).mockResolvedValue({ ready: {
    automaticFigures: {}, sentDeliveryTrips: [{ code: "DL-1", componentId: "retired" }],
  }, sibling: { automaticFigures: {}, sentDeliveryTrips: [] } });
  vi.mocked(getLatestObservedComponentNames).mockResolvedValue(new Map([["retired", "Truck transport"]]));
  const bulk = await loadBatchesEmissionLines(ctx, [batches[0], { ...batches[0], id: "sibling" }], { comments: true });
  expect(getLatestObservedComponentNames).not.toHaveBeenCalled();
  expect(bulk.get("ready")).toMatchObject({ status: "ready", lines: [], displacedTripGaps: [{ tripCount: 1,
    fact: "Delivery DL-1's trip was sent to Isometric on a delivery transport component, which the Removal template no longer has.",
  }] });
  expect(bulk.get("sibling")).toEqual({ status: "ready", lines: [], storedEntries: [] });
  const results = await loadBatchesEmissionLines(ctx, [batches[0]], { componentNames: "historical" });
  const result = results.get("ready");
  expect(getLatestObservedComponentNames).toHaveBeenCalledExactlyOnceWith(ctx, "isometric", "template", ["retired"]);
  expect(result).toMatchObject({ status: "ready", lines: [], displacedTripGaps: [{ componentId: "retired", tripCount: 1, eligible: false,
    fact: "Delivery DL-1's trip was sent to Isometric on Truck transport, which the Removal template no longer has.",
    instruction: "Add Truck transport back to the template in Isometric, or ask Isometric support.",
    href: removalTemplatesSettingsHref("facility"),
  }] });
});

it("marks a retained delivery line whose sent trips the preview leaves out", async () => {
  const owner = { automaticSource: "delivery-transport", scope: "operating", entryPolicy: "additive", origin: "reviewed", vehicleTypes: ["truck"] } as const;
  // The component is still in the template but cannot take deliveries any more: its monitored input is gone.
  const truck = { id: "truck", displayName: "Truck transport", description: null, blueprintKey: "mass_distance_based_ci_emissions",
    inputs: [{ key: "new_mass_distance", type: "monitored" as const, quantityKind: "mass_distance" as const }] };
  vi.mocked(getLatestTemplateObservations).mockResolvedValue([{ ...observation, enrichment: {},
    definition: { groups: [{ id: "transport", key: "biochar-transport", displayName: "Transport", description: "", components: [truck] }] },
    lineSources: { truck: owner } }] as never);
  vi.mocked(loadBatchesEmissionAutomaticFacts).mockResolvedValue({ ready: {
    automaticFigures: {}, sentDeliveryTrips: [{ code: "DL-1", componentId: "truck" }],
  } });
  const result = (await loadBatchesEmissionLines(ctx, [batches[0]])).get("ready");
  expect(result).toMatchObject({ status: "ready", displacedTripGaps: [{ componentId: "truck", eligible: false }] });
  const line = result?.status === "ready" ? result.lines.find(item => item.componentId === "truck") : undefined;
  expect(line?.records).toMatchObject({ source: "deliveries", count: 0, displacedTrips: true });
});
