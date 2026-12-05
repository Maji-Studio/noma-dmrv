vi.mock("@/data-access/credit-batch-emission-contributors", () => ({ loadBatchEmissionContributors: vi.fn(async () => ({})) }));
vi.mock("@/lib/certification/batch-emission-context", () => ({ loadBatchEmissionContext: vi.fn(async () => ({ batchFacts: {} })) }));
vi.mock("@/data-access/transport-distance-fix-links", () => ({ getTransportDistanceFixLinks: vi.fn(async () => new Map()) }));
import { normalizeTemplateDefinition } from "@/lib/isometric/template-observations";
import { reviewedTemplateSources } from "./helpers/template-line-sources";
import { listPinnedRemovalTemplateIds } from "@/data-access/credit-batch-removal-template";
import { observeRemovalTemplate } from "@/lib/certification/observe-removal-template";
vi.mock("@/data-access/credit-batch-removal-template", () => ({ listPinnedRemovalTemplateIds: vi.fn() }));
vi.mock("@/lib/certification/observe-removal-template", () => ({ observeRemovalTemplate: vi.fn() }));
import { loadBiocharDeliveryTransportLegs } from "@/data-access/biochar-delivery-transport";
import { toRemovalReadinessFacts } from "@/lib/certification/readiness-facts";
import { makeTestOrgContext } from "./helpers/test-org";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as readings from "@/data-access/production-run-readings";
import * as readingImports from "@/data-access/production-run-reading-imports";
import * as readingsActions from "@/fn/production-run-readings";
import * as readingImportActions from "@/fn/production-run-reading-imports";
import * as readingsCsv from "@/lib/production-readings/readings-csv";
import { deriveRemovalReadiness } from "@/lib/certification/readiness";
import { getCertifierProjectByFacility, type CertifierProjectRow } from "@/data-access/certification";
import { hasCertifierCredentials } from "@/data-access/certifier-credentials";
import { getChainOfCustodyData } from "@/data-access/chain-of-custody";
import { loadCreditBatchRollups } from "@/data-access/credit-batch-accounting";
import { getCreditBatchById, getCreditBatchActiveScopeRemovalId } from "@/data-access/credit-batches";
import { listDocumentsForEntityIds } from "@/data-access/documents";
import { getProductionRunsForCertification } from "@/data-access/production-runs";
import { getCreditBatchesWithSamples } from "@/data-access/credit-batch-samples";
import { getTransportLegsWithEvidenceForEntities } from "@/data-access/transport-legs";
import { listComponentBlueprints, listProjects, listGhgEntryTemplates, type IsometricComponentBlueprint, type IsometricProject, type IsometricGhgEntryTemplate } from "@/lib/isometric";
import { loadCertifyContextForCreditBatchForUser } from "@/lib/certification/certify-context-core";
import { mockNormalizedLineageFacts, satisfiedVisualEvidenceDocuments, transportTemplate } from "./fixtures/certify-context";
vi.mock("@/data-access/production-run-readings");
vi.mock("@/data-access/production-run-reading-imports");
vi.mock("@/fn/production-run-readings");
vi.mock("@/fn/production-run-reading-imports");
vi.mock("@/lib/production-readings/readings-csv");

const readingsFunctions = [readings, readingImports, readingsActions,
  readingImportActions, readingsCsv].flatMap((module) => Object.values(module));

vi.mock("@/data-access/facilities", () => ({ getFacilityById: vi.fn(async () => ({ timezone: "UTC" })) }));

vi.mock("@/data-access/credit-batches", () => ({
  getCreditBatchById: vi.fn(),
  getCreditBatchActiveScopeRemovalId: vi.fn(),
}));

vi.mock("@/data-access/certification", () => ({
  getCertifierProjectByFacility: vi.fn(),
}));

vi.mock("@/data-access/certifier-credentials", () => ({
  resolveIsometricClient: vi.fn(async () => ({} as import("@/lib/isometric").IsometricClient)),
  hasCertifierCredentials: vi.fn(),
}));

vi.mock("@/data-access/chain-of-custody", async () => {
  const actual = await vi.importActual<
    typeof import("@/data-access/chain-of-custody")
  >("@/data-access/chain-of-custody");
  return { ...actual, getChainOfCustodyData: vi.fn() };
});

vi.mock("@/data-access/credit-batch-accounting", () => ({
  loadCreditBatchRollups: vi.fn(),
}));

vi.mock("@/data-access/production-runs", () => ({
  getProductionRunsForCertification: vi.fn(),
}));

vi.mock("@/data-access/credit-batch-samples", () => ({
  getCreditBatchesWithSamples: vi.fn(),
}));

vi.mock("@/data-access/documents", () => ({
  listDocumentsForEntityIds: vi.fn(),
}));

vi.mock("@/data-access/biochar-delivery-transport", () => ({
  loadBiocharDeliveryTransportLegs: vi.fn(),
}));

vi.mock("@/data-access/transport-legs", () => ({
  getTransportLegsWithEvidenceForEntities: vi.fn(),
}));

vi.mock("@/lib/isometric", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/isometric")>("@/lib/isometric");
  return {
    ...actual,
    listProjects: vi.fn(),
    listGhgEntryTemplates: vi.fn(),
    listComponentBlueprints: vi.fn(),
  };
});

const mockedGetCreditBatch = vi.mocked(getCreditBatchById);
const mockedGetCreditBatchRemovalId = vi.mocked(
  getCreditBatchActiveScopeRemovalId,
);
const mockedGetMapping = vi.mocked(getCertifierProjectByFacility);
const mockedHasCredentials = vi.mocked(hasCertifierCredentials);
const mockedGetLineage = vi.mocked(getChainOfCustodyData);
const mockedLoadAccounting = vi.mocked(loadCreditBatchRollups);
const mockedGetRuns = vi.mocked(getProductionRunsForCertification);
const mockedGetBatchesWithSamples = vi.mocked(getCreditBatchesWithSamples);
const mockedListDocuments = vi.mocked(listDocumentsForEntityIds);
const mockedGetLegs = vi.mocked(getTransportLegsWithEvidenceForEntities);
const mockedListProjects = vi.mocked(listProjects);
const mockedListTemplates = vi.mocked(listGhgEntryTemplates);
const mockedListBlueprints = vi.mocked(listComponentBlueprints);

const USER_ID = "user-1";
const CREDIT_BATCH_ID = "cb-1";
const FACILITY_ID = "fac-1";
const EXTERNAL_PROJECT_ID = "prj_test";

function mapping(
  overrides: Partial<CertifierProjectRow> = {},
): CertifierProjectRow {
  return {
    id: "cert-proj-1",
    facilityId: FACILITY_ID,
    provider: "isometric",
    externalProjectId: EXTERNAL_PROJECT_ID,
    protocolSlug: "biochar",
    protocolVersion: "1.2",
    removalTemplateId: null,
    webhookSecret: null,
    metadata: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as CertifierProjectRow;
}

function project(id: string): IsometricProject {
  return { id, name: `Project ${id}` } as IsometricProject;
}

function template(
  id: string,
  blueprintKeys: string[] = [],
): IsometricGhgEntryTemplate {
  return {
    id,
    name: `Template ${id}`,
    groups: [
      {
        id: `${id}-group-1`,
        key: `${id}-group-1`,
        name: "Group",
        components: blueprintKeys.map((key, idx) => ({
          id: `${id}-comp-${idx}`,
          blueprint_key: key,
          inputs: [],
        })),
      },
    ],
  } as unknown as IsometricGhgEntryTemplate;
}

function blueprint(key: string): IsometricComponentBlueprint {
  return {
    key,
    display_name: key,
    description: "",
    inputs: [],
  } as unknown as IsometricComponentBlueprint;
}

describe("loadCertifyContextForCreditBatchForUser", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(loadBiocharDeliveryTransportLegs).mockResolvedValue([]);
    mockNormalizedLineageFacts(mockedLoadAccounting, mockedGetCreditBatch, mockedGetLineage);
    const loadRollups = mockedLoadAccounting.getMockImplementation()!;
    mockedLoadAccounting.mockImplementation(async (...args) => {
      const rows = await loadRollups(...args);
      const project = await mockedGetMapping(args[0], FACILITY_ID, "isometric");
      for (const row of Object.values(rows)) row.batch.removalTemplateId = project?.removalTemplateId ?? null;
      return rows;
    });
    vi.mocked(listPinnedRemovalTemplateIds).mockImplementation(async () => {
      const project = await mockedGetMapping(makeTestOrgContext(USER_ID), FACILITY_ID, "isometric");
      return project?.removalTemplateId ? [project.removalTemplateId] : [];
    });
    vi.mocked(observeRemovalTemplate).mockImplementation(async (_ctx, input) => ({
      definition: normalizeTemplateDefinition(input.template), lineSources: reviewedTemplateSources(input.template),
      enrichment: Object.fromEntries(input.template.groups.flatMap((group) => group.components.map((component) => [
        component.id, Object.fromEntries(component.inputs.map((input) => [input.input_key, { unit: "tonne * km" }])),
      ]))),
    }) as never);
    mockedListBlueprints.mockResolvedValue([]);
    mockedHasCredentials.mockResolvedValue(true);
    mockedGetCreditBatchRemovalId.mockResolvedValue(null);
    mockedGetCreditBatch.mockResolvedValue({
      id: CREDIT_BATCH_ID,
      code: "CB-1",
      facilityId: FACILITY_ID,
      productionRunIds: [],
      durabilityOption: "200_year",
    } as unknown as Awaited<ReturnType<typeof getCreditBatchById>>);
    mockedGetLineage.mockResolvedValue(
      undefined as unknown as Awaited<ReturnType<typeof getChainOfCustodyData>>,
    );
    mockedGetRuns.mockResolvedValue([]);
    mockedGetBatchesWithSamples.mockResolvedValue([]);
    mockedListDocuments.mockResolvedValue([]);
    mockedGetLegs.mockResolvedValue([]);
  });

  it("returns the unlinked shape and skips remote calls when no certifier mapping exists", async () => {
    mockedGetMapping.mockResolvedValue(null);

    const result = await loadCertifyContextForCreditBatchForUser(
      makeTestOrgContext(USER_ID),
      CREDIT_BATCH_ID,
    );

    expect(result).toMatchObject({
      facilityId: FACILITY_ID,
      mapping: null,
      project: null,
      removalTemplate: null,
      templateBlockers: [{ code: "unpinnedTemplate" }],
      blueprintsForTemplate: [],
      unbindableTemplateInputs: [],
      unresolvedBlueprintKeys: [],
    });
    expect(mockedListProjects).not.toHaveBeenCalled();
    expect(mockedListTemplates).not.toHaveBeenCalled();
    expect(mockedListBlueprints).not.toHaveBeenCalled();
    expect(mockedGetLegs).not.toHaveBeenCalled();
    expect(mockedGetCreditBatchRemovalId).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: expect.any(String) }),
      CREDIT_BATCH_ID,
    );
  });


  it("routes a member production run with no applications to the application chain", async () => {
    mockedGetCreditBatch.mockResolvedValue({
      id: CREDIT_BATCH_ID,
      code: "CB-1",
      facilityId: FACILITY_ID,
      productionRunIds: ["pr-without-application"],
      durabilityOption: "200_year",
    } as unknown as Awaited<ReturnType<typeof getCreditBatchById>>);
    mockedGetMapping.mockResolvedValue(null);

    const result = await loadCertifyContextForCreditBatchForUser(
      makeTestOrgContext(USER_ID),
      CREDIT_BATCH_ID,
    );

    expect(result.productionReadinessGap).toMatchObject({
      kind: "noApplications",
      detail:
        "Some completed production runs linked to this credit batch have no application. Review the product, delivery, and application chain.",
      fixTarget: "applications",
    });
  });

  // Defensive coverage: membership writes only admit complete runs, so a
  // non-complete member run should not occur; if one ever does (legacy rows,
  // a future membership path), routing must still point at Production Runs.
  it("defensively routes a batch whose only member runs are incomplete to Production Runs", async () => {
    mockNormalizedLineageFacts(mockedLoadAccounting, mockedGetCreditBatch, mockedGetLineage, { "pr-running": "running" });
    mockedGetCreditBatch.mockResolvedValue({
      id: CREDIT_BATCH_ID,
      code: "CB-1",
      facilityId: FACILITY_ID,
      productionRunIds: ["pr-running"],
      durabilityOption: "200_year",
    } as unknown as Awaited<ReturnType<typeof getCreditBatchById>>);
    mockedGetMapping.mockResolvedValue(null);

    const result = await loadCertifyContextForCreditBatchForUser(
      makeTestOrgContext(USER_ID),
      CREDIT_BATCH_ID,
    );

    expect(result.productionReadinessGap).toMatchObject({
      kind: "noProductionRuns",
      fixTarget: "productionRuns",
    });
  });

  it("reports missing organization credentials and skips remote calls", async () => {
    mockedGetMapping.mockResolvedValue(mapping());
    mockedHasCredentials.mockResolvedValue(false);

    const result = await loadCertifyContextForCreditBatchForUser(
      makeTestOrgContext(USER_ID),
      CREDIT_BATCH_ID,
    );

    expect(result).toMatchObject({
      hasOrgCredentials: false,
      mapping: { externalProjectId: EXTERNAL_PROJECT_ID },
      project: null,
      removalTemplate: null,
    });
    expect(mockedListProjects).not.toHaveBeenCalled();
    expect(mockedListTemplates).not.toHaveBeenCalled();
    expect(mockedListBlueprints).not.toHaveBeenCalled();
  });

  it("returns an unpinned blocker without remote calls when the default and batch pin are absent", async () => {
    mockedGetMapping.mockResolvedValue(
      mapping({ removalTemplateId: null }),
    );
    mockedListProjects.mockResolvedValue([project(EXTERNAL_PROJECT_ID)]);
    mockedListTemplates.mockResolvedValue([template("rvt_1")]);

    const result = await loadCertifyContextForCreditBatchForUser(
      makeTestOrgContext(USER_ID),
      CREDIT_BATCH_ID,
    );

    expect(result.mapping?.externalProjectId).toBe(EXTERNAL_PROJECT_ID);
    expect(result.project).toBeNull();
    expect(result.removalTemplate).toBeNull();
    expect(result.templateBlockers).toMatchObject([{ code: "unpinnedTemplate" }]);
    expect(result.blueprintsForTemplate).toEqual([]);
    expect(mockedListProjects).not.toHaveBeenCalled();
    expect(mockedListTemplates).not.toHaveBeenCalled();
    expect(mockedListBlueprints).not.toHaveBeenCalled();
  });

  it("loads unapplied member runs for a whole-batch production claim", async () => {
    mockedGetCreditBatch.mockResolvedValue({
      id: CREDIT_BATCH_ID,
      code: "CB-1",
      facilityId: FACILITY_ID,
      productionRunIds: ["pr-1", "pr-unapplied"],
      durabilityOption: "200_year",
    } as unknown as Awaited<ReturnType<typeof getCreditBatchById>>);
    mockedGetMapping.mockResolvedValue(
      mapping({ removalTemplateId: null }),
    );
    mockedListProjects.mockResolvedValue([project(EXTERNAL_PROJECT_ID)]);
    mockedListTemplates.mockResolvedValue([template("rvt_1")]);
    mockedGetLineage.mockResolvedValue({
      facility: { id: FACILITY_ID, code: "F", name: "F" },
      application: {
        id: "app-1",
        code: "APP-1",
        // Same UTC month as the run start — no straddle advisory (issue #320).
        applicationDate: new Date("2026-01-20T00:00:00Z"),
        biocharAppliedDryTons: 1,
      } as never,
      delivery: { id: "del-1" } as never,
      order: null,
      biocharProduct: {
        id: "bp-1",
        code: "BP-1",
        linkedProductionRunId: "pr-1",
      } as never,
      productionRun: { id: "pr-1", code: "PR-1" } as never,
      reactor: null,
      feedstocks: [],
      warnings: [],
    } as Awaited<ReturnType<typeof getChainOfCustodyData>>);
    mockedGetRuns.mockResolvedValue([
      {
        id: "pr-1",
        code: "PR-1",
        status: "complete",
        hasReadingsFile: true,
        // issue #320: buildSubmissionWarnings reads startTime for the month-straddle check.
        startTime: new Date("2026-01-05T00:00:00Z"),
        biocharDryMassKg: 1000,
        samples: [],
      } as never,
      {
        id: "pr-unapplied",
        code: "PR-UNAPPLIED",
        status: "complete",
        hasReadingsFile: true,
        startTime: new Date("2026-01-06T00:00:00Z"),
        biocharDryMassKg: 500,
        samples: [],
      } as never,
    ]);

    const result = await loadCertifyContextForCreditBatchForUser(
      makeTestOrgContext(USER_ID),
      CREDIT_BATCH_ID,
    );

    expect(result.removalTemplate).toBeNull();
    expect(result.runSummary).toMatchObject({
      runCount: 2,
      totalBiocharOutputKg: 1_500,
      appliedDryKg: 1_000,
    });
    expect(mockedGetRuns).toHaveBeenCalledWith(
      makeTestOrgContext(USER_ID),
      ["pr-1", "pr-unapplied"],
    );
    expect(mockedGetLineage).toHaveBeenCalledWith(makeTestOrgContext(USER_ID), "app-1");
  });

  it("uses uploaded readings evidence without requiring row-level telemetry", async () => {
    mockedGetCreditBatch.mockResolvedValue({
      id: CREDIT_BATCH_ID,
      code: "CB-1",
      facilityId: FACILITY_ID,
      productionRunIds: ["pr-1"],
      durabilityOption: "200_year",
    } as unknown as Awaited<ReturnType<typeof getCreditBatchById>>);
    mockedGetMapping.mockResolvedValue(
      mapping({ removalTemplateId: null }),
    );
    mockedListProjects.mockResolvedValue([project(EXTERNAL_PROJECT_ID)]);
    mockedListTemplates.mockResolvedValue([template("rvt_1")]);
    mockedGetLineage.mockResolvedValue({
      facility: { id: FACILITY_ID, code: "F", name: "F" },
      application: {
        id: "app-1",
        code: "APP-1",
        // Same UTC month as the run start — no straddle advisory (issue #320).
        applicationDate: new Date("2026-01-20T00:00:00Z"),
        biocharAppliedDryTons: 1,
      } as never,
      delivery: { id: "del-1" } as never,
      order: null,
      biocharProduct: {
        id: "bp-1",
        code: "BP-1",
        linkedProductionRunId: "pr-1",
      } as never,
      productionRun: { id: "pr-1", code: "PR-1" } as never,
      reactor: null,
      feedstocks: [],
      warnings: [],
    } as Awaited<ReturnType<typeof getChainOfCustodyData>>);
    mockedGetRuns.mockResolvedValue([
      {
        id: "pr-1",
        code: "PR-1",
        status: "complete",
        hasReadingsFile: true,
        // issue #320: buildSubmissionWarnings reads startTime for the month-straddle check.
        startTime: new Date("2026-01-05T00:00:00Z"),
        biocharDryMassKg: 1000,
        samples: [],
      } as never,
    ]);

    const result = await loadCertifyContextForCreditBatchForUser(
      makeTestOrgContext(USER_ID),
      CREDIT_BATCH_ID,
    );

    expect(result.productionReadinessGap).toBeNull();
    expect(result.entityReadinessGaps).toEqual([
      "Production run PR-1: Feedstock wet mass · Feedstock moisture · Biochar wet mass · Biochar moisture · Startup / plant diesel · Preprocess fuel · Genset diesel · Electricity",
    ]);
  });

  it("is ready through the real loader when all readings modules throw (#627)", async () => {
    for (const fn of readingsFunctions) {
      vi.mocked(fn).mockImplementation(() => {
        throw new Error("Certify readiness must not load structured readings");
      });
    }
    mockedGetCreditBatch.mockResolvedValue({
      id: CREDIT_BATCH_ID, code: "CB-1", facilityId: FACILITY_ID,
      productionRunIds: ["pr-1"], durabilityOption: "200_year",
    } as unknown as Awaited<ReturnType<typeof getCreditBatchById>>);
    mockedGetMapping.mockResolvedValue(mapping({ removalTemplateId: "tpl_ready" }));
    mockedListProjects.mockResolvedValue([project(EXTERNAL_PROJECT_ID)]);
    mockedListTemplates.mockResolvedValue([template("tpl_ready")]);
    mockedListBlueprints.mockResolvedValue([]);
    mockedGetLineage.mockResolvedValue({
      facility: { id: FACILITY_ID, code: "F", name: "F" },
      application: {
        id: "app-1", code: "APP-1", biocharAppliedDryTons: 0.035,
        applicationDate: new Date("2026-01-20T00:00:00Z"),
      } as never,
      delivery: { id: "del-1", proofOfDeliveryCount: 1, customerLocationId: "loc-1" } as never,
      order: null,
      biocharProduct: { id: "bp-1", linkedProductionRunId: "pr-1" } as never,
      productionRun: { id: "pr-1", code: "PR-1" } as never,
      reactor: null, feedstocks: [], warnings: [],
    } as Awaited<ReturnType<typeof getChainOfCustodyData>>);
    mockedGetRuns.mockResolvedValue([{
      id: "pr-1", code: "PR-1", status: "complete", hasReadingsFile: true,
      startTime: new Date("2026-01-05T00:00:00Z"),
      endTime: new Date("2026-01-05T12:00:00Z"),
      feedstockWetMassKg: 100, feedstockMoisturePercent: 10,
      biocharOutputKg: 40, biocharMoisturePercent: 12, biocharDryMassKg: 35,
      dieselOperationLiters: 0, preprocessingFuelLiters: 0,
      dieselGensetLiters: 0, electricityKwh: 0, samples: [],
    } as never]);

    const result = await loadCertifyContextForCreditBatchForUser(
      makeTestOrgContext(USER_ID), CREDIT_BATCH_ID,
    );

    expect(mockedGetRuns).toHaveBeenCalledWith(makeTestOrgContext(USER_ID), ["pr-1"]);
    expect(result.entityReadinessGaps).toEqual([]);
    expect(deriveRemovalReadiness(toRemovalReadinessFacts(result))).toMatchObject({
      state: "ready", reasons: [],
    });
    for (const fn of readingsFunctions) expect(fn).not.toHaveBeenCalled();
  });

  it("flags missingCurrentTemplateId when the saved template is not in the list (drift)", async () => {
    mockedGetMapping.mockResolvedValue(
      mapping({ removalTemplateId: "rvt_stale" }),
    );
    mockedListProjects.mockResolvedValue([project(EXTERNAL_PROJECT_ID)]);
    mockedListTemplates.mockResolvedValue([template("rvt_other")]);

    const result = await loadCertifyContextForCreditBatchForUser(
      makeTestOrgContext(USER_ID),
      CREDIT_BATCH_ID,
    );

    expect(result.removalTemplate).toBeNull();
    expect(result.templateBlockers).toMatchObject([{ code: "templateNotFound" }]);
    expect(result.blueprintsForTemplate).toEqual([]);
    expect(result.unresolvedBlueprintKeys).toEqual([]);
    expect(mockedListBlueprints).toHaveBeenCalled();
  });

  it("reports unresolvedBlueprintKeys when the catalog is missing keys referenced by the template", async () => {
    mockedGetMapping.mockResolvedValue(
      mapping({ removalTemplateId: "rvt_resolved" }),
    );
    mockedListProjects.mockResolvedValue([project(EXTERNAL_PROJECT_ID)]);
    mockedListTemplates.mockResolvedValue([
      template("rvt_resolved", ["key_known", "key_unknown"]),
    ]);
    mockedListBlueprints.mockResolvedValue([blueprint("key_known")]);

    const result = await loadCertifyContextForCreditBatchForUser(
      makeTestOrgContext(USER_ID),
      CREDIT_BATCH_ID,
    );

    expect(result.removalTemplate?.id).toBe("rvt_resolved");
    expect(result.templateBlockers).toEqual([]);
    expect(result.blueprintsForTemplate.map((bp) => bp.key)).toEqual([
      "key_known",
    ]);
    expect(result.unresolvedBlueprintKeys).toEqual(["key_unknown"]);
  });

  it("accepts the explicitly-bound 1000-year sequestration component when its exact key is absent from the catalog", async () => {
    mockedGetMapping.mockResolvedValue(
      mapping({ removalTemplateId: "rvt_resolved" }),
    );
    mockedListProjects.mockResolvedValue([project(EXTERNAL_PROJECT_ID)]);
    mockedListTemplates.mockResolvedValue([
      template("rvt_resolved", [
        "key_known",
        "biochar_sequestration_1000_year_f_durable_max",
      ]),
    ]);
    mockedListBlueprints.mockResolvedValue([blueprint("key_known")]);

    const result = await loadCertifyContextForCreditBatchForUser(
      makeTestOrgContext(USER_ID),
      CREDIT_BATCH_ID,
    );

    expect(result.removalTemplate?.id).toBe("rvt_resolved");
    expect(result.blueprintsForTemplate.map((bp) => bp.key)).toEqual([
      "key_known",
    ]);
    expect(result.unresolvedBlueprintKeys).toEqual([]);
  });

  it("returns the fully-resolved shape when project, template, and blueprints all resolve", async () => {
    mockedGetMapping.mockResolvedValue(
      mapping({ removalTemplateId: "rvt_resolved" }),
    );
    mockedListProjects.mockResolvedValue([project(EXTERNAL_PROJECT_ID)]);
    mockedListTemplates.mockResolvedValue([
      template("rvt_resolved", ["key_a", "key_b"]),
    ]);
    mockedListBlueprints.mockResolvedValue([
      blueprint("key_a"),
      blueprint("key_b"),
      blueprint("key_unrelated"),
    ]);

    const result = await loadCertifyContextForCreditBatchForUser(
      makeTestOrgContext(USER_ID),
      CREDIT_BATCH_ID,
    );

    expect(result.removalTemplate?.id).toBe("rvt_resolved");
    expect(result.templateBlockers).toEqual([]);
    expect(result.unresolvedBlueprintKeys).toEqual([]);
    expect(result.blueprintsForTemplate.map((bp) => bp.key).sort()).toEqual([
      "key_a",
      "key_b",
    ]);
    expect(result.transportCoverage.feedstock.count).toBe(0);
    expect(result.productionReadinessGap).toMatchObject({
      kind: "noProductionRuns",
      detail:
        "No completed production runs are linked to this credit batch. Complete a matching production run to continue.",
      fixTarget: "productionRuns",
    });
    expect(mockedGetLegs).not.toHaveBeenCalled();
    expect(result.linkedGhgStatement).toBeNull();
    expect(result.runSummary.runCount).toBe(0);
  });

  it.each(["carbon_rich_substance_sequestration", "biochar_sequestration_200_year_c_org"].flatMap((storageKey) =>
    ([[], ["feedstock"], ["biochar"], ["feedstock", "biochar"]] as const).map((omit) => ({ storageKey, omit })),
  ))("scopes lineage and durability blockers for $storageKey omitting $omit", async ({ storageKey, omit }) => {
    mockedGetCreditBatch.mockResolvedValue({
      id: CREDIT_BATCH_ID,
      facilityId: FACILITY_ID,
      productionRunIds: ["pr-1"],
    } as unknown as Awaited<ReturnType<typeof getCreditBatchById>>);
    mockedGetMapping.mockResolvedValue(
      mapping({ removalTemplateId: "rvt_resolved" }),
    );
    mockedListProjects.mockResolvedValue([project(EXTERNAL_PROJECT_ID)]);
    const resolvedTemplate = template("rvt_resolved", [storageKey]);
    const transportGroups = transportTemplate(resolvedTemplate.id, omit).groups;
    for (const group of transportGroups) {
      for (const component of group.components) {
        component.id = `${component.id}-transport`;
      }
    }
    resolvedTemplate.groups.push(...transportGroups);
    mockedListTemplates.mockResolvedValue([resolvedTemplate]);
    mockedListBlueprints.mockResolvedValue([]);

    mockedGetLineage.mockResolvedValue({
      facility: { id: FACILITY_ID, code: "F", name: "F" },
      application: {
        code: "AP-MISSING",
        applicationDate: new Date("2026-01-20T00:00:00Z"),
      } as never,
      delivery: { id: "delivery-missing-distance", proofOfDeliveryCount: 1, code: "DL-MISSING", status: "delivered", customerLocationId: null } as never,
      order: null,
      biocharProduct: { id: "bp-1" } as never,
      productionRun: { id: "pr-1" } as never,
      reactor: null,
      feedstocks: [{ id: "fs-1", ownsTransport: true } as never, { id: "fs-2", code: "FS-MISSING", ownsTransport: true } as never],
      warnings: [],
    } as Awaited<ReturnType<typeof getChainOfCustodyData>>);
    mockedGetRuns.mockResolvedValue([
      {
        id: "pr-1",
        code: "PR-1",
        status: "complete",
        hasReadingsFile: true,
        // issue #320: buildSubmissionWarnings reads startTime for the month-straddle check.
        startTime: new Date("2026-01-05T00:00:00Z"),
        feedstockWetMassKg: 100,
        feedstockMoisturePercent: 10,
        biocharOutputKg: 40,
        biocharMoisturePercent: 12,
        dieselOperationLiters: 0,
        preprocessingFuelLiters: 0,
        dieselGensetLiters: 0,
        electricityKwh: 0,
        samples: [],
      } as never,
    ]);
    mockedGetBatchesWithSamples.mockResolvedValue([
      {
        creditBatchId: CREDIT_BATCH_ID,
        creditBatchCode: "CB-1",
        productionProcessId: null,
        sampling: "sampled",
        durabilityOption: "200_year",
        runs: [{ id: "pr-1", code: "PR-1", biocharDryMassKg: 35 }],
        samples: [{ id: "s-1" } as never, { id: "s-2" } as never],
      } as never,
    ]);

    mockedGetLegs.mockImplementation(async (_user, entityType) => {
      if (entityType === "feedstock") {
        return [{ id: "tl-f1" }, { id: "tl-f2" }, { id: "tl-f3" }] as never;
      }
      if (entityType === "sample") return [{ id: "tl-s1" }] as never;
      return [];
    });

    vi.mocked(loadBiocharDeliveryTransportLegs).mockResolvedValue([{
      id: "delivery-missing-distance", entityId: "delivery-missing-distance", entityType: "biochar",
      distanceKm: 0, loadMassKg: 25, isDerived: true,
      transportMethodType: "road", calculationMethodType: "distance_based", vehicleType: "truck",
    } as never]);

    const result = await loadCertifyContextForCreditBatchForUser(
      makeTestOrgContext(USER_ID),
      CREDIT_BATCH_ID,
    );

    expect(result.submissionLineageBlockers).toEqual(expect.arrayContaining([
      expect.objectContaining({ detail: expect.stringContaining("Application AP-MISSING has no customer location") }),
    ]));
    expect(result.submissionLineageBlockers?.some((reason) => reason.detail.includes("Feedstock FS-MISSING"))).toBe(!omit.some((category) => category === "feedstock"));
    expect(result.submissionLineageBlockers?.some((reason) => reason.detail.includes("Delivery DL-MISSING"))).toBe(!omit.some((category) => category === "biochar"));
    expect(toRemovalReadinessFacts(result).submissionLineageIssues).toEqual(
      result.submissionLineageBlockers.filter((blocker) => blocker.fixTarget !== "feedstocks"),
    );
    expect(result.durabilityConfigurationBlockers).toEqual(storageKey === "carbon_rich_substance_sequestration" ? [] : ["200-year Removals cannot be submitted yet. Wait for support to confirm registry availability."]);
    const coverage = result.transportCoverage;
    expect(coverage.feedstock.count).toBe(3);
    expect(coverage.feedstock.entityIds.sort()).toEqual(["fs-1", "fs-2"]);
    const biocharRequired = !omit.some((category) => category === "biochar");
    expect(coverage.biochar.count).toBe(biocharRequired ? 1 : 0);
    if (!biocharRequired) {
      expect(toRemovalReadinessFacts(result).requiredTransport.map(item => item.category)).not.toContain("biochar");
    }
    // Recorded delivery transport loads even when the template omits it, so a dropped line warns.
    expect(loadBiocharDeliveryTransportLegs).toHaveBeenCalledTimes(1);
    expect(coverage.biochar.entityIds).toEqual(["bp-1"]);
    expect(coverage.sample.count).toBe(0);
    expect(coverage.sample.entityIds).toEqual([]);
    expect(mockedGetLegs.mock.calls.some((call) => call[1] === "sample")).toBe(false);
    expect(mockedGetLegs).toHaveBeenCalledExactlyOnceWith(expect.anything(), "feedstock", ["fs-1", "fs-2"]);
  });
});

describe("requiredTransportCategories", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(loadBiocharDeliveryTransportLegs).mockResolvedValue([]);
    mockNormalizedLineageFacts(mockedLoadAccounting, mockedGetCreditBatch, mockedGetLineage);
    const loadRollups = mockedLoadAccounting.getMockImplementation()!;
    mockedLoadAccounting.mockImplementation(async (...args) => {
      const rows = await loadRollups(...args);
      const project = await mockedGetMapping(args[0], FACILITY_ID, "isometric");
      for (const row of Object.values(rows)) row.batch.removalTemplateId = project?.removalTemplateId ?? null;
      return rows;
    });
    vi.mocked(listPinnedRemovalTemplateIds).mockImplementation(async () => {
      const project = await mockedGetMapping(makeTestOrgContext(USER_ID), FACILITY_ID, "isometric");
      return project?.removalTemplateId ? [project.removalTemplateId] : [];
    });
    vi.mocked(observeRemovalTemplate).mockImplementation(async (_ctx, input) => ({
      definition: normalizeTemplateDefinition(input.template), lineSources: reviewedTemplateSources(input.template),
      enrichment: Object.fromEntries(input.template.groups.flatMap((group) => group.components.map((component) => [
        component.id, Object.fromEntries(component.inputs.map((input) => [input.input_key, { unit: "tonne * km" }])),
      ]))),
    }) as never);
    mockedListBlueprints.mockResolvedValue([]);
    mockedHasCredentials.mockResolvedValue(true);
    mockedGetCreditBatch.mockResolvedValue({
      id: CREDIT_BATCH_ID,
      code: "CB-1",
      facilityId: FACILITY_ID,
      productionRunIds: [],
      durabilityOption: "200_year",
    } as unknown as Awaited<ReturnType<typeof getCreditBatchById>>);
    mockedGetLegs.mockResolvedValue([]);
    mockedGetLineage.mockResolvedValue(
      undefined as unknown as Awaited<ReturnType<typeof getChainOfCustodyData>>,
    );
    mockedGetRuns.mockResolvedValue([]);
    mockedGetBatchesWithSamples.mockResolvedValue([]);
    mockedListDocuments.mockResolvedValue([]);
    mockedListProjects.mockResolvedValue([project(EXTERNAL_PROJECT_ID)]);
    mockedListBlueprints.mockResolvedValue([]);
  });

  it("collects only feedstock and biochar when the template also requests sample shipping", async () => {
    mockedGetMapping.mockResolvedValue(
      mapping({ removalTemplateId: "tpl_full" }),
    );
    mockedListTemplates.mockResolvedValue([transportTemplate("tpl_full")]);

    const result = await loadCertifyContextForCreditBatchForUser(
      makeTestOrgContext(USER_ID),
      CREDIT_BATCH_ID,
    );
    expect(result.requiredTransportCategories).toEqual([
      "feedstock",
      "biochar",
    ]);
  });

  it("returns a subset when the template omits a transport group", async () => {
    mockedGetMapping.mockResolvedValue(
      mapping({ removalTemplateId: "tpl_no_sample" }),
    );
    mockedListTemplates.mockResolvedValue([
      transportTemplate("tpl_no_sample", ["sample"]),
    ]);

    const result = await loadCertifyContextForCreditBatchForUser(
      makeTestOrgContext(USER_ID),
      CREDIT_BATCH_ID,
    );
    expect(result.requiredTransportCategories).toEqual([
      "feedstock",
      "biochar",
    ]);
  });

  it("derives required transport categories from the template and surfaces coverage warnings without producing readiness gaps", async () => {
    mockedGetCreditBatch.mockResolvedValue({
      id: CREDIT_BATCH_ID,
      code: "CB-1",
      facilityId: FACILITY_ID,
      productionRunIds: ["pr-1"],
      durabilityOption: "200_year",
    } as unknown as Awaited<ReturnType<typeof getCreditBatchById>>);
    mockedGetMapping.mockResolvedValue(
      mapping({ removalTemplateId: "tpl_no_sample" }),
    );
    mockedListTemplates.mockResolvedValue([
      transportTemplate("tpl_no_sample", ["sample"]),
    ]);
    mockedListBlueprints.mockResolvedValue([
      blueprint("mass_distance_based_ci_emissions"),
    ]);
    mockedGetLineage.mockResolvedValue({
      facility: { id: FACILITY_ID, code: "F", name: "F" },
      application: {
        biocharAppliedDryTons: 0.1,
        applicationDate: new Date("2026-01-20T00:00:00Z"),
      } as never,
      delivery: {} as never,
      order: null,
      biocharProduct: { id: "bp-1" } as never,
      productionRun: { id: "pr-1" } as never,
      reactor: null,
      feedstocks: [{ id: "fs-1", ownsTransport: true } as never],
      warnings: [],
    } as Awaited<ReturnType<typeof getChainOfCustodyData>>);
    mockedGetRuns.mockResolvedValue([
      {
        id: "pr-1",
        code: "PR-1",
        status: "complete",
        hasReadingsFile: true,
        // issue #320: buildSubmissionWarnings reads startTime for the month-straddle check.
        startTime: new Date("2026-01-05T00:00:00Z"),
        feedstockWetMassKg: 100,
        feedstockMoisturePercent: 10,
        biocharOutputKg: 40,
        biocharDryMassKg: 35,
        biocharMoisturePercent: 12,
        dieselOperationLiters: 0,
        preprocessingFuelLiters: 0,
        dieselGensetLiters: 0,
        electricityKwh: 0,
        samples: [
          {
            id: "s-1",
            sampleCode: "S-1",
            organicCarbonPercent: 70,
            hToCOrgRatio: 0.4,
            durabilityOption: "200_year",
          },
        ],
      } as never,
    ]);
    mockedGetLegs.mockImplementation(async (_user, entityType) => {
      if (entityType === "sample") {
        return [{ id: "tl-s1", entityId: "s-1", distanceKm: 12 }] as never;
      }
      return [];
    });
    mockedListDocuments.mockResolvedValue([]);

    const result = await loadCertifyContextForCreditBatchForUser(
      makeTestOrgContext(USER_ID),
      CREDIT_BATCH_ID,
    );

    expect(result.requiredTransportCategories).toEqual(["feedstock", "biochar"]);
    expect(result.entityReadinessGaps).toEqual([]);
    expect(result.submissionWarnings).not.toEqual(
      expect.arrayContaining([
        expect.stringContaining("Application APP-1"),
      ]),
    );
    expect(result.transportCoverage.sample.aggregationWarning).toBeNull();
    expect(result.transportCoverage.sample.count).toBe(0);
  });

  it("requires 1000-year sample data from the credit batch durability pathway", async () => {
    mockedGetCreditBatch.mockResolvedValue({
      id: CREDIT_BATCH_ID,
      code: "CB-1",
      facilityId: FACILITY_ID,
      productionRunIds: ["pr-1"],
      durabilityOption: "1000_year",
    } as unknown as Awaited<ReturnType<typeof getCreditBatchById>>);
    mockedGetMapping.mockResolvedValue(
      mapping({ removalTemplateId: "tpl_ready" }),
    );
    mockedListTemplates.mockResolvedValue([transportTemplate("tpl_ready", [])]);
    mockedListBlueprints.mockResolvedValue([]);
    mockedGetLineage.mockResolvedValue({
      facility: { id: FACILITY_ID, code: "F", name: "F" },
      application: {
        biocharAppliedDryTons: 0.1,
        applicationDate: new Date("2026-01-20T00:00:00Z"),
      } as never,
      delivery: {} as never,
      order: null,
      biocharProduct: null,
      productionRun: { id: "pr-1" } as never,
      reactor: null,
      feedstocks: [],
      warnings: [],
    } as Awaited<ReturnType<typeof getChainOfCustodyData>>);
    mockedGetRuns.mockResolvedValue([
      {
        id: "pr-1",
        code: "PR-1",
        status: "complete",
        hasReadingsFile: true,
        // issue #320: buildSubmissionWarnings reads startTime for the month-straddle check.
        startTime: new Date("2026-01-05T00:00:00Z"),
        feedstockWetMassKg: 100,
        feedstockMoisturePercent: 10,
        biocharOutputKg: 40,
        biocharDryMassKg: 35,
        biocharMoisturePercent: 12,
        dieselOperationLiters: 0,
        preprocessingFuelLiters: 0,
        dieselGensetLiters: 0,
        electricityKwh: 0,
        samples: [],
      } as never,
    ]);
    mockedGetBatchesWithSamples.mockResolvedValue([
      {
        creditBatchId: CREDIT_BATCH_ID,
        creditBatchCode: "CB-1",
        productionProcessId: null,
        sampling: "sampled",
        durabilityOption: "1000_year",
        runs: [{ id: "pr-1", code: "PR-1", biocharDryMassKg: 35 }],
        samples: [
          {
            id: "s-1",
            sampleCode: "S-1",
            organicCarbonPercent: 70,
            hToCOrgRatio: 0.4,
            // Both eligibility ratios are unconditional sample descriptors, so
            // supply O:Corg too — otherwise this 1000-year test also trips the
            // universal chemistry gap and stops testing what it names.
            oToCOrgRatio: 0.1,
            randomReflectanceR0Percent: null,
            reactiveCarbonPercent: null,
            residualCarbonPercent: null,
          } as never,
        ],
      } as never,
    ]);
    mockedListDocuments.mockResolvedValue(
      satisfiedVisualEvidenceDocuments("app-1"),
    );

    const result = await loadCertifyContextForCreditBatchForUser(
      makeTestOrgContext(USER_ID),
      CREDIT_BATCH_ID,
    );

    expect(result.entityReadinessGaps).toEqual([
      "Sample S-1: Sample moisture · Total carbon · Measured inorganic carbon · R₀ readings at or above 2%",
    ]);
  });

  it("returns an empty list when the template has no transport inputs", async () => {
    mockedGetMapping.mockResolvedValue(
      mapping({ removalTemplateId: "tpl_none" }),
    );
    mockedListTemplates.mockResolvedValue([
      transportTemplate("tpl_none", ["feedstock", "biochar", "sample"]),
    ]);

    const result = await loadCertifyContextForCreditBatchForUser(
      makeTestOrgContext(USER_ID),
      CREDIT_BATCH_ID,
    );
    expect(result.requiredTransportCategories).toEqual([]);
  });

  it("returns an empty list when there is no resolved template", async () => {
    mockedGetMapping.mockResolvedValue(
      mapping({ removalTemplateId: null }),
    );
    mockedListTemplates.mockResolvedValue([]);

    const result = await loadCertifyContextForCreditBatchForUser(
      makeTestOrgContext(USER_ID),
      CREDIT_BATCH_ID,
    );
    expect(result.requiredTransportCategories).toEqual([]);
  });
});
