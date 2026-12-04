import { readProductionSourceManifest } from "./production-source-manifest";
import { reviewedTemplateSources } from "../../../tests/helpers/template-line-sources";
import { buildSubmissionLineageBlockers } from "./certify-lineage-blockers";
import { deriveRequiredTransportCategories, EMPTY_TRANSPORT_COVERAGE } from "./certify-transport-coverage";
import { missingFeedstockTransportIds } from "@/lib/certification/submission-readiness";
import production from "../../../tests/fixtures/isometric/production-template-2026-07-03.json";
import type { components as RegistryComponents } from "@/lib/isometric/generated/certify";
import * as ghgEntry from "@/lib/isometric/transformers/ghg-entry";
import { unsupportedTemplate } from "../../../tests/fixtures/isometric/unsupported-template";
import { findUnbindableTemplateInputs as findCoverage, formatUnbindableTemplateInputsText } from "@/lib/isometric/template-binding-coverage";
import { describe, expect, it, vi } from "vitest";

vi.mock("./source-candidates", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./source-candidates")>()),
  collectCandidateSourceDocumentsForRemoval: vi.fn(),
  resolveSourceBindingCandidates: vi.fn(),
}));
vi.mock("./biochar-application-intents", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("./biochar-application-intents")
  >()),
  compileBiocharApplicationIntents: vi.fn(async () => []),
}));

import type { RemovalSubmissionContext } from "./certify-context-core";
import { payloadHash } from "@/lib/isometric";
import type {
  IsometricComponentBlueprint,
  IsometricGhgEntryTemplate,
} from "@/lib/isometric";
import type { ProductionRunForCertification } from "@/lib/isometric/utils/aggregation";
import { classifyRemovalSourceCandidate } from "@/lib/certification/removal-source-bindings";
import {
  CURRENT_SEQUESTRATION_BLUEPRINT_1000_YEAR,
  DEPRECATED_SEQUESTRATION_BLUEPRINT_1000_YEAR,
} from "@/lib/isometric/storage-blueprints";
import {
  buildRemovalSubmissionBuild,
  buildProductionEmissionClaims,
  compileRemovalSubmission,
  materializeRemovalSubmissionSnapshot,
  normalizeSequestrationTemplateForHash,
  removalTemplateTierCompatibilityBlocker,
} from "./removal-submission-build";
import * as sources from "./source-candidates";

const TEST_ORG_CONTEXT = {
  userId: "removal-submission-build-user",
  organizationId: "removal-submission-build-org",
  orgRole: "admin",
  isPlatformAdmin: false,
} as const;

describe("buildRemovalSubmissionBuild", () => {
  it("shows mixed production and delivery-only batch contributions", () => {
    expect(
      buildProductionEmissionClaims(
        [
          {
            creditBatchId: "batch-a",
            code: "Batch A",
            durabilityOption: "200_year",
            claimedByRemovalId: "removal-r-001",
            productionRunIds: ["run-a"],
            applicationIds: ["application-a"],
            applicationSlices: [],
          },
          {
            creditBatchId: "batch-b",
            code: "Batch B",
            durabilityOption: "200_year",
            claimedByRemovalId: null,
            productionRunIds: ["run-b"],
            applicationIds: ["application-b"],
            applicationSlices: [],
          },
        ],
        "removal-r-002",
      ),
    ).toEqual([
      {
        creditBatchId: "batch-a",
        creditBatchCode: "Batch A",
        claimingRemovalId: "removal-r-001",
        contribution: "delivery-only",
      },
      {
        creditBatchId: "batch-b",
        creditBatchCode: "Batch B",
        claimingRemovalId: null,
        contribution: "production-and-delivery",
      },
    ]);
  });

  it("keeps template-tier compatibility as an independent compile blocker", () => {
    const blocker = removalTemplateTierCompatibilityBlocker(
      {
        facilityTimezone: "Africa/Dar_es_Salaam",
        batchesWithSamples: [{ durabilityOption: "200_year" }],
      } as RemovalSubmissionContext,
      {
        groups: [
          {
            components: [
              { blueprint_key: CURRENT_SEQUESTRATION_BLUEPRINT_1000_YEAR },
            ],
          },
        ],
      } as never,
    );

    expect(blocker).toBe(
      `This facility uses 200-year durability, but the credit batch's Removal template uses an incompatible storage component (${CURRENT_SEQUESTRATION_BLUEPRINT_1000_YEAR}). Switch the credit batch to a 200-year template or change the facility's durability tier.`,
    );
  });

  it("does not accept the deprecated key for a newly configured 1,000-year template", () => {
    const blocker = removalTemplateTierCompatibilityBlocker(
      {
        facilityTimezone: "Africa/Dar_es_Salaam",
        batchesWithSamples: [{ durabilityOption: "1000_year" }],
      } as RemovalSubmissionContext,
      {
        groups: [
          {
            components: [
              {
                blueprint_key:
                  DEPRECATED_SEQUESTRATION_BLUEPRINT_1000_YEAR,
              },
            ],
          },
        ],
      } as never,
    );

    expect(blocker).toBe(
      `This facility uses 1000-year durability, but the credit batch's Removal template uses an incompatible storage component (${DEPRECATED_SEQUESTRATION_BLUEPRINT_1000_YEAR}). Switch the credit batch to a 1000-year template or change the facility's durability tier.`,
    );
  });

  it("returns compile blockers instead of constructing transport for missing readiness", async () => {
    const compiled = await compileRemovalSubmission({
      orgCtx: TEST_ORG_CONTEXT,
      removalId: "rem-test-missing-readiness",
      ctx: { facilityTimezone: "Africa/Dar_es_Salaam" } as RemovalSubmissionContext,
      prepared: {
        lineSources: {},
        removalTemplate: {
          id: "rvt-test",
          display_name: "Test template",
          groups: [],
        } as never,
        blueprintsByKey: new Map(),
        externalProjectId: "prj-test",
        hasDurabilityComponents: false,
      },
    });

    expect(compiled.blockers).toEqual([
      expect.stringMatching(/Removal review did not finish/i),
    ]);
    expect(compiled.transportPlan).toBeNull();
    expect(compiled.snapshot).toBeNull();
  });

  it("fails closed when a Removal template has no sequestration component", async () => {
    const compiled = await compileRemovalSubmission({
      orgCtx: TEST_ORG_CONTEXT,
      removalId: "rem-test-no-sequestration",
      ctx: {
        facilityTimezone: "Africa/Dar_es_Salaam",
        submissionLineageBlockers: [],
        entityReadinessGaps: [],
        submissionWarnings: [],
      } as unknown as RemovalSubmissionContext,
      prepared: {
        lineSources: {},
        removalTemplate: {
          id: "rvt-test",
          display_name: "Emissions-only template",
          groups: [],
        } as never,
        blueprintsByKey: new Map(),
        externalProjectId: "prj-test",
        hasDurabilityComponents: false,
      },
      sourceIds: ["src-test"],
      candidateDocumentIds: ["doc-test"],
    });

    expect(compiled.transportPlan).toBeNull();
    expect(compiled.blockers.join("\n")).toMatch(
      /no supported biochar sequestration component/i,
    );
  });

  it("fingerprints live sequestration component and input structure deterministically", () => {
    const templateShape = {
      groups: [
        {
          key: "sequestration",
          components: [
            {
              id: "rtc_1",
              blueprint_key: CURRENT_SEQUESTRATION_BLUEPRINT_1000_YEAR,
              inputs: [
                {
                  input_key: "product_mass",
                  type: "monitored",
                  quantity_kind: "mass",
                  datapoint_id: null,
                },
                {
                  input_key: "total_carbon_contents",
                  type: "monitored",
                  quantity_kind: "mass_fraction_dry_basis",
                  datapoint_id: null,
                },
              ],
            },
          ],
        },
      ],
    };
    const template = templateShape as never;
    const reordered = {
      groups: [
        {
          ...templateShape.groups[0],
          components: [
            {
              ...templateShape.groups[0].components[0],
              inputs: [...templateShape.groups[0].components[0].inputs].reverse(),
            },
          ],
        },
      ],
    } as never;
    const changed = {
      groups: [
        {
          ...templateShape.groups[0],
          components: [
            {
              ...templateShape.groups[0].components[0],
              id: "rtc_2",
            },
          ],
        },
      ],
    } as never;

    const baseline = payloadHash(
      normalizeSequestrationTemplateForHash(template),
    );
    expect(
      payloadHash(normalizeSequestrationTemplateForHash(reordered)),
    ).toBe(baseline);
    expect(
      payloadHash(normalizeSequestrationTemplateForHash(changed)),
    ).not.toBe(baseline);
  });

  it.each(["entityReadinessGaps", "submissionLineageBlockers"] as const)("fails closed when %s was not evaluated", async (missing) => {
    const ctx = { facilityTimezone: "Africa/Dar_es_Salaam", entityReadinessGaps: [], submissionLineageBlockers: [], [missing]: undefined } as unknown as RemovalSubmissionContext;

    await expect(
      buildRemovalSubmissionBuild({
        orgCtx: TEST_ORG_CONTEXT,
        removalId: "rem-test-missing-readiness",
        ctx,
        prepared: {
        lineSources: {},
          removalTemplate: { groups: [] } as never,
          blueprintsByKey: new Map(),
          externalProjectId: "prj-test-missing-readiness",
          hasDurabilityComponents: false,
        },
      }),
    ).rejects.toThrow(/Removal review did not finish/i);

    expect(
      sources.collectCandidateSourceDocumentsForRemoval,
    ).not.toHaveBeenCalled();
    expect(sources.resolveSourceBindingCandidates).not.toHaveBeenCalled();
  });

  it("blocks entity certification gaps before preparing registry inputs", async () => {
    const ctx = {
      facilityTimezone: "Africa/Dar_es_Salaam",
      submissionLineageBlockers: [],
      entityReadinessGaps: [
        "Application APP-TEST-001: Upload the application logbook",
      ],
    } as unknown as RemovalSubmissionContext;

    await expect(
      buildRemovalSubmissionBuild({
        orgCtx: TEST_ORG_CONTEXT,
        removalId: "rem-test-1",
        ctx,
        prepared: {
        lineSources: {},
          removalTemplate: { groups: [] } as never,
          blueprintsByKey: new Map(),
          externalProjectId: "prj-test-1",
          hasDurabilityComponents: false,
        },
      }),
    ).rejects.toThrow(/Complete these fields before submitting the Removal/i);

    expect(
      sources.collectCandidateSourceDocumentsForRemoval,
    ).not.toHaveBeenCalled();
    expect(sources.resolveSourceBindingCandidates).not.toHaveBeenCalled();
  });

  it("blocks a missing feedstock leg before preparing registry inputs", async () => {
    const missing = missingFeedstockTransportIds(["FS-1", "FS-2"], [
      { entityId: "FS-1", distanceKm: 10, loadMassKg: 100 },
    ]);
    const ctx = {
      facilityTimezone: "Africa/Dar_es_Salaam",
      entityReadinessGaps: [],
      submissionLineageBlockers: buildSubmissionLineageBlockers([], missing, { "FS-2": "FS-2" }, ["feedstock"]),
    } as unknown as RemovalSubmissionContext;
    await expect(buildRemovalSubmissionBuild({
      orgCtx: TEST_ORG_CONTEXT,
      removalId: "rem-missing-feedstock",
      ctx,
      prepared: {
        lineSources: {},
        removalTemplate: { groups: [] } as never,
        blueprintsByKey: new Map(),
        externalProjectId: "prj-test",
        hasDurabilityComponents: false,
      },
    })).rejects.toThrow("Removal submission blocked:\nFeedstock FS-2 has no usable transport leg.");
  });

  it("refuses to rebuild a sent trip after its component is replaced", async () => {
    const owner = { automaticSource: "delivery-transport", scope: "operating", origin: "reviewed", entryPolicy: "additive" } as const;
    const ctx = { facilityId: "facility", entityReadinessGaps: [], submissionLineageBlockers: [],
      lineages: [{ delivery: { id: "delivery", code: "DL-12" } }],
      transportLegs: { biochar: [{ id: "delivery", countedComponentId: "original", vehicleType: "truck" }] },
    } as unknown as RemovalSubmissionContext;
    const changed = structuredClone(production) as IsometricGhgEntryTemplate;
    changed.groups.find(group => group.key === "biochar-transport")!.components[0].id = "replacement";
    await expect(buildRemovalSubmissionBuild({ orgCtx: TEST_ORG_CONTEXT, removalId: "R1", ctx,
      prepared: { lineSources: { original: owner, replacement: owner }, removalTemplate: changed,
        blueprintsByKey: new Map(), externalProjectId: "project", hasDurabilityComponents: false },
    })).rejects.toMatchObject({ blockers: [expect.objectContaining({
      fact: expect.stringContaining("Delivery DL-12's trip was sent to Isometric"), fixTarget: "certificationTemplates",
    })] });
  });

  it("refuses missing delivery proof even without transport inputs", async () => {
    const lineages = [{ application: { id: "app-1", code: "AP-1" }, delivery: {
      id: "delivery-1", code: "D-0012", customerLocationId: "location-1", proofOfDeliveryCount: 0,
    }, order: null }] as RemovalSubmissionContext["lineages"];
    const ctx = { facilityTimezone: "Africa/Dar_es_Salaam", entityReadinessGaps: [],
      submissionLineageBlockers: buildSubmissionLineageBlockers(lineages, [], {}, []),
    } as unknown as RemovalSubmissionContext;
    await expect(buildRemovalSubmissionBuild({
      orgCtx: TEST_ORG_CONTEXT, removalId: "rem-missing-proof", ctx,
      prepared: {
        lineSources: {}, removalTemplate: { groups: [] } as never, blueprintsByKey: new Map(),
        externalProjectId: "prj-test", hasDurabilityComponents: false },
    })).rejects.toThrow("Delivery D-0012 has no proof of delivery");
  });

  it("refuses a delivered delivery without distance before preparing registry inputs", async () => {
    const lineages = [{ application: { id: "app-1", code: "AP-1" }, delivery: {
      id: "delivery-1", code: "DL-1", status: "delivered", customerLocationId: "location-1",
      distanceKmOverride: null, recordedDistanceKm: null,
    }, order: null }] as RemovalSubmissionContext["lineages"];
    const ctx = {
      facilityTimezone: "Africa/Dar_es_Salaam",
      entityReadinessGaps: [],
      submissionLineageBlockers: buildSubmissionLineageBlockers(lineages, [], {}, ["biochar"]),
    } as unknown as RemovalSubmissionContext;
    await expect(buildRemovalSubmissionBuild({
      orgCtx: TEST_ORG_CONTEXT, removalId: "rem-missing-distance", ctx,
      prepared: {
        lineSources: {},
        removalTemplate: { groups: [] } as never, blueprintsByKey: new Map(),
        externalProjectId: "prj-test", hasDurabilityComponents: false,
      },
    })).rejects.toThrow("Delivery DL-1 has no positive transport distance");
  });

  it.each([
    { scenario: "builds the Safety margin from dry mass with the Inventory Source attached", inverted: false, beforeEnd: false },
    { scenario: "includes failed inputs on the first production claim", inverted: false, beforeEnd: false, failed: true, followup: false },
    { scenario: "omits failed inputs on the follow-up claim", inverted: false, beforeEnd: false, failed: true, followup: true },
    { scenario: "refuses an application on the UTC day before the run's facility day", inverted: true, beforeEnd: false },
    { scenario: "refuses an application before the production end's facility day", inverted: false, beforeEnd: true },
  ])("$scenario", async ({ inverted, beforeEnd, failed = false, followup = false }) => {
    const inventoryBinding = classifyRemovalSourceCandidate({
      documentType: "pdf",
      metadata: { logbookEvidenceType: "inventory" },
      lineage: {
        entityType: "application",
        entityId: "application-1",
        entityLabel: "Application APP-001",
      },
    });
    expect(inventoryBinding).not.toBeNull();

    const template = {
      id: "rvt-safety-margin",
      display_name: "Safety margin template",
      groups: [
        {
          key: "co2-stored",
          components: [
            {
              id: "component-sequestration",
              blueprint_key: "carbon_rich_substance_sequestration",
              display_name: "Sequestered biochar",
              inputs: [
                {
                  type: "monitored",
                  input_key: "product_mass",
                  datapoint_id: null,
                  display_name: "Product mass",
                  quantity_kind: "mass",
                },
              ],
            },
          ],
        },
        {
          key: "miscellaneous",
          components: [
            {
              id: "component-safety-margin",
              blueprint_key: "mass_based_ci_emissions",
              display_name: "Safety margin",
              inputs: [
                {
                  type: "fixed",
                  input_key: "carbon_intensity",
                  datapoint_id: "datapoint-carbon-intensity",
                  display_name: "Carbon intensity",
                  quantity_kind: "mass_carbon_emission_factor",
                },
                {
                  type: "monitored",
                  input_key: "mass",
                  datapoint_id: null,
                  display_name: "Mass",
                  quantity_kind: "mass",
                },
              ],
            },
          ],
        },
      ],
    } as unknown as IsometricGhgEntryTemplate;
    const blueprintsByKey = new Map<string, IsometricComponentBlueprint>([
      [
        "carbon_rich_substance_sequestration",
        {
          key: "carbon_rich_substance_sequestration",
          inputs: [
            {
              input_key: "product_mass",
              compatible_unit: "kg",
              data_shape: "SCALAR",
              description: "",
              quantity_kind: "mass",
            },
          ],
        } as IsometricComponentBlueprint,
      ],
      [
        "mass_based_ci_emissions",
        {
          key: "mass_based_ci_emissions",
          inputs: [
            {
              input_key: "mass",
              compatible_unit: "kg",
              data_shape: "SCALAR",
              description: "",
              quantity_kind: "mass",
            },
          ],
        } as IsometricComponentBlueprint,
      ],
    ]);
    const run = {
      id: "run-1",
      code: "RUN-001",
      startTime: new Date(inverted ? "2026-01-01T22:30:00Z" : "2026-01-01T00:00:00Z"),
      endTime: new Date(beforeEnd ? "2026-01-02T22:30:00Z" : "2026-01-02T00:00:00Z"),
      biocharDryMassKg: 1_200,
      feedstockMassDryKg: 4_000,
      dieselOperationLiters: 0,
      dieselGensetLiters: 0,
      preprocessingFuelLiters: 0,
      electricityKwh: 0,
      samples: [],
    } as unknown as ProductionRunForCertification;
    const ctx = {
      facilityTimezone: "Africa/Dar_es_Salaam",
      submissionLineageBlockers: [],
      entityReadinessGaps: [],
      lineages: [
        {
          application: {
            id: "application-1",
            code: "APP-001",
            applicationDate: new Date(inverted ? "2026-01-01T00:00:00Z" : beforeEnd ? "2026-01-02T00:00:00Z" : "2026-01-03T00:00:00Z"),
          },
          delivery: { id: "delivery-1", proofOfDeliveryCount: 1, status: "delivered", customerLocationId: "location-1" },
          productionRun: { id: "run-1", code: "RUN-001" },
          feedstocks: [],
          warnings: [],
        },
      ],
      runs: [run],
      attributionByRunId: new Map([["run-1", 0.5]]),
      batchesWithSamples: [],
      durabilityGateBlockers: [],
      transportLegs: { feedstock: [], biochar: [], sample: [] },
      runSummary: {
        runCount: 1,
        totalBiocharOutputKg: 1_200,
        appliedDryKg: 600.001,
      },
      submissionWarnings: [],
      memberBatchClaims: [
        {
          creditBatchId: "batch-1",
          applicationIds: ["application-1"],
        },
      ],
      memberBatches: [{ id: "batch-1" }],
      facilityReferenceSoilTemperature: null,
    } as unknown as RemovalSubmissionContext;
    ctx.memberBatchClaims[0].productionRunIds = [run.id];
    ctx.memberBatchClaims[0].claimedByRemovalId = followup ? "other-removal" : null;
    if (failed) {
      const failedRun = { ...run, id: "failed-run", status: "failed" as const,
        startTime: new Date("2025-12-30T12:00:00Z"), endTime: new Date("2026-01-10T12:00:00Z"),
        biocharDryMassKg: 9999, feedstockMassDryKg: 123, dieselOperationLiters: 2,
        dieselGensetLiters: 3, preprocessingFuelLiters: 4, electricityKwh: 5 };
      ctx.failedEmissionRuns = [failedRun, failedRun];
      ctx.productionSourceManifest = { version: 1, failedContributors: [{
        runId: failedRun.id, version: 1, facilityId: "facility-1", endDay: "2026-01-02", feedstockTypeId: "type-1",
        feedstockIds: ["feedstock-a"], creditBatchId: "batch-1", creditBatchCode: "CB-1", kind: "failed", unresolvedReason: null,
      }] };
    }
    ctx.productionSourceManifest ??= { version: 1, failedContributors: [], countedTransportFeedstockIds: [] };
    ctx.lineSources = reviewedTemplateSources(template, { "component-safety-margin": { scope: "operating", automaticSource: "safety-margin", entryPolicy: "additive", origin: "reviewed" } });
    ctx.submissionLineageBlockers = buildSubmissionLineageBlockers(
      ctx.lineages, ["feedstock-without-leg"], {},
      deriveRequiredTransportCategories(template),
    );
    expect(ctx.submissionLineageBlockers).toEqual([]);
    const sourceCandidate = {
      documentId: "document-inventory",
      sourceId: "source-inventory",
      binding: inventoryBinding!,
    };

    ctx.transportCoverage = { ...EMPTY_TRANSPORT_COVERAGE, feedstock: { ...EMPTY_TRANSPORT_COVERAGE.feedstock, entityIds: ["feedstock-b", "feedstock-a"] } };
    const buildPromise = buildRemovalSubmissionBuild({
      orgCtx: TEST_ORG_CONTEXT,
      removalId: "removal-1",
      ctx,
      prepared: {
        lineSources: reviewedTemplateSources(template, { "component-safety-margin": { scope: "operating", entryPolicy: "additive", automaticSource: "safety-margin", origin: "reviewed" } }),
        removalTemplate: template,
        blueprintsByKey,
        externalProjectId: "project-1",
        hasDurabilityComponents: false,
      },
      candidateSourceDocuments: [sourceCandidate],
      sourceBindingCandidates: [sourceCandidate],
    });

    if (inverted) {
      await expect(buildPromise).rejects.toThrow(
        "Application APP-001 is dated 2026-01-01, before its production run RUN-001 started 2026-01-02. Correct the application date before submitting.",
      );
      return;
    }
    if (beforeEnd) {
      await expect(buildPromise).rejects.toThrow(
        "Latest application date 2026-01-02 precedes latest production end date 2026-01-03. Correct the application date before submitting.",
      );
      return;
    }
    const build = await buildPromise;
    if (!failed || followup) expect(build.semanticPayload).not.toHaveProperty("productionSourceManifest");
    if (failed && !followup) {
      expect(build.semanticPayload.startedOn).toBe("2025-12-30T00:00:00.000Z");
      expect(build.agg.earliestStartTime).toEqual(run.startTime);
      expect(build.agg.latestEndTime).toEqual(run.endTime);
    }
    if (failed) {
      expect(build.agg).toMatchObject({ totalBiocharDryMassKg: 600, heldSliceDryMassKg: 600.001, totalFeedstockDryMassKg: followup ? 0 : 4123,
        totalStartupDieselLitres: followup ? 0 : 2, totalGensetDieselLitres: followup ? 0 : 7, totalElectricityKwh: followup ? 0 : 5 });
      expect(build.agg.sourceProductionRunIds).toEqual(followup ? [run.id] : [run.id, "failed-run"]);
      const snapshot = materializeRemovalSubmissionSnapshot({ compiled: build, template,
        externalProjectId: "project-1", removalId: "removal-1", nextVersion: 1, supersedePreviousId: null });
      expect(readProductionSourceManifest(snapshot.payloadSnapshot)).toEqual(followup ? null : ctx.productionSourceManifest);
    }

    expect(build.transportFeedstockIds).toEqual(["feedstock-a", "feedstock-b"]);
    expect(build.semanticPayload).not.toHaveProperty("transportFeedstockIds");

    expect(build.monitored).toContainEqual(
      expect.objectContaining({
        removalTemplateComponentId: "component-safety-margin",
        inputKey: "mass",
        quantity: { magnitude: 600.001, unit: "kg" },
      }),
    );
    expect(
      build.datapointBodyByKey.get("component-safety-margin::mass"),
    ).toMatchObject({
      quantity: { magnitude: 600.001, unit: "kg" },
      source_ids: ["source-inventory"],
    });
  });

  it("materializes the immutable Source binding plan in the ledger snapshot", () => {
    const sourceBindingPlan = [
      {
        documentId: "document-1",
        sourceId: "source-1",
        nomaRole: "inventory",
        lineage: {
          entityType: "application",
          entityId: "application-1",
          entityLabel: "Application APP-001",
        },
        intendedTarget: {
          kind: "sequestration",
          groupKey: "co2-stored",
          componentId: "component-sequestration",
          componentBlueprintKey: "carbon_rich_substance_sequestration",
          inputKey: "product_mass",
        },
        mappingRevision: "source-mapping-revision",
      },
    ] as const;

    const evidenceFacts = { format: "ledger-inputs-v3" as const, transport: "transport-input-fingerprint", durability: null };
    const semanticPayload = { removalId: "removal-1" };
    const snapshot = materializeRemovalSubmissionSnapshot({
      compiled: {
        generatedEvidenceFacts: evidenceFacts,
        transportFeedstockIds: ["feedstock-b", "feedstock-a"],
        semanticPayload,
        templateObservationId: "observation",
        frozenEntrySet: [{ entryId: "entry", contentRevision: 7 }],
        monitored: [],
        fixed: [],
        datapointBodyByKey: new Map(),
        sourceBindingPlan,
        memberCreditBatchIds: ["batch-1"],
        biocharApplicationIntents: [
          {
            applicationId: "application-1",
            creditBatchId: "batch-1",
            supplierReference: "unversioned-reference",
          } as never,
        ],
        durabilityMeasurementSampleArgs: null,
        omittedTemplateComponentIds: ["component-production"],
      } as never,
      template: { groups: [] } as never,
      externalProjectId: "project-1",
      removalId: "removal-1",
      nextVersion: 2,
      supersedePreviousId: null,
    });

    expect(snapshot.payloadSnapshot.transportFeedstockIds).toEqual(["feedstock-a", "feedstock-b"]);
    expect(snapshot.payloadSnapshot.semantic).not.toHaveProperty("transportFeedstockIds");
    expect(snapshot.payloadSnapshot.generatedEvidenceFacts).toEqual(evidenceFacts);
    expect(snapshot.payloadSnapshot.semantic).toBe(semanticPayload);
    expect(snapshot.payloadSnapshot.semantic).not.toHaveProperty("generatedEvidenceFacts");
    expect(snapshot.payloadSnapshot.templateObservationId).toBe("observation");
    expect(snapshot.payloadSnapshot.frozenEntrySet).toEqual([{ entryId: "entry", contentRevision: 7 }]);
    expect(snapshot.payloadSnapshot.sourceBindingPlan).toEqual(
      sourceBindingPlan,
    );
    expect(
      snapshot.payloadSnapshot.transport.omittedTemplateComponentIds,
    ).toEqual(["component-production"]);
    expect(
      snapshot.payloadSnapshot.transport.biocharApplicationIntents[0]
        .supplierReference,
    ).toContain("-s2-v1");
  });

  it("does not duplicate measurement-backed s_fraction as direct Datapoints", () => {
    const sourceBindingPlan = [
      {
        documentId: "document-durability-ledger",
        sourceId: "source-durability-ledger",
        nomaRole: "durability_evidence_ledger",
        lineage: {
          entityType: "credit_batch",
          entityId: "batch-1",
          entityLabel: "Credit batch CB-001",
        },
        intendedTarget: {
          kind: "sequestration",
          groupKey: "co2-stored",
          componentId: "component-sequestration",
          componentBlueprintKey: CURRENT_SEQUESTRATION_BLUEPRINT_1000_YEAR,
          inputKey: "s_fraction",
          creditBatchIds: ["batch-1"],
        },
        mappingRevision: "source-mapping-revision",
      },
    ] as const;

    const snapshot = materializeRemovalSubmissionSnapshot({
      compiled: {
        monitored: [],
        fixed: [],
        datapointBodyByKey: new Map(),
        sourceBindingPlan,
        memberCreditBatchIds: ["batch-1"],
        biocharApplicationIntents: [],
        semanticPayload: {},
        transportFeedstockIds: [],
        durabilityMeasurementSampleArgs: {
          removalId: "removal-1",
          externalProjectId: "project-1",
          batches: [
            {
              creditBatchId: "batch-1",
              creditBatchCode: "CB-001",
              facilityTimezone: "UTC",
              sampling: "sampled",
              durabilityOption: "1000_year",
              runs: [
                {
                  id: "run-1",
                  code: "RUN-001",
                  biocharDryMassKg: 1_000,
                },
              ],
              samples: [
                {
                  id: "sample-1",
                  sampleCode: "SAMPLE-1",
                  samplingTime: new Date("2026-07-21T08:00:00.000Z"),
                  totalCarbonPercent: 80,
                  inorganicCarbonPercent: 1,
                  sReflectanceFraction: 0.91,
                },
                {
                  id: "sample-2",
                  sampleCode: "SAMPLE-2",
                  samplingTime: new Date("2026-07-22T09:00:00.000Z"),
                  totalCarbonPercent: 82,
                  inorganicCarbonPercent: 1.1,
                  sReflectanceFraction: 0.92,
                },
                {
                  id: "sample-3",
                  sampleCode: "SAMPLE-3",
                  samplingTime: new Date("2026-07-23T10:00:00.000Z"),
                  totalCarbonPercent: 84,
                  inorganicCarbonPercent: 1.2,
                  sReflectanceFraction: 0.93,
                },
              ],
            },
          ],
          attributionByRunId: new Map([["run-1", 1]]),
          facilityReferenceSoilTemperature: null,
          measuredAt: "2026-07-27T00:00:00.000Z",
        },
      } as never,
      template: {
        groups: [
          {
            key: "co2-stored",
            components: [
              {
                id: "component-sequestration",
                blueprint_key: CURRENT_SEQUESTRATION_BLUEPRINT_1000_YEAR,
                inputs: [{ input_key: "s_fraction" }],
              },
            ],
          },
        ],
      } as never,
      externalProjectId: "project-1",
      removalId: "removal-1",
      nextVersion: 2,
      supersedePreviousId: null,
    });

    const directSFractionDatapoints =
      snapshot.payloadSnapshot.transport.datapointBodies.filter(
        (datapoint) => datapoint.inputKey === "s_fraction",
      );
    expect(directSFractionDatapoints).toHaveLength(0);
  });
});

it.each([unsupportedTemplate(), production as RegistryComponents["schemas"]["GhgEntryTemplate"]])("stops compilation before building a GHG entry for unbindable inputs", async (removalTemplate) => {
  const builder = vi.spyOn(ghgEntry, "buildCreateGhgEntryRequest");
  const compiled = await compileRemovalSubmission({
    orgCtx: TEST_ORG_CONTEXT, removalId: "blocked-removal", ctx: { facilityTimezone: "Africa/Dar_es_Salaam" } as RemovalSubmissionContext,
    prepared: {
        lineSources: reviewedTemplateSources(removalTemplate),
        removalTemplate, blueprintsByKey: new Map(), externalProjectId: "project", hasDurabilityComponents: true },
  });
  expect(builder).not.toHaveBeenCalled();
  builder.mockRestore();
  expect(compiled.blockers).toEqual([formatUnbindableTemplateInputsText(findUnbindableTemplateInputs(removalTemplate))]);
  expect(compiled.transportPlan).toBeNull();
  expect(compiled.snapshot).toBeNull();
});

function findUnbindableTemplateInputs(template: Parameters<typeof findCoverage>[0], options: Parameters<typeof findCoverage>[1] = {}) {
  return findCoverage(template, { lineSources: reviewedTemplateSources(template), ...options });
}
