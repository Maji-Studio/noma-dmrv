import { loadComponentFileReservations } from "@/data-access/component-file-reservations";
vi.mock("@/data-access/component-file-reservations", () => ({ loadComponentFileReservations: vi.fn() }));
vi.mock("@/data-access/component-file-corrections", () => ({ registryMissingComponentFileRemovalIds: vi.fn(async () => new Set<string>()) }));
import { listEmissionLineFilesForBatches } from "@/data-access/emission-line-files";
import { removalEntryOwner } from "@/lib/certification/removal-emission-contributions";
import { loadFacilityEmissionEntryCarry } from "@/data-access/emission-entry-carry";
import { loadRemovalEntryCorrection } from "./removal-correction-core";
import { buildRemovalCorrection, deriveEntryCorrection, correctionForRemoval } from "@/lib/certification/removal-entry-correction";
import { listEmissionEntryDraftContenders, listEmissionEntryAvailableApplications, loadEmissionEntryReservations } from "@/data-access/emission-entry-contenders";
import { beforeEach, expect, it, vi } from "vitest";
import { makeTestOrgContext } from "../../../tests/helpers/test-org";
import { normalizeTemplateDefinition } from "@/lib/isometric/template-observations";
import { loadBatchEmissionContext } from "./batch-emission-context";
import { collectObservedMemberEntries } from "./removal-entry-snapshot";
import { resolveRemovalTemplate } from "./resolve-removal-template";
import { toBatchHealthFacts } from "@/lib/certification/batch-health-facts";
import { deriveBatchHealth } from "@/lib/certification/batch-health";
import type { FacilityCertifierFacts } from "./facility-certifier-facts";
import type { RemovalCertifyContext } from "./certify-context-types";
import { loadBatchEmissionEntryFacts } from "@/data-access/emission-entry-facts";
import { loadBatchesEmissionAutomaticFacts } from "@/data-access/batch-emission-automatic-figures";
import { listEmissionEntries, listEmissionEntriesForBatches } from "@/data-access/emission-entries";
import { getTemplateObservationById, getTemplateObservationsByIds } from "@/data-access/removal-template-observations";
import { loadCreditBatchRollups } from "@/data-access/credit-batch-accounting";
import { requireOrgFacility } from "@/data-access/utils";
import { buildRemovalRequirementsChecklist, deriveRemovalReadiness } from "@/lib/certification/readiness";
import { resolveTemplateInputs } from "./removal-template-inputs";
import { deriveEmissionEntryFacts } from "@/lib/certification/emission-entry-facts";

vi.mock("@/data-access/emission-entry-carry", () => ({ loadFacilityEmissionEntryCarry: vi.fn() }));
vi.mock("./removal-correction-core", () => ({ loadRemovalEntryCorrection: vi.fn() }));
vi.mock("@/data-access/emission-entry-contenders", () => ({ listEmissionEntryDraftContenders: vi.fn(), listEmissionEntryAvailableApplications: vi.fn(), loadEmissionEntryReservations: vi.fn() }));
vi.mock("@/data-access/emission-entries", () => ({ listEmissionEntries: vi.fn(), listEmissionEntriesForBatches: vi.fn() }));
vi.mock("@/data-access/removal-template-observations", () => ({ getTemplateObservationById: vi.fn(), getTemplateObservationsByIds: vi.fn() }));
vi.mock("@/data-access/batch-emission-automatic-figures", () => ({ loadBatchesEmissionAutomaticFacts: vi.fn() }));
vi.mock("@/data-access/credit-batch-accounting", () => ({ loadCreditBatchRollups: vi.fn() }));
vi.mock("@/data-access/utils", () => ({ requireOrgScope: vi.fn(), requireOrgFacility: vi.fn() }));
const template = {
  id: "template", display_name: "Template", groups: [{ id: "g", key: "pyrolysis", components: [{
    id: "line", display_name: "Lab electricity EU", blueprint_key: "grid_electricity_use",
    inputs: [{ input_key: "electricity_use", type: "monitored", quantity_kind: "energy" }],
  }] }],
} as unknown as NonNullable<FacilityCertifierFacts["currentTemplate"]>;
const observation = { id: "current", externalTemplateId: template.id, definition: normalizeTemplateDefinition(template),
  enrichment: { line: { electricity_use: { unit: "kWh" } } },
  lineSources: { line: { scope: "operating", entryPolicy: "additive", origin: "reviewed" } } };
const facilityFacts = { facilityTimezone: "UTC", templatesById: { template: { template, observation,
  lineSourceProblems: [], enrichmentProblems: [], blueprintsForTemplate: [], unresolvedBlueprintKeys: [],
  unbindableTemplateInputs: [], requiredTransportCategories: [],
} } } as unknown as FacilityCertifierFacts;
type StoredEntry = Awaited<ReturnType<typeof listEmissionEntriesForBatches>>[number];
function storedEntry(creditBatchId: string, overrides: Partial<StoredEntry> = {}): StoredEntry {
  return { id: `entry-${creditBatchId}`, occurredOn: "2026-01-01", evidenceDocumentIds: ["file"], creditBatchId, componentId: "line", kind: "value", documentCount: 1, observationId: "current",
    values: [{ inputKey: "electricity_use", magnitude: "1", unit: "kWh" }], ...overrides } as StoredEntry;
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(loadComponentFileReservations).mockResolvedValue([]);
  vi.mocked(listEmissionLineFilesForBatches).mockResolvedValue([]);
  vi.mocked(loadFacilityEmissionEntryCarry).mockResolvedValue({ entries: [], contenders: [], ownContenders: [], batches: [] });
  vi.mocked(listEmissionEntryAvailableApplications).mockResolvedValue([]);
  vi.mocked(loadEmissionEntryReservations).mockResolvedValue([]);
  vi.mocked(listEmissionEntryDraftContenders).mockResolvedValue([{ contenderKind: "draft", removalId: "removal", createdAt: "2026-01-01",
    creditBatchIds: ["one", "two", "three", "readable", "missing", "zero"], window: { start: "2026-01-01", end: "2026-02-01" } }]);
  vi.mocked(listEmissionEntriesForBatches).mockResolvedValue([]);
  vi.mocked(getTemplateObservationsByIds).mockResolvedValue([]);
  vi.mocked(loadCreditBatchRollups).mockImplementation(async (_ctx, ids) => Object.fromEntries(
    ids.map(id => [id, { batch: { facilityId: "facility" } }]),
  ) as never);
  vi.mocked(loadBatchesEmissionAutomaticFacts).mockImplementation(async (_ctx, ids) => Object.fromEntries(
    ids.map(id => [id, { automaticFigures: {} }]),
  ));
});

it("loads three batches once per bulk loader and matches the per-batch entry facts", async () => {
  const ctx = makeTestOrgContext();
  const facts = structuredClone(facilityFacts);
  const other = { ...observation, id: "other-current", externalTemplateId: "other-template" };
  facts.templatesById["other-template"] = { ...facts.templatesById.template!, observation: other as never };
  const batches = [
    { id: "one", removalTemplateId: "template" },
    { id: "two", removalTemplateId: "other-template" },
    { id: "three", removalTemplateId: "template" },
  ];
  const previous = { ...observation, id: "previous" };
  const observations = [observation, other, previous];
  const stored = [
    storedEntry("one", { observationId: "previous" }),
    storedEntry("two", { observationId: "other-current", documentCount: 0 }),
    storedEntry("one"),
    storedEntry("two", { observationId: "previous" }),
    storedEntry("three", { observationId: "missing" }),
  ];
  const automatic = {
    one: { automaticFigures: { "run-electricity": { magnitude: "3", unit: "kWh" } } },
    two: { automaticFigures: { "run-electricity": { magnitude: "7", unit: "kWh" } } },
    three: { automaticFigures: { "delivery-transport": null } },
  } satisfies Awaited<ReturnType<typeof loadBatchesEmissionAutomaticFacts>>;
  vi.mocked(listEmissionEntries).mockImplementation(async (_ctx, id) => stored.filter(entry => entry.creditBatchId === id));
  vi.mocked(getTemplateObservationById).mockImplementation(async (_ctx, id) =>
    (observations.find(item => item.id === id) ?? null) as never,
  );
  const expected = Object.fromEntries(await Promise.all(batches.map(async (batch) => [batch.id, {
    ...await loadBatchEmissionEntryFacts(ctx, batch.id, facts.templatesById[batch.removalTemplateId]!.observation!),
    automaticFigures: automatic[batch.id as keyof typeof automatic].automaticFigures,
  }])));
  vi.clearAllMocks();
  vi.mocked(listEmissionEntriesForBatches).mockResolvedValue(stored);
  vi.mocked(getTemplateObservationsByIds).mockResolvedValue([previous] as never);
  vi.mocked(loadBatchesEmissionAutomaticFacts).mockResolvedValue(automatic);

  const { batchFacts: result } = await loadBatchEmissionContext(ctx, "facility", batches, facts);

  expect(result).toMatchObject(expected);
  expect(result.one.entriesWithoutRemoval).toEqual([]);
  const ids = batches.map(batch => batch.id);
  expect(listEmissionEntriesForBatches).toHaveBeenCalledExactlyOnceWith(ctx, ids);
  expect(getTemplateObservationsByIds).toHaveBeenCalledExactlyOnceWith(ctx, ["previous", "missing"]);
  expect(loadBatchesEmissionAutomaticFacts).toHaveBeenCalledExactlyOnceWith(ctx, ids, { removalId: null, applicationIdsByBatch: Object.fromEntries(ids.map(id => [id, []])), sourcesByBatch: Object.fromEntries(ids.map(id => [id, observation.lineSources])) });
  expect(loadCreditBatchRollups).toHaveBeenCalledExactlyOnceWith(ctx, ids);
  expect(requireOrgFacility).toHaveBeenCalledExactlyOnceWith(ctx, "facility");
  expect(listEmissionEntries).not.toHaveBeenCalled();
  expect(getTemplateObservationById).not.toHaveBeenCalled();
  expect(result.one.previousObservations.has("other-current")).toBe(false);
  expect(result.three.previousObservations.get("missing")).toBeNull();
});

it("records competing reservation liveness on the observed member entries", async () => {
  const currentAttempt = "current-attempt";
  vi.mocked(listEmissionEntriesForBatches).mockResolvedValue([
    storedEntry("one", { id: "held", heldForRemovalId: "previous-removal", sendReservedBySubmissionId: null }),
    storedEntry("one", { id: "owned", sendReservedBySubmissionId: currentAttempt }),
    storedEntry("one", { id: "live", sendReservedBySubmissionId: "live-attempt" }),
    storedEntry("one", { id: "expired", sendReservedBySubmissionId: "expired-attempt" }),
  ]);
  vi.mocked(loadEmissionEntryReservations).mockResolvedValue([
    { submissionId: currentAttempt, removalId: "removal", status: "draft", lockedAt: new Date(), metadata: null },
    { submissionId: "live-attempt", removalId: "other-removal", status: "draft", lockedAt: new Date(), metadata: null },
    { submissionId: "expired-attempt", removalId: "other-removal", status: "draft", lockedAt: new Date(0), metadata: null },
  ]);
  const { batchFacts } = await loadBatchEmissionContext(makeTestOrgContext(), "facility",
    [{ id: "one", removalTemplateId: "template" }], facilityFacts,
    { claimedAttempt: { removalId: "removal", submissionId: currentAttempt } });

  expect(collectObservedMemberEntries(batchFacts)).toMatchObject([
    { entryId: "held", heldForRemovalId: "previous-removal", reservationLive: null },
    { entryId: "owned", reservationLive: null },
    { entryId: "live", reservationLive: true },
    { entryId: "expired", reservationLive: false },
  ]);
});

it("only loads batches with a readable observation, including batches without entries", async () => {
  const ctx = makeTestOrgContext();
  const batches = [
    { id: "readable", removalTemplateId: "template" },
    { id: "unpinned", removalTemplateId: null },
    { id: "unreadable", removalTemplateId: "missing-template" },
  ];
  expect((await loadBatchEmissionContext(ctx, "facility", batches, facilityFacts)).batchFacts).toMatchObject({
    readable: { entries: [], previousObservations: new Map(), automaticFigures: {} },
  });
  expect(listEmissionEntriesForBatches).toHaveBeenCalledExactlyOnceWith(ctx, ["readable"]);
  expect(loadBatchesEmissionAutomaticFacts).toHaveBeenCalledExactlyOnceWith(ctx, ["readable"], { removalId: null, applicationIdsByBatch: { readable: [] }, sourcesByBatch: { readable: observation.lineSources } });
  expect(loadCreditBatchRollups).toHaveBeenCalledExactlyOnceWith(ctx, ["readable"]);
  vi.clearAllMocks();
  expect(await loadBatchEmissionContext(ctx, "facility", batches.slice(1), facilityFacts)).toEqual({ batchFacts: {} });
  expect(listEmissionEntriesForBatches).not.toHaveBeenCalled();
  expect(getTemplateObservationsByIds).not.toHaveBeenCalled();
  expect(loadBatchesEmissionAutomaticFacts).not.toHaveBeenCalled();
  expect(loadCreditBatchRollups).not.toHaveBeenCalled();
  expect(requireOrgFacility).not.toHaveBeenCalled();
});

it.each(["other-facility", null])("rejects a foreign or missing batch before loading emissions (%s)", async (facilityId) => {
  vi.mocked(loadCreditBatchRollups).mockResolvedValue(facilityId
    ? { one: { batch: { facilityId } } } as never : {});
  await expect(loadBatchEmissionContext(makeTestOrgContext(), "facility", [
    { id: "one", removalTemplateId: "template" },
  ], facilityFacts)).rejects.toThrow("Credit batch was not found.");
  expect(listEmissionEntriesForBatches).not.toHaveBeenCalled();
  expect(getTemplateObservationsByIds).not.toHaveBeenCalled();
  expect(loadBatchesEmissionAutomaticFacts).not.toHaveBeenCalled();
});

it("keeps the organization/facility guard before loading batch facts", async () => {
  vi.mocked(requireOrgFacility).mockRejectedValue(new Error("Facility not found in this organization"));
  await expect(loadBatchEmissionContext(makeTestOrgContext(), "facility", [
    { id: "one", removalTemplateId: "template" },
  ], facilityFacts)).rejects.toThrow("Facility not found in this organization");
  expect(loadCreditBatchRollups).not.toHaveBeenCalled();
  expect(listEmissionEntriesForBatches).not.toHaveBeenCalled();
  expect(loadBatchesEmissionAutomaticFacts).not.toHaveBeenCalled();
});

it.each([false, true])("health uses stored entries for each batch (grouped=%s)", async (grouped) => {
  const batches = ["one", ...(grouped ? ["two"] : [])].map(id => ({ id, removalTemplateId: "template" }));
  vi.mocked(listEmissionEntriesForBatches).mockResolvedValue([storedEntry("one")]);
  const { batchFacts: facts } = await loadBatchEmissionContext(makeTestOrgContext(), "facility", batches, facilityFacts, { loadCorrection: loadRemovalEntryCorrection });
  const resolved = resolveRemovalTemplate(batches, facilityFacts, facts);
  expect(resolved.emissionLinesByBatchId.one[0].state).toBe("filled");
  if (grouped) expect(resolved.emissionLinesByBatchId.two[0].state).toBe("empty");
  expect(listEmissionEntriesForBatches).toHaveBeenCalledTimes(1);
  const context = { ...resolved, memberBatches: batches, requiredTransportCategories: [] } as unknown as RemovalCertifyContext;
  expect(toBatchHealthFacts(context, "one").emissionLines?.[0].state).toBe("filled");
  if (grouped) expect(toBatchHealthFacts(context, "two").emissionLines?.[0].state).toBe("empty");
});
it("names missing-evidence lines, while a Removal-owned zero keeps its source blocker", async () => {
  const batches = ["missing", "zero"].map(id => ({ id, removalTemplateId: "template" }));
  vi.mocked(listEmissionEntriesForBatches).mockResolvedValue([
    storedEntry("missing", { documentCount: 0 }),
    storedEntry("zero", { documentCount: 0, kind: "zero", values: [], confirmedForRemovalId: "removal" }),
  ]);
  const { batchFacts: loaded } = await loadBatchEmissionContext(makeTestOrgContext(), "facility", batches, facilityFacts, { loadCorrection: loadRemovalEntryCorrection });
  const resolved = resolveRemovalTemplate(batches, facilityFacts, loaded);
  const context = { ...resolved, memberBatches: batches, requiredTransportCategories: [], mapping: {},
    hasSubmittableRuns: true, entityReadinessGaps: [], submissionLineageBlockers: [], durabilityConfigurationBlockers: [] } as unknown as RemovalCertifyContext;
  const checks = deriveBatchHealth(toBatchHealthFacts(context, "missing")).checks;
  expect(checks.find(check => check.key === "emissions")).toMatchObject({ status: "unmet", detail: "Add a file for Lab electricity EU." });
  expect(resolved.emissionLinesByBatchId.zero[0].state).toBe("confirmedZero");
  expect(resolved.emissionLinesByBatchId.zero[0].blocker).toMatchObject({ code: "lineHasNoSource" });
});
it("uses batch-wide automatic figures instead of empty placeholders", async () => {
  const facts = structuredClone(facilityFacts);
  facts.templatesById.template!.observation!.lineSources.line.automaticSource = "run-electricity";
  vi.mocked(loadBatchesEmissionAutomaticFacts).mockResolvedValue({ one: { automaticFigures: { "run-electricity": { magnitude: "3", unit: "kWh" } } } });
  vi.mocked(listEmissionLineFilesForBatches).mockResolvedValue([{ anchor: { id: "anchor", componentId: "line", creditBatchId: "one", version: 2 },
    document: { id: "proof", fileName: "proof.pdf", version: 1 } }] as never);
  const batches = [{ id: "one", removalTemplateId: "template" }];
  const { batchFacts: loaded } = await loadBatchEmissionContext(makeTestOrgContext(), "facility", batches, facts);
  expect(resolveRemovalTemplate(batches, facts, loaded).emissionLinesByBatchId.one[0]).toMatchObject({ state: "filled", total: { magnitude: "3", unit: "kWh" } });
});

it("keeps batch emissions unmet until a compatible changed entry is confirmed", async () => {
  const facts = structuredClone(facilityFacts);
  const current = { ...observation, lineSources: { line: { ...observation.lineSources.line, automaticSource: "run-electricity" as const } } };
  facts.templatesById.template!.observation = current as never;
  const previousObservations = new Map([["previous", observation], ["current", current]]);
  const stored = storedEntry("one", { observationId: "previous" });
  const entryFacts = () => deriveEmissionEntryFacts([stored] as never, current as never, previousObservations as never);
  expect(entryFacts()[0]).toMatchObject({ counts: false, canConfirm: true, reason: "Confirm this entry for the changed template component." });
  const batches = [{ id: "one", removalTemplateId: "template" }];
  vi.mocked(listEmissionEntriesForBatches).mockResolvedValue([stored]);
  vi.mocked(getTemplateObservationsByIds).mockResolvedValue([{ ...observation, id: "previous" }] as never);
  const emissionsCheck = async () => {
    const { batchFacts: loaded } = await loadBatchEmissionContext(makeTestOrgContext(), "facility", batches, facts);
    const resolved = resolveRemovalTemplate(batches, facts, loaded);
    const context = { ...resolved, memberBatches: batches, requiredTransportCategories: [], mapping: {},
      hasSubmittableRuns: true, entityReadinessGaps: [], submissionLineageBlockers: [], durabilityConfigurationBlockers: [] } as unknown as RemovalCertifyContext;
    return deriveBatchHealth(toBatchHealthFacts(context, "one")).checks.find(check => check.key === "emissions");
  };
  expect(await emissionsCheck()).toMatchObject({ status: "unmet", detail: "Check the manual entry on Lab electricity EU." });
  stored.observationId = "current";
  expect(await emissionsCheck()).toMatchObject({ status: "met" });
});

it.each([false, true])("keeps removed-entry blockers in Removal readiness (grouped=%s)", async (grouped) => {
  const facts = structuredClone(facilityFacts);
  const live = facts.templatesById.template!;
  live.template.groups = [];
  live.observation = { ...live.observation!, definition: { groups: [] }, lineSources: {}, enrichment: {} };
  const batches = ["one", ...(grouped ? ["two"] : [])].map(id => ({ id, removalTemplateId: "template" }));
  vi.mocked(listEmissionEntriesForBatches).mockResolvedValue([
    storedEntry("one", { observationId: "previous" }), storedEntry("one", { observationId: "previous" }),
  ]);
  vi.mocked(getTemplateObservationsByIds).mockResolvedValue([{ ...observation, id: "previous" }] as never);
  const { batchFacts: loaded } = await loadBatchEmissionContext(makeTestOrgContext(), "facility", batches, facts);
  const resolved = resolveRemovalTemplate(batches, facts, loaded);
  expect(resolved.emissionLines).toHaveLength(1);
  expect(resolved.emissionLinesByBatchId.one[0]).toMatchObject({ displayName: "Lab electricity EU", state: "needsReview",
    total: null, blocker: { code: "lineNeedsReview", fixTarget: "emissions" }, entries: [{ counts: false }, { counts: false }] });
  if (grouped) expect(resolved.emissionLinesByBatchId.two).toEqual([]);
  const readiness = { local: null, lockInFlight: false, hasMapping: true, hasOrgCredentials: true, hasRemovalTemplate: true,
    hasSubmittableRuns: true, requiredTransport: [], feedstockTypeMappingGaps: [], ...resolved,
    emissionLineBlockers: resolved.emissionLines!.flatMap(line => line.blocker ? [line.blocker] : []),
  };
  expect(deriveRemovalReadiness(readiness).state).toBe("blocked");
  expect(buildRemovalRequirementsChecklist(readiness).find(check => check.key === "emissions"))
    .toMatchObject({ status: "unmet", detail: "Enter the values again for the current component." });
  // Retained review lines never become live compilation components.
  expect(resolveTemplateInputs({ template: resolved.removalTemplate!, lineSources: resolved.lineSources,
    emissionLines: resolved.emissionLines, blueprintsByKey: new Map(),
    agg: {} as Parameters<typeof resolveTemplateInputs>[0]["agg"], externalProjectId: "project",
    sourceIds: [], sourceBindingPlan: [], omitProductionComponents: false,
  })).toMatchObject({ monitored: [], fixed: [], datapointBodyByKey: new Map() });
  expect(live.template.groups).toEqual([]);
  expect(live.observation.definition.groups).toEqual([]);
});

it("blocks the batch when an entry is after every draft's application window", async () => {
  vi.mocked(listEmissionEntriesForBatches).mockResolvedValue([storedEntry("one", { occurredOn: "2026-03-01" })]);
  const batches = [{ id: "one", removalTemplateId: "template" }];
  const { batchFacts: loaded } = await loadBatchEmissionContext(makeTestOrgContext(), "facility", batches, facilityFacts, { loadCorrection: loadRemovalEntryCorrection });
  const resolved = resolveRemovalTemplate(batches, facilityFacts, loaded);
  expect(resolved.emissionLinesByBatchId.one[0].blocker).toMatchObject({ code: "entryHasNoRemoval", message: "No Removal can carry this entry yet. Change its date to fit the Removal period, or wait for a later Removal.", fixTarget: "emissions" });
});

it.each(["2026-01-01", "2026-03-01"])("allows an entry before an available application, including before the first draft (%s)", async (occurredOn) => {
  vi.mocked(listEmissionEntryDraftContenders).mockResolvedValue([]);
  vi.mocked(listEmissionEntriesForBatches).mockResolvedValue([storedEntry("one", { occurredOn })]);
  vi.mocked(listEmissionEntryAvailableApplications).mockResolvedValue([{ creditBatchId: "one", applicationDate: new Date("2026-04-01") }]);
  const { batchFacts: loaded } = await loadBatchEmissionContext(makeTestOrgContext(), "facility", [{ id: "one", removalTemplateId: "template" }], facilityFacts);
  expect(loaded.one.entriesWithoutRemoval).toEqual([]);
});

it("retains production reservation ownership when the batch has no entries", async () => {
  vi.mocked(loadCreditBatchRollups).mockResolvedValue({ one: { batch: {
    facilityId: "facility", productionEmissionsClaimReservedBySubmissionId: "attempt",
  } } } as never);
  const { batchFacts: result } = await loadBatchEmissionContext(makeTestOrgContext(), "facility", [{ id: "one", removalTemplateId: "template" }], facilityFacts);
  expect(result.one.productionReservationSubmissionId).toBe("attempt");
  expect(result.one.entries).toEqual([]);
});

it.each([false, true])("reuses one correction read for all member batches and the hub (changed=%s)", async (changed) => {
  const ctx = makeTestOrgContext();
  const batches = ["one", "two", "unrelated"].map((id) => ({ id, removalTemplateId: "template" }));
  const contender = { contenderKind: "correction" as const, removalId: "returned", createdAt: "2026-01-01",
    creditBatchIds: ["one", "two"], window: { start: "2026-01-01", end: "2026-02-01" } };
  vi.mocked(listEmissionEntryDraftContenders).mockResolvedValue([contender]);
  const previous = [{ componentId: "line", inputKey: "electricity_use", entries: [
    { entryId: "entry", creditBatchId: "one", contentRevision: 1, kind: "value" as const,
      value: { magnitude: "1", unit: "kWh" }, evidenceDocumentIds: ["file"] },
  ] }];
  const state = deriveEntryCorrection(true, previous, changed ? [] : previous);
  const correction = buildRemovalCorrection({ removalId: "returned", removalCode: "RM-001", state,
    statement: { id: "statement", status: "DRAFT", reportingPeriodStartOn: null, reportingPeriodEndOn: "2026-03-31" },
    batches: [{ id: "one", code: "CB-001" }, { id: "two", code: "CB-002" }],
    components: [{ id: "line", displayName: "Electricity" }],
  });
  vi.mocked(loadRemovalEntryCorrection).mockResolvedValue({ ...state, removalId: "returned", removalCode: "RM-001", correction });
  const { batchFacts: loaded } = await loadBatchEmissionContext(ctx, "facility", batches, facilityFacts, { loadCorrection: loadRemovalEntryCorrection });
  expect(loadRemovalEntryCorrection).toHaveBeenCalledExactlyOnceWith(ctx, "returned", { contenders: [contender], batchIds: batches.map(batch => batch.id), claimedAttempt: undefined });
  expect(loaded.one.corrections?.[0].correction).toEqual(correction);
  expect(loaded.two.corrections?.[0].correction).toEqual({ ...correction, changed: [] });
  expect(loaded.unrelated.corrections).toBeUndefined();
  const context = { memberBatches: batches, requiredTransportCategories: [],
    entryCorrectionsByBatchId: Object.fromEntries(Object.entries(loaded).map(([id, batch]) => [id, batch.corrections ?? []])),
  } as unknown as RemovalCertifyContext;
  for (const id of ["one", "two"]) {
    const health = deriveBatchHealth(toBatchHealthFacts(context, id));
    expect(health.removalCorrections).toEqual([loaded[id].corrections![0].correction]);
    expect(health.advisories).toEqual([{ removalId: "returned", removalCode: "RM-001", fixTarget: "removal",
      message: changed ? "Resubmit needed: 1 component changed since this Removal was sent." : "Returned by Isometric" }]);
  }
  const states = Object.values(context.entryCorrectionsByBatchId!).flat();
  expect(correctionForRemoval("returned", states)).toEqual(correction);
  expect(correctionForRemoval("unrelated", states)).toBeUndefined();
  expect(correctionForRemoval("returned", [{ ...state, correction: { ...correction, windowOpen: false } }])).toBeUndefined();
});


it("shares one carry discovery across concurrent batch contexts within a request", async () => {
  const ctx = makeTestOrgContext();
  const cache = new Map<string, ReturnType<typeof loadFacilityEmissionEntryCarry>>();
  await Promise.all(["one", "two"].map(id => loadBatchEmissionContext(ctx, "facility", [{ id, removalTemplateId: "template" }],
    facilityFacts, { carryReads: cache, loadCorrection: loadRemovalEntryCorrection })));
  expect(loadFacilityEmissionEntryCarry).toHaveBeenCalledTimes(1);
  await loadBatchEmissionContext(ctx, "facility", [{ id: "one", removalTemplateId: "template" }], facilityFacts);
  expect(loadFacilityEmissionEntryCarry).toHaveBeenCalledTimes(2);
});


it("shares discovery across different Removals but reads each Removal's retained owners separately", async () => {
  const ctx = makeTestOrgContext();
  const cache = new Map<string, ReturnType<typeof loadFacilityEmissionEntryCarry>>();
  const waiting = { ...deriveEmissionEntryFacts([storedEntry("origin")], observation as never, new Map())[0],
    waitingAfterClaim: false, ownerRemovalId: null, reservedByRemovalId: null, reservationKnownInactive: true,
    carry: { receiver: null, waitingReason: "noDraft" as const }, reportedIn: null, revisionOf: null,
    earlierRemovalCode: undefined, creditBatchCode: "CB-origin", entryObservation: observation as never };
  vi.mocked(loadFacilityEmissionEntryCarry).mockImplementation(async (_ctx, _facility, _executor, _claim, _scope, ownedOnly) =>
    ({ entries: ownedOnly ? [] : [waiting], contenders: [], ownContenders: [], batches: [] }));
  const removalIds = ["first", "second", "third"];
  const loaded = await Promise.all(removalIds.map(ownedRemovalId => loadBatchEmissionContext(ctx, "facility",
    [{ id: "one", removalTemplateId: "template" }], facilityFacts, { carryReads: cache, ownedRemovalId })));
  for (const removalId of removalIds) expect(loadBatchesEmissionAutomaticFacts).toHaveBeenCalledWith(ctx, ["one"], { removalId, applicationIdsByBatch: { one: [] }, sourcesByBatch: { one: observation.lineSources } });
  const calls = vi.mocked(loadFacilityEmissionEntryCarry).mock.calls;
  expect(calls.filter(call => !call[5])).toHaveLength(1);
  expect(calls.filter(call => call[5]).map(call => call[4]?.ownedRemovalId).sort()).toEqual([...removalIds].sort());
  for (const facts of loaded) {
    expect(facts.carryContext?.entries).toEqual([waiting]);
    expect(facts.batchFacts.one).not.toHaveProperty("carryContext");
  }
});

it("does not recurse into the comparison when correction projections are suppressed", async () => {
  const contender = { contenderKind: "correction" as const, removalId: "returned", createdAt: "2026-01-01",
    creditBatchIds: ["one"], window: { start: "2026-01-01", end: "2026-02-01" } };
  vi.mocked(listEmissionEntryDraftContenders).mockResolvedValue([contender]);
  const { batchFacts: loaded } = await loadBatchEmissionContext(makeTestOrgContext(), "facility", [{ id: "one", removalTemplateId: "template" }], facilityFacts, {});
  expect(loadRemovalEntryCorrection).not.toHaveBeenCalled();
  expect(loaded.one.corrections).toBeUndefined();
});

it("reuses supplied correction contenders without refreshing their registry window", async () => {
  const contenders = [{ contenderKind: "correction" as const, removalId: "returned", createdAt: "2026-01-01",
    creditBatchIds: ["one"], window: { start: "2026-01-01", end: "2026-02-01" } }];
  const result = await loadBatchEmissionContext(makeTestOrgContext(), "facility", [{ id: "one", removalTemplateId: "template" }], facilityFacts, { coveredContenders: { contenders, batchIds: ["one"] } });
  expect(listEmissionEntryDraftContenders).not.toHaveBeenCalled();
  expect(result.batchFacts.one.contenders).toBe(contenders);
});

it("refreshes an A-only contender set for a Removal covering A+B, retaining B's earlier winner", async () => {
  const returned = { contenderKind: "correction" as const, removalId: "R", createdAt: "2026-01-01",
    creditBatchIds: ["one", "two"], window: { start: "2026-01-01", end: "2026-03-01" } };
  const earlier = { ...returned, removalId: "R2", creditBatchIds: ["two"], window: { start: "2026-01-01", end: "2026-02-01" } };
  vi.mocked(listEmissionEntryDraftContenders).mockResolvedValue([returned, earlier]);
  const batches = ["one", "two"].map(id => ({ id, removalTemplateId: "template" }));
  const advisory = await loadBatchEmissionContext(makeTestOrgContext(), "facility", batches, facilityFacts,
    { coveredContenders: { contenders: [returned], batchIds: ["one"] } });
  const guard = await loadBatchEmissionContext(makeTestOrgContext(), "facility", batches, facilityFacts);
  expect(listEmissionEntryDraftContenders).toHaveBeenCalledTimes(2);
  expect(advisory.batchFacts.two.contenders).toEqual(guard.batchFacts.two.contenders);
  expect(advisory.batchFacts.two.contenders).toContainEqual(earlier);
  const entry = { creditBatchId: "two", occurredOn: "2026-01-15", kind: "value" } as never;
  expect(removalEntryOwner(entry, advisory.batchFacts.two.contenders!)).toBe("R2");
  expect(removalEntryOwner(entry, guard.batchFacts.two.contenders!)).toBe("R2");
});

vi.mock("@/data-access/emission-line-files", () => ({ listEmissionLineFilesForBatches: vi.fn() }));

it.each(["claimed", "reserved", "unclaimed"])("loads the batch proof lock and preserves readiness (%s)", async kind => {
  const facts = structuredClone(facilityFacts);
  const contract = facts.templatesById.template!.observation!.lineSources.line;
  contract.automaticSource = "run-electricity";
  contract.filePolicy = "lineFile";
  const batches = [{ id: "one", removalTemplateId: "template" }];
  vi.mocked(loadCreditBatchRollups).mockResolvedValue({ one: { batch: {
    facilityId: "facility", productionEmissionsClaimedByRemovalId: kind === "claimed" ? "sent" : null,
    productionEmissionsClaimReservedBySubmissionId: kind === "reserved" ? "submission" : null,
  } } } as never);
  vi.mocked(loadBatchesEmissionAutomaticFacts).mockResolvedValue({ one: { automaticFigures: {
    "run-electricity": { magnitude: "5", unit: "kWh" },
  } } });
  const { batchFacts } = await loadBatchEmissionContext(makeTestOrgContext(), "facility", batches, facts);
  expect(batchFacts.one.recordsFileLocked).toBe(kind !== "unclaimed");
  const resolved = resolveRemovalTemplate(batches, facts, batchFacts);
  expect(resolved.emissionLinesByBatchId.one[0].blocker?.code).toBe(kind === "unclaimed" ? "lineMissingEvidence" : undefined);
  const context = { ...resolved, memberBatches: batches, requiredTransportCategories: [], mapping: {},
    hasSubmittableRuns: true, entityReadinessGaps: [], submissionLineageBlockers: [], durabilityConfigurationBlockers: [],
  } as unknown as RemovalCertifyContext;
  const health = deriveBatchHealth(toBatchHealthFacts(context, "one"));
  expect(health.checks.find(check => check.key === "emissions")?.status).toBe(kind === "unclaimed" ? "unmet" : "met");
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
    creditBatchIds: [state === "other-batch" ? "another-batch" : "one"], window: { start: "2026-01-01", end: "2026-02-01" },
  }]);
  const facts = structuredClone(facilityFacts);
  Object.assign(facts.templatesById.template!.observation!.lineSources.line, { automaticSource: "run-electricity", filePolicy: "lineFile" });
  vi.mocked(loadCreditBatchRollups).mockResolvedValue({ one: { batch: { facilityId: "facility",
    productionEmissionsClaimedByRemovalId: claimed ? "sent" : null,
    productionEmissionsClaimReservedBySubmissionId: reserved ? "submission" : null,
  } } } as never);
  vi.mocked(loadBatchesEmissionAutomaticFacts).mockResolvedValue({ one: { automaticFigures: { "run-electricity": { magnitude: "5", unit: "kWh" } } } });
  const batches = [{ id: "one", removalTemplateId: "template" }];
  const { batchFacts } = await loadBatchEmissionContext(makeTestOrgContext(), "facility", batches, facts);
  expect(batchFacts.one.recordsFileLocked).toBe(locked);
  expect(resolveRemovalTemplate(batches, facts, batchFacts).emissionLinesByBatchId.one[0].blocker?.code)
    .toBe(locked ? undefined : "lineMissingEvidence");
});

it("keeps the unmapped delivery gap on the Removal review", async () => {
  const facts = structuredClone(facilityFacts);
  const current = facts.templatesById.template!;
  const group = current.template.groups[0];
  group.key = "biochar-transport";
  Object.assign(group.components[0], { blueprint_key: "mass_distance_based_ci_emissions",
    inputs: [{ input_key: "mass_distance", type: "monitored", quantity_kind: "mass_distance" }] });
  current.observation!.definition = normalizeTemplateDefinition(current.template);
  current.observation!.lineSources.line = { scope: "operating", entryPolicy: "additive", origin: "reviewed",
    automaticSource: "delivery-transport", vehicleTypes: ["truck"] };
  vi.mocked(loadBatchesEmissionAutomaticFacts).mockResolvedValue({ one: { automaticFigures: {}, unownedDeliveryCounts: { missingVehicle: 0, unmappedType: 1 },
    deliveryComponentFigures: { '["truck"]': { count: 0, magnitude: "0" } } } });
  const batches = [{ id: "one", removalTemplateId: "template", applicationIds: ["applied"] }];
  const { batchFacts } = await loadBatchEmissionContext(makeTestOrgContext(), "facility", batches, facts);
  expect(loadBatchesEmissionAutomaticFacts).toHaveBeenCalledWith(expect.anything(), ["one"], expect.objectContaining({ applicationIdsByBatch: { one: ["applied"] } }));
  expect(resolveRemovalTemplate(batches, facts, batchFacts).emissionLines).toMatchObject([{
    state: "empty", automaticFigure: null, records: { count: 0, unownedDeliveryCounts: { missingVehicle: 0, unmappedType: 1 } },
  }]);
});
