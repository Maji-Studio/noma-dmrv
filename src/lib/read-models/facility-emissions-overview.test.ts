import { listEmissionEntryDraftContenders } from "@/data-access/emission-entry-contenders";
vi.mock("@/data-access/emission-entry-contenders", () => ({ listEmissionEntryDraftContenders: vi.fn() }));
import { loadComponentFileReservations } from "@/data-access/component-file-reservations";
vi.mock("@/data-access/component-file-reservations", () => ({ loadComponentFileReservations: vi.fn() }));
import { listEmissionLineFilesForBatches } from "@/data-access/emission-line-files";
import { loadBatchEmissionEntryCarry } from "@/data-access/emission-entry-carry";
vi.mock("@/data-access/emission-entry-carry", () => ({ loadBatchEmissionEntryCarry: vi.fn() }));
import { assert, afterEach, beforeEach, expect, it, vi } from "vitest";
import { makeTestOrgContext } from "../../../tests/helpers/test-org";
import type { EntryObservation } from "@/lib/certification/emission-entry-rules";

vi.mock("@/data-access/facility-emissions-overview", () => ({ loadFacilityEmissionsOverviewScope: vi.fn() }));
vi.mock("@/data-access/emission-line-comments", () => ({ listEmissionLineCommentsForBatches: vi.fn() }));
vi.mock("@/data-access/emission-entries", () => ({ listEmissionEntriesForBatches: vi.fn() }));
vi.mock("@/data-access/removal-template-observations", () => ({ getLatestTemplateObservations: vi.fn(), getTemplateObservationsByIds: vi.fn() }));
vi.mock("@/data-access/batch-emission-automatic-figures", () => ({ loadBatchesEmissionAutomaticFacts: vi.fn() }));
import { loadFacilityEmissionsOverviewScope } from "@/data-access/facility-emissions-overview";
import { listEmissionLineCommentsForBatches } from "@/data-access/emission-line-comments";
import { listEmissionEntriesForBatches } from "@/data-access/emission-entries";
import { getLatestTemplateObservations, getTemplateObservationsByIds } from "@/data-access/removal-template-observations";
import { loadBatchesEmissionAutomaticFacts } from "@/data-access/batch-emission-automatic-figures";
import { loadBatchesEmissionLines } from "./batches-emission-lines";
import { loadFacilityEmissionsOverview } from "./facility-emissions-overview";

import { batchAutomaticFigures } from "@/lib/certification/batch-automatic-figures";
import { sumBatchCo2ePreview } from "@/lib/certification/emission-co2e-preview";

const ctx = makeTestOrgContext();
const observation: EntryObservation & { id: string } = {
  id: "current", externalTemplateId: "template",
  definition: { groups: [{ id: "g", key: "pyrolysis", displayName: "G", description: "", components:
    ["empty", "file", "review", "zero", "recorded", "setup"].map((id) => ({
      id, displayName: id, description: "Description", blueprintKey: "grid_electricity_use",
      inputs: [{ key: "electricity_use", type: "monitored", quantityKind: "energy" }],
    })),
  }] },
  enrichment: Object.fromEntries(["empty", "file", "review", "zero", "recorded", "setup"].map((id) => [id, { electricity_use: { unit: "kWh" } }])),
  lineSources: Object.fromEntries(["empty", "file", "review", "zero", "recorded", "setup"].map((id) => [id, {
    scope: id === "setup" ? "forbidden" : "operating", origin: "reviewed", entryPolicy: id === "setup" ? "none" : "additive",
  }])),
};
const batch = { id: "new", facilityId: "facility", code: "CB-2", startDate: "2026-10-01", endDate: null, removalTemplateId: "template" };
function entry(componentId: string, overrides = {}) {
  return { id: componentId, creditBatchId: "new", componentId, observationId: "current", kind: "value",
    confirmedForRemovalId: null, documentCount: 1, occurredOn: "2026-10-15", createdAt: new Date("2026-11-01T02:00:00Z"),
    values: [{ inputKey: "electricity_use", magnitude: "1", unit: "kWh" }], ...overrides };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(loadComponentFileReservations).mockResolvedValue([]);
  vi.mocked(listEmissionEntryDraftContenders).mockResolvedValue([]);
  vi.mocked(listEmissionLineFilesForBatches).mockResolvedValue([]);
  vi.mocked(loadBatchEmissionEntryCarry).mockResolvedValue([]);
  vi.mocked(listEmissionLineCommentsForBatches).mockResolvedValue([]);
  vi.useFakeTimers();
  // It is still October in Los Angeles, even though UTC has crossed into November.
  vi.setSystemTime(new Date("2026-11-01T03:00:00Z"));
  vi.mocked(loadFacilityEmissionsOverviewScope).mockResolvedValue({ timezone: "America/Los_Angeles", batches: [batch, { ...batch, id: "old", code: "CB-1", startDate: "2026-09-01" }] } as never);
  vi.mocked(getLatestTemplateObservations).mockResolvedValue([observation] as never);
  vi.mocked(getTemplateObservationsByIds).mockResolvedValue([]);
  vi.mocked(loadBatchesEmissionAutomaticFacts).mockResolvedValue({ new: { automaticFigures: {} }, old: { automaticFigures: {} } });
  vi.mocked(listEmissionEntriesForBatches).mockResolvedValue([
    entry("file", { documentCount: 0 }), entry("review", { observationId: "missing" }),
    entry("zero", { kind: "zero", confirmedForRemovalId: "removal", values: [] }), entry("recorded"),
    // Removal-owned zeros affect display state but do not count as operator entries this month.
    entry("empty", { kind: "zero", confirmedForRemovalId: "removal", values: [], occurredOn: "2026-10-16" }),
    entry("recorded", { id: "prior-month", createdAt: new Date("2026-10-01T02:00:00Z") }),
  ] as never);
});

afterEach(() => vi.useRealTimers());

it("derives all six states, facility-month counts and last occurrence with bulk calls", async () => {
  const result = await loadFacilityEmissionsOverview(ctx, "facility");
  expect(result.batches.map((row) => row.creditBatchId)).toEqual(["new", "old"]);
  expect(result.batches[0]).toMatchObject({ templateName: null, entriesThisMonth: 3,
    lastEntryOn: "2026-10-16", lineCounts: { total: 6, open: 3, fileMissing: 1, needsReview: 1,
      notRecorded: 0, needsSetup: 1, recorded: 3 } });
  expect(result.batches[1]).toMatchObject({ entriesThisMonth: 0, lastEntryOn: null,
    lineCounts: { total: 6, open: 6, notRecorded: 5, needsSetup: 1 } });
  expect(getLatestTemplateObservations).toHaveBeenCalledExactlyOnceWith(ctx, "isometric", ["template"]);
  expect(getTemplateObservationsByIds).toHaveBeenCalledExactlyOnceWith(ctx, ["missing"]);
  expect(listEmissionEntriesForBatches).toHaveBeenCalledExactlyOnceWith(ctx, ["new", "old"]);
  expect(loadBatchesEmissionAutomaticFacts).toHaveBeenCalledExactlyOnceWith(ctx, ["new", "old"], { useArchivedSubmission: true, templatesByBatch: { new: observation, old: observation } });
  expect(listEmissionLineCommentsForBatches).toHaveBeenCalledExactlyOnceWith(ctx, ["new", "old"]);
});

it.each([
  { state: "handled", applications: 1, enrichmentComplete: true,
    counts: { total: 0, open: 0, recorded: 0, notRecorded: 0, needsReview: 0 } },
  { state: "handled with comment", applications: 1, enrichmentComplete: true, comment: true,
    counts: { total: 1, open: 0, recorded: 1, notRecorded: 0, needsReview: 0 } },
  { state: "empty", applications: 0, enrichmentComplete: true,
    counts: { total: 1, open: 1, recorded: 0, notRecorded: 1, needsReview: 0 } },
  { state: "needsReview", applications: 1, enrichmentComplete: false,
    counts: { total: 1, open: 1, recorded: 0, notRecorded: 0, needsReview: 1 } },
])("counts $state sequestration through the facility overview read model", async ({ applications, enrichmentComplete, counts, comment }) => {
  const storageObservation: EntryObservation & { id: string } = {
    ...observation,
    definition: { groups: [{ id: "storage", key: "co2-stored", displayName: "CO₂ stored", description: "", components: [{
      id: "sequestration", displayName: "Sequestration", description: "",
      blueprintKey: "biochar_sequestration_1000_year_f_durable_max",
      inputs: [{ key: "product_mass", type: "monitored", quantityKind: "mass" }],
    }] }] },
    enrichment: enrichmentComplete ? { sequestration: { product_mass: { unit: "kg" } } } : {},
    lineSources: { sequestration: { scope: "operating", origin: "reviewed", automaticSource: "sequestration", entryPolicy: "none" } },
  };
  vi.mocked(loadFacilityEmissionsOverviewScope).mockResolvedValue({ timezone: "UTC", batches: [batch] } as never);
  vi.mocked(getLatestTemplateObservations).mockResolvedValue([storageObservation] as never);
  vi.mocked(listEmissionEntriesForBatches).mockResolvedValue([]);
  vi.mocked(listEmissionLineCommentsForBatches).mockResolvedValue(comment ? [{
    id: "comment", organizationId: ctx.organizationId, creditBatchId: batch.id,
    componentId: "sequestration", body: "Check this application", version: 1,
    createdAt: new Date(), updatedAt: new Date(), createdBy: ctx.userId, updatedBy: ctx.userId,
  }] : []);
  vi.mocked(loadBatchesEmissionAutomaticFacts).mockResolvedValue({
    new: { automaticFigures: { sequestration: null }, automaticRecordCounts: { sequestration: applications } },
  });
  const result = await loadFacilityEmissionsOverview(ctx, "facility");
  expect(result.batches).toHaveLength(1);
  expect(result.batches[0].lineCounts).toEqual({ ...counts, fileMissing: 0, needsSetup: 0 });
});

it("shows one setup item for an unpinned or unread template without failing other batches", async () => {
  vi.mocked(getLatestTemplateObservations).mockResolvedValue([]);
  const result = await loadFacilityEmissionsOverview(ctx, "facility");
  expect(result.batches[0]).toMatchObject({ entriesThisMonth: 3, lastEntryOn: "2026-10-16",
    lineCounts: { total: 1, open: 1, needsSetup: 1 } });
});

it.each([
  { removalTemplateId: null, total: 0, recorded: 0 },
  { removalTemplateId: "template", total: 6, recorded: 3 },
])("keeps certified batches with template $removalTemplateId visible with history and no open work", async ({ removalTemplateId, total, recorded }) => {
  vi.mocked(loadFacilityEmissionsOverviewScope).mockResolvedValue({ timezone: "America/Los_Angeles", batches: [
    { ...batch, endDate: "2026-10-31", removalTemplateId, certifiedAt: new Date(), productionEmissionsClaimedByRemovalId: null,
      productionEmissionsClaimReservedBySubmissionId: null },
  ] });
  const result = await loadFacilityEmissionsOverview(ctx, "facility");
  expect(result.batches).toMatchObject([{ creditBatchId: batch.id, entriesThisMonth: 3, lastEntryOn: "2026-10-16",
    lineCounts: { total, open: 0, fileMissing: 0, needsReview: 0, notRecorded: 0, needsSetup: 0, recorded } }]);
});

it("authorizes the facility even when there are no batches and avoids other reads", async () => {
  vi.mocked(loadFacilityEmissionsOverviewScope).mockResolvedValue({ timezone: "UTC", batches: [] });
  expect(await loadFacilityEmissionsOverview(ctx, "facility")).toEqual({ batches: [] });
  expect(loadFacilityEmissionsOverviewScope).toHaveBeenCalledWith(ctx, "facility");
  expect(getLatestTemplateObservations).not.toHaveBeenCalled();
  vi.mocked(loadFacilityEmissionsOverviewScope).mockRejectedValue(new Error("Facility not found"));
  await expect(loadFacilityEmissionsOverview(ctx, "foreign")).rejects.toThrow("Facility not found");
});

it("isolates unread and unpinned templates while deriving review lines for a sibling", async () => {
  const result = await loadBatchesEmissionLines(ctx, [
    batch, { ...batch, id: "unread", removalTemplateId: "unread-template" },
    { ...batch, id: "unpinned", removalTemplateId: null },
  ]);
  const ready = result.get("new")!;
  assert(ready.status === "ready");
  expect(ready.lines.filter(line => line.state === "needsReview")).toHaveLength(1);
  expect(result.get("unread")).toEqual({ status: "blocked", blocker: "templateNotFullyRead", storedEntries: [] });
  expect(result.get("unpinned")).toEqual({ status: "blocked", blocker: "unpinnedTemplate", storedEntries: [] });
  expect(getLatestTemplateObservations).toHaveBeenCalledExactlyOnceWith(ctx, "isometric", ["template", "unread-template"]);
  expect(loadBatchesEmissionAutomaticFacts).toHaveBeenCalledExactlyOnceWith(ctx, ["new"], { useArchivedSubmission: true, templatesByBatch: { new: observation } });
});

vi.mock("@/data-access/emission-line-files", () => ({ listEmissionLineFilesForBatches: vi.fn() }));

it("counts missing From records proof per batch through the shared read model", async () => {
  const energy = structuredClone(observation);
  energy.definition.groups[0].components = energy.definition.groups[0].components.filter(component => component.id === "recorded");
  energy.lineSources = { recorded: { scope: "operating", entryPolicy: "additive", origin: "reviewed", automaticSource: "run-electricity", filePolicy: "lineFile" } };
  vi.mocked(getLatestTemplateObservations).mockResolvedValue([energy] as never);
  vi.mocked(listEmissionEntriesForBatches).mockResolvedValue([]);
  vi.mocked(loadBatchesEmissionAutomaticFacts).mockResolvedValue({
    new: { automaticFigures: { "run-electricity": { magnitude: "0.5", unit: "kWh" } } },
    old: { automaticFigures: { "run-electricity": { magnitude: "0.5", unit: "kWh" } } },
  });
  vi.mocked(listEmissionLineFilesForBatches).mockResolvedValue([{ anchor: { id: "anchor", creditBatchId: "new", componentId: "recorded", version: 2 },
    document: { id: "file", fileName: "proof.pdf", version: 1 } }] as never);
  const result = await loadFacilityEmissionsOverview(ctx, "facility");
  expect(result.batches[0].lineCounts).toMatchObject({ recorded: 1, open: 0, fileMissing: 0 });
  expect(result.batches[1].lineCounts).toMatchObject({ recorded: 0, open: 1, fileMissing: 1 });
  expect(listEmissionLineFilesForBatches).toHaveBeenCalledExactlyOnceWith(ctx, ["new", "old"]);
});

it.each(["claimed", "reserved"])("omits the fileMissing count for %s production with no file", async kind => {
  const energy = structuredClone(observation);
  energy.definition.groups[0].components = energy.definition.groups[0].components.filter(component => component.id === "recorded");
  energy.lineSources = { recorded: { scope: "operating", entryPolicy: "additive", origin: "reviewed",
    automaticSource: "run-electricity", filePolicy: "lineFile" } };
  vi.mocked(getLatestTemplateObservations).mockResolvedValue([energy] as never);
  vi.mocked(listEmissionEntriesForBatches).mockResolvedValue([]);
  vi.mocked(loadFacilityEmissionsOverviewScope).mockResolvedValue({ timezone: "UTC", batches: [{ ...batch,
    productionEmissionsClaimedByRemovalId: kind === "claimed" ? "sent" : null,
    productionEmissionsClaimReservedBySubmissionId: kind === "reserved" ? "submission" : null,
  }] } as never);
  vi.mocked(loadBatchesEmissionAutomaticFacts).mockResolvedValue({
    new: { automaticFigures: { "run-electricity": { magnitude: "0.5", unit: "kWh" } } },
  });
  const result = await loadFacilityEmissionsOverview(ctx, "facility");
  expect(result.batches[0].lineCounts).toMatchObject({ recorded: 1, open: 0, fileMissing: 0 });
});

it("leaves held-mass and delivery transport unrecorded on an empty pinned batch", async () => {
  const sources = [
    ["safety-margin", "miscellaneous", "mass_based_ci_emissions", "mass", "mass", "kg"],
    ["biochar-dry-mass", "biochar-transport", "specific_volume_based_emissions", "feedstock_mass", "mass", "kg"],
    ["delivery-transport", "biochar-transport", "mass_distance_based_ci_emissions", "mass_distance", "mass_distance", "tonne * km"],
  ] as const;
  const template: EntryObservation = {
    ...observation,
    definition: { groups: sources.map(([id, key, blueprintKey, inputKey, quantityKind]) => ({
      id, key, displayName: key, description: "", components: [{ id, displayName: id, blueprintKey, description: "",
        inputs: [{ key: inputKey, type: "monitored", quantityKind }] }],
    })) },
    enrichment: Object.fromEntries(sources.map(([id, , , key, , unit]) => [id, { [key]: { unit } }])),
    lineSources: Object.fromEntries(sources.map(([id]) => [id, { scope: "operating", automaticSource: id, entryPolicy: "none", origin: "reviewed" }])),
  };
  vi.mocked(loadFacilityEmissionsOverviewScope).mockResolvedValue({ timezone: "UTC", batches: [batch] } as never);
  vi.mocked(getLatestTemplateObservations).mockResolvedValue([template] as never);
  vi.mocked(listEmissionEntriesForBatches).mockResolvedValue([]);
  vi.mocked(loadBatchesEmissionAutomaticFacts).mockResolvedValue({ new: batchAutomaticFigures([], { feedstock: [], biochar: [], sample: [] }) });
  const result = await loadFacilityEmissionsOverview(ctx, "facility");
  expect(result.batches[0].lineCounts).toMatchObject({ notRecorded: 3, recorded: 0 });
  const detail = (await loadBatchesEmissionLines(ctx, [batch])).get(batch.id)!;
  assert(detail.status === "ready");
  expect(sumBatchCo2ePreview(detail.lines)).toMatchObject({ countedLines: 0, previewedLines: 0 });
});

it.each([
  { documentCount: 0, unit: "kWh", fileMissing: 1, needsReview: 0 },
  { documentCount: 1, unit: "L", fileMissing: 0, needsReview: 1 },
])("keeps carried entry work on the origin with $fileMissing missing file and $needsReview review", async test => {
  const single = structuredClone(observation);
  single.definition.groups[0].components = single.definition.groups[0].components.filter(component => component.id === "file");
  single.lineSources = { file: single.lineSources.file };
  const stored = entry("file", { documentCount: test.documentCount,
    values: [{ inputKey: "electricity_use", magnitude: "120", unit: test.unit }] });
  vi.mocked(getLatestTemplateObservations).mockResolvedValue([single] as never);
  vi.mocked(listEmissionEntriesForBatches).mockResolvedValue([stored] as never);
  vi.mocked(loadBatchEmissionEntryCarry).mockResolvedValue([{ ...stored, creditBatchCode: batch.code,
    entryObservation: single, carryingBatch: { creditBatchId: "old", code: "CB-1" } }] as never);
  const result = await loadFacilityEmissionsOverview(ctx, "facility");
  expect(result.batches[0].lineCounts).toMatchObject({ open: 1, fileMissing: test.fileMissing, needsReview: test.needsReview });
  expect(result.batches[1].lineCounts).toMatchObject({ open: 0, fileMissing: 0, needsReview: 0, recorded: 1 });
});
