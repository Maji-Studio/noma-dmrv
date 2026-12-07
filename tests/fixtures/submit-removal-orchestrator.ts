import { TEST_ORG_ID } from "../helpers/test-org";
import { markAttemptStartedFake } from "./submission-attempt-marker";
vi.mock("@/data-access/credit-batch-removal-holders", () => ({
  getCreditBatchUndeletableRemovalCodes: vi.fn<
    typeof import("@/data-access/credit-batch-removal-holders").getCreditBatchUndeletableRemovalCodes
  >(async () => new Map()),
}));

import { reviewedTemplateSources } from "../helpers/template-line-sources";
import { beforeEach, vi } from "vitest";

vi.mock("@/data-access/certifier-credentials", () => ({
  resolveIsometricClient: vi.fn(async () => isometricClientFake),
}));

import type {
  CertificationSubmissionRow,
  CertifierProjectRow,
} from "@/data-access/certification";
import type { InsertDraftSubmissionInput } from "@/data-access/certification-submissions";
import type { IsometricComponentBlueprint } from "@/lib/isometric";
import type {
  ProductionRun,
  Sample,
} from "@/db/schema";
import { evaluateDurabilitySubmissionGates } from "@/lib/certification/durability-submission-gates";
import {
  getMetadataValue,
  SUBMISSION_ATTEMPT_OUTCOMES,
  SUBMISSION_EXTERNAL_MUTATIONS,
  SUBMISSION_METADATA_KEYS,
} from "@/lib/certification/submission-metadata";

const INTERRUPTION_METADATA_KEYS = new Set<string>([
  SUBMISSION_METADATA_KEYS.lastError,
  SUBMISSION_METADATA_KEYS.lastAttemptOutcome,
  SUBMISSION_METADATA_KEYS.externalMutation,
]);
const RETRY_CLEARED_METADATA_KEYS = new Set<string>([
  SUBMISSION_METADATA_KEYS.lastError,
  SUBMISSION_METADATA_KEYS.lastAttemptOutcome,
]);
const REJECTION_CLEARED_METADATA_KEYS = new Set<string>([
  SUBMISSION_METADATA_KEYS.lastAttemptOutcome,
  SUBMISSION_METADATA_KEYS.externalMutation,
]);
const BLOCKING_EXTERNAL_MUTATIONS = new Set<unknown>([
  SUBMISSION_EXTERNAL_MUTATIONS.possible,
  SUBMISSION_EXTERNAL_MUTATIONS.confirmed,
]);

// ---------------------------------------------------------------------------
// Module mocks — declared before importing the system under test so the mocks
// are in place when its top-level imports resolve.
// ---------------------------------------------------------------------------

vi.mock("@/data-access/facilities", () => ({ getFacilityById: vi.fn(async () => ({ timezone: "UTC" })) }));
vi.mock("@/data-access/certification");
vi.mock("@/data-access/certification-submissions");
vi.mock("@/data-access/certifier-removals");
vi.mock("@/data-access/certifier-production-batches");
vi.mock("@/data-access/certifier-biochar-applications");
vi.mock("@/data-access/production-claim-reservations");
vi.mock("@/data-access/facility-durability-lock", () => ({
  withFacilityDurabilityLock: vi.fn(
    async (_ctx, _facilityId, callback) => callback({ __fakeTx: true }),
  ),
}));
vi.mock("@/data-access/facility-certification-boundary-lock", () => ({
  withFacilityCertificationBoundarySessionLock: vi.fn(
    async (_ctx, _facilityId, callback) => callback(),
  ),
}));
vi.mock("@/lib/certification/submission-lock", () => ({
  acquireCertificationArtifactLocksSorted: vi.fn(),
}));
vi.mock("@/lib/certification/certify-context-core");
vi.mock("@/fn/certification/ensure-evidence-ledgers");
vi.mock("@/fn/certification/biochar-applications", () => ({
  ensureRemovalBiocharApplications: vi.fn(),
}));
// Removal submission fails closed unless every candidate document has a
// validated mirrored Source ID. Tests that exercise missing/partial mirrors
// override these healthy defaults.
vi.mock("@/lib/certification/source-candidates", async (importOriginal) => {
  return {
    ...(await importOriginal<
      typeof import("@/lib/certification/source-candidates")
    >()),
    collectCandidateDocumentIdsForRemoval: vi.fn(async () => ["doc-test-1"]),
    resolveSourceIdsForRemoval: vi.fn(async () => ["src-test-1"]),
    collectCandidateSourceDocumentsForRemoval: vi.fn(async () => [
      {
        documentId: "doc-test-1",
        binding: {
          nomaRole: "inventory",
          nomaRoleLabel: "Inventory",
          lineage: {
            entityType: "application",
            entityId: "app-test-1",
            entityLabel: "Application APP-TEST-001",
          },
          intendedTarget: {
            kind: "sequestration",
            groupKey: "co2-stored",
            inputKey: "product_mass",
          },
          mappingRevision: "source-binding-test-revision",
        },
      },
    ]),
    resolveSourceBindingCandidates: vi.fn(async (_ctx, args) =>
      args.candidates.map((candidate: {
        documentId: string;
        binding: unknown;
      }) => ({
        ...candidate,
        sourceId: `src-${candidate.documentId}`,
      })),
    ),
  };
});
vi.mock("@/fn/certification/sources-mirror-core", () => ({
  mirrorCandidateSourcesForSubmission: vi.fn(),
}));
vi.mock("@/lib/isometric", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/isometric")>();
  return {
    ...actual,
    createDatapoint: vi.fn(),
    createGhgEntry: vi.fn(),
    reconcileDatapoint: vi.fn(),
    reconcileRemoval: vi.fn(),
  };
});
// All orchestrator steps share the client returned by the credential resolver.
const isometricClientFake = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  paginate: vi.fn(),
  paginateAll: vi.fn(),
}));
// The Phase 3 measurement-samples flag is a build-time const (false while the
// two sandbox confirms are pending). Tests that exercise the durability path
// expose it through a mutable getter and stub the POST-ing submitter.
const durabilityFlag = vi.hoisted(() => ({ live: false }));
vi.mock("@/lib/certification/durability-measurement-samples", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("@/lib/certification/durability-measurement-samples")
  >();
  return {
    ...actual,
    get DURABILITY_MEASUREMENT_SAMPLES_ENABLED() {
      return durabilityFlag.live;
    },
    submitDurabilityMeasurementSamples: vi.fn(),
  };
});

export function setDurabilityMeasurementSamplesEnabled(live: boolean): void {
  durabilityFlag.live = live;
}

import * as ledger from "@/data-access/certification";
import * as ledgerClaim from "@/data-access/certification-submissions";
import * as removalsDA from "@/data-access/certifier-removals";
import * as productionBatchesDA from "@/data-access/certifier-production-batches";
import * as biocharApplicationsDA from "@/data-access/certifier-biochar-applications";
import * as productionClaimReservations from "@/data-access/production-claim-reservations";
import * as biocharApplications from "@/fn/certification/biochar-applications";
import * as certifyContext from "@/lib/certification/certify-context-core";
import * as evidenceLedgers from "@/fn/certification/ensure-evidence-ledgers";
import * as sources from "@/lib/certification/source-candidates";
import * as sourcesMirror from "@/fn/certification/sources-mirror-core";
import * as isometric from "@/lib/isometric";
import { makeClaimSubmissionDraftFake } from "./fake-claim";
import { makeTemplate, TEMPLATE_ID } from "./submit-removal-templates";

export {
  isometricClientFake,
};
export {
  make1000YearSequestrationTemplate,
  makeSequestrationTemplate,
  makeTemplate,
  RTC_PRODUCT_MASS_ID,
  TEMPLATE_ID,
} from "./submit-removal-templates";

// ---------------------------------------------------------------------------
// Constants used by the fakes + assertions.
// ---------------------------------------------------------------------------

export const USER_ID = "user-test-1";
export const FACILITY_ID = "fac-test-1";
export const REMOVAL_ID = "rem-test-1";
export const CREDIT_BATCH_ID = "cb-test-1";
export const APPLICATION_ID = "app-test-1";
export const PRODUCTION_RUN_ID = "pr-test-1";
export const EXTERNAL_PROJECT_ID = "prj_test_1";

export const EXTERNAL_FACILITY_ID = "fcl_test_1";
export const EXTERNAL_FEEDSTOCK_TYPE_ID = "ftt_test_1";
export const EXTERNAL_PRODUCTION_BATCH_ID = "ptb_test_1";

export const ORIGINAL_BIOCHAR_MASS_KG = 1000;
export const CHANGED_BIOCHAR_MASS_KG = 1500;

export function makeInventorySourceDocument(documentId: string) {
  return {
    documentId,
    binding: {
      nomaRole: "inventory" as const,
      nomaRoleLabel: "Inventory",
      lineage: {
        entityType: "application",
        entityId: APPLICATION_ID,
        entityLabel: "Application APP-TEST-001",
      },
      intendedTarget: {
        kind: "sequestration" as const,
        groupKey: "co2-stored" as const,
        inputKey: "product_mass" as const,
      },
      mappingRevision: "source-binding-test-revision",
    },
  };
}

export function makeResolvedInventorySource(
  documentId: string,
  sourceId: string,
) {
  return {
    ...makeInventorySourceDocument(documentId),
    sourceId,
  };
}

// ---------------------------------------------------------------------------
// In-memory ledger simulator. Mirrors the (provider, submissionType,
// localEntityType, localEntityId) → versioned-row index that the real
// data-access layer reads through. Kept small on purpose — `submitRemoval`
// only ever exercises the latest-version lookup + insert/update transitions.
// ---------------------------------------------------------------------------

export let storedRows: CertificationSubmissionRow[];
let nextLedgerRowId = 1;
let storedRemovalStartedOn: string | null = null;
let storedRemovalCompletedOn: string | null = null;

export function setStoredRemovalReportingWindow(
  startedOn: string | null,
  completedOn: string | null,
): void {
  storedRemovalStartedOn = startedOn;
  storedRemovalCompletedOn = completedOn;
}

export function newLedgerRow(
  input: InsertDraftSubmissionInput,
): CertificationSubmissionRow {
  return {
    id: `sub-${nextLedgerRowId++}`,
    organizationId: TEST_ORG_ID,
    provider: input.provider,
    submissionType: input.submissionType,
    localEntityType: input.localEntityType,
    localEntityId: input.localEntityId,
    version: input.version,
    status: "draft",
    externalId: null,
    payloadSnapshot: input.payloadSnapshot as Record<string, unknown>,
    payloadHash: input.payloadHash,
    metadata: (input.metadata ?? null) as Record<string, unknown> | null,
    submittedAt: null,
    lockedAt: new Date(),
    supersededAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  } as CertificationSubmissionRow;
}

// ---------------------------------------------------------------------------
// Domain fixtures — templates live in ./submit-removal-templates; a single
// production run and mapping follow.
// ---------------------------------------------------------------------------

function makeBlueprints(): IsometricComponentBlueprint[] {
  return [
    {
      key: "carbon_rich_substance_sequestration",
      display_name: "Carbon-rich substance sequestration",
      description: "",
      inputs: [
        {
          input_key: "product_mass",
          quantity_kind: "mass",
          compatible_unit: "kg",
          data_shape: "SCALAR",
          description: "",
        },
      ],
    } as unknown as IsometricComponentBlueprint,
  ];
}

function makeMapping(): CertifierProjectRow {
  return {
    id: "cert-proj-1",
    externalFacilityId: EXTERNAL_FACILITY_ID,
    facilityId: FACILITY_ID,
    provider: "isometric",
    externalProjectId: EXTERNAL_PROJECT_ID,
    protocolSlug: "biochar",
    protocolVersion: "1.2",
    removalTemplateId: TEMPLATE_ID,
    webhookSecret: null,
    metadata: null,
    defaultSoilTemperatureC: 24.2,
    defaultSoilTemperatureSource: "Test dataset (annual mean)",
    createdAt: new Date(),
    updatedAt: new Date(),
  } as CertifierProjectRow;
}

export function makeRun(
  biocharMassKg: number,
): ProductionRun & { samples: Sample[] } {
  return {
    id: PRODUCTION_RUN_ID,
    code: "PR-TEST-001",
    facilityId: FACILITY_ID,
    reactorId: "rct-test-1",
    biocharDryMassKg: biocharMassKg,
    feedstockMassDryKg: 4000,
    dieselOperationLiters: 0,
    dieselGensetLiters: 0,
    preprocessingFuelLiters: 0,
    electricityKwh: 0,
    startTime: new Date("2026-01-01T00:00:00Z"),
    endTime: new Date("2026-01-31T23:59:59Z"),
    // Three eligible replicates (H/C_org < 0.5, O/C_org < 0.2) so the D3
    // durability gates pass. organicCarbonPercent stays 80 across replicates so
    // the weighted carbon datapoint magnitude is unchanged.
    samples: [
      {
        id: "smp-test-1",
        sampleCode: "SMP-TEST-1",
        samplingTime: new Date("2026-01-10T08:00:00.000Z"),
        productionRunId: PRODUCTION_RUN_ID,
        totalCarbonPercent: 81,
        organicCarbonPercent: 80,
        inorganicCarbonPercent: 1,
        sReflectanceFraction: 0.91,
        hToCOrgRatio: 0.4,
        oToCOrgRatio: 0.15,
        ashContentPercent: 5,
        moistureContentPercent: 10,
      } as unknown as Sample,
      {
        id: "smp-test-2",
        sampleCode: "SMP-TEST-2",
        samplingTime: new Date("2026-01-11T09:00:00.000Z"),
        productionRunId: PRODUCTION_RUN_ID,
        totalCarbonPercent: 81,
        organicCarbonPercent: 80,
        inorganicCarbonPercent: 1,
        sReflectanceFraction: 0.92,
        hToCOrgRatio: 0.41,
        oToCOrgRatio: 0.16,
        ashContentPercent: 5,
        moistureContentPercent: 10,
      } as unknown as Sample,
      {
        id: "smp-test-3",
        sampleCode: "SMP-TEST-3",
        samplingTime: new Date("2026-01-12T10:00:00.000Z"),
        productionRunId: PRODUCTION_RUN_ID,
        totalCarbonPercent: 81,
        organicCarbonPercent: 80,
        inorganicCarbonPercent: 1,
        sReflectanceFraction: 0.93,
        hToCOrgRatio: 0.39,
        oToCOrgRatio: 0.14,
        ashContentPercent: 5,
        moistureContentPercent: 10,
      } as unknown as Sample,
    ],
  } as unknown as ProductionRun & { samples: Sample[] };
}

// One credit batch pooling the removal's runs' samples (ADR 0016: the credit
// batch is the protocol production batch and the sampling unit).
export function makeBatchesWithSamples(
  runs: Array<ProductionRun & { samples: Sample[] }>,
): certifyContext.RemovalSubmissionContext["batchesWithSamples"] {
  return [
    {
      creditBatchId: CREDIT_BATCH_ID,
      creditBatchCode: "CB-TEST-001",
      startDate: "2026-01-01",
      endDate: "2026-01-31",
      facilityTimezone: "UTC",
      sampling: "sampled",
      durabilityOption: "200_year" as const,
      runs: runs.map((r) => ({
        id: r.id,
        code: r.code,
        biocharDryMassKg: r.biocharDryMassKg,
      })),
      samples: runs.flatMap((r) => r.samples),
    },
  ];
}

// Mirror what `buildRemovalContext` precomputes onto the context — the same
// pure gate engine at the credit-batch grain — so submitRemoval's fail-closed
// enforcement reads a faithfully-computed `durabilityGateBlockers` (the field
// it now blocks on, rather than recomputing inline).
export function durabilityBlockersFor(
  batches: certifyContext.RemovalSubmissionContext["batchesWithSamples"],
): string[] {
  return evaluateDurabilitySubmissionGates(
    batches.map((batch) => ({
      creditBatchId: batch.creditBatchId,
      creditBatchCode: batch.creditBatchCode,
      startDate: batch.startDate,
      endDate: batch.endDate,
      sampling: batch.sampling,
      replicates: batch.samples.map((s) => ({
        hToCOrgRatio: s.hToCOrgRatio,
        oToCOrgRatio: s.oToCOrgRatio,
      })),
      replicateProvenance: batch.samples.map((s) => ({
        sampleCode: s.sampleCode,
        productionRunId: s.productionRunId ?? null,
        samplingDay: null,
      })),
    })),
  ).blockers;
}

export function makeContext(
  biocharMassKg = ORIGINAL_BIOCHAR_MASS_KG,
  overrides: Partial<certifyContext.RemovalSubmissionContext> = {},
): certifyContext.RemovalSubmissionContext {
  const latest = storedLatest();
  const runs = [makeRun(biocharMassKg)];
  const batchesWithSamples = makeBatchesWithSamples(runs);
  return {
    facilityId: FACILITY_ID,
    facilityTimezone: overrides.facilityTimezone ?? "UTC",
    hasOrgCredentials: true,
    removalId: REMOVAL_ID,
    reportingWindowStartedOn: storedRemovalStartedOn,
    reportingWindowCompletedOn: storedRemovalCompletedOn,
    mapping: makeMapping(),
    project: { id: EXTERNAL_PROJECT_ID, name: "Test project" } as never,
    removalTemplate: makeTemplate(),
    templateBlockers: [],
    blueprintsForTemplate: makeBlueprints(),
    unbindableTemplateInputs: [],
    unresolvedBlueprintKeys: [],
    memberBatches: [{
      id: CREDIT_BATCH_ID,
      removalTemplateId: makeTemplate().id,
      code: "CB-TEST-001",
      startDate: "2026-07-01",
      endDate: "2026-07-31",
      appliedWeightTons: 1,
      appliedDryWeightTons: 1,
      durabilityOption: "1000_year",
      sampling: "sampled",
      feedstockType: {
        id: "feedstock-type-test",
        name: "Test pyrolysis feedstock",
        usage: "pyrolysis",
        isometricFeedstockTypeId: EXTERNAL_FEEDSTOCK_TYPE_ID,
      },
      productionRunCount: 1,
      applicationCount: 1,
    }],
    feedstockTypeMappingGaps: [],
    transportCoverage: {
      feedstock: {
        count: 0,
        entityIds: [],
        legIds: [],
        firstLegEntityId: null,
        aggregationWarning: null,
        vehicleAdvisories: [],
      },
      biochar: {
        count: 0,
        entityIds: [],
        legIds: [],
        firstLegEntityId: null,
        aggregationWarning: null,
        vehicleAdvisories: [],
      },
      sample: {
        count: 0,
        entityIds: [],
        legIds: [],
        firstLegEntityId: null,
        aggregationWarning: null,
        vehicleAdvisories: [],
      },
    },
    requiredTransportCategories: [],
    hasSubmittableRuns: true,
    productionReadinessGap: null,
    durabilityGateBlockers: durabilityBlockersFor(batchesWithSamples),
    futureDatedMeasurements: [],
    submissionWarnings: [],
    runSummary: {
      runCount: 1,
      totalBiocharOutputKg: biocharMassKg,
      appliedDryKg: biocharMassKg,
    },
    latestSubmission: latest,
    hasFinalizedSubmission: false,
    registryBoundaryOpened: false,
    deletionInProgress: false,
    linkedGhgStatement: null,
    isProduction: false,
    lineages: [makeLineage({ biocharMassKg })],
    runs,
    batchesWithSamples,
    attributionByRunId: new Map([[PRODUCTION_RUN_ID, 1]]),
    // §8.6.2 production-bucket claim state (issue #349) — default: unclaimed,
    // lineage matching the fixture's single run/application.
    memberBatchClaims: [
      {
        creditBatchId: CREDIT_BATCH_ID,
        code: "CB-TEST-001",
        durabilityOption: "200_year",
        claimedByRemovalId: null,
        productionRunIds: [PRODUCTION_RUN_ID],
        applicationIds: [APPLICATION_ID],
        applicationSlices: [{
          applicationId: APPLICATION_ID,
          allocatedWetMassKg: biocharMassKg,
          allocatedDryMassKg: biocharMassKg,
        }],
      },
    ],
    transportLegs: { feedstock: [], biochar: [], sample: [] },
    facilityReferenceSoilTemperature: {
      declaredSoilTemperatureC: 24.2,
      effectiveSoilTemperatureC: 24.2,
      source: "Test dataset (annual mean)",
      temperatureFloored: false,
      method:
        "Facility reference soil temperature (annual average; 7 °C floor): Test dataset (annual mean)",
      warnings: [],
    },
    ...overrides,
    get durabilityMeasurementSamplesEnabled() {
      return durabilityFlag.live;
    },
    lineSources: overrides.lineSources ?? reviewedTemplateSources(overrides.removalTemplate ?? makeTemplate()),
    submissionLineageBlockers: overrides.submissionLineageBlockers ?? [],
    durabilityConfigurationBlockers: overrides.durabilityConfigurationBlockers ?? [],
    entityReadinessGaps: overrides.entityReadinessGaps ?? [],
    supportingDocuments: overrides.supportingDocuments ?? {
      total: 1,
      mirrored: 1,
    },
  };
}

// One chain-of-custody lineage. The application date is deliberately AFTER the
// run window (Jan 2026) — §8.6.2 anchors the removal's `completed_on` on it
// (issue #320), so the fixture pins the production-end → application-date swap.
export function makeLineage(args: {
  applicationId?: string;
  code?: string;
  applicationDate?: Date;
  biocharMassKg?: number;
  lines?: import("@/data-access/chain-of-custody").ChainDeliveryLine[];
}): certifyContext.RemovalSubmissionContext["lineages"][number] {
  const biocharMassKg = args.biocharMassKg ?? ORIGINAL_BIOCHAR_MASS_KG;
  const lines = args.lines ?? [{ id: "line-1", binId: "bin-1", wetKg: biocharMassKg, dryKg: biocharMassKg,
    order: { id: "order-1", code: "OR-1", orderDate: new Date("2026-01-01"), quantityKg: biocharMassKg, href: "/orders" } }];
  return {
    facility: { id: FACILITY_ID, code: "F", name: "F" },
    application: {
      id: args.applicationId ?? APPLICATION_ID,
      code: args.code ?? "APP-TEST-001",
      applicationDate: args.applicationDate ?? new Date("2026-04-05T00:00:00Z"),
      biocharAppliedDryTons: biocharMassKg / 1000,
    } as never,
    delivery: { id: "del-1", code: "D-0012", customerLocationId: "location-1", lines, proofOfDeliveryCount: 1 } as never,
    order: lines[0].order,
    biocharProduct: { id: "bp-1" } as never,
    productionRun: { id: PRODUCTION_RUN_ID } as never,
    reactor: null,
    feedstocks: [],
    warnings: [],
  } as never;
}

// The fresh scope the post-claim re-assert (production-claim-gate) reads via
// resolveScopeForRemoval — claims + lineage fingerprint per member batch.
export function makeFreshScope(overrides: {
  claimedByRemovalId: string | null;
  productionRunIds?: string[];
  applicationIds?: string[];
}): Awaited<ReturnType<typeof certifyContext.resolveScopeForRemoval>> {
  return {
    facilityId: FACILITY_ID,
    removalId: REMOVAL_ID,
    removal: null,
    memberBatches: [
      {
        id: CREDIT_BATCH_ID,
      removalTemplateId: makeTemplate().id,
        code: "CB-TEST-001",
        productionRunIds: overrides.productionRunIds ?? [PRODUCTION_RUN_ID],
        applicationIds: overrides.applicationIds ?? [APPLICATION_ID],
        durabilityOption: "200_year",
        productionEmissionsClaimedByRemovalId: overrides.claimedByRemovalId,
      },
    ],
  } as never;
}

// Helper: latest row for THIS removal's submission key. The orchestrator's
// idempotency branching reads exactly this row.
function storedLatest(): CertificationSubmissionRow | null {
  const matching = storedRows.filter(
    (row) =>
      row.provider === "isometric" &&
      row.submissionType === "removal" &&
      row.localEntityType === "removal" &&
      row.localEntityId === REMOVAL_ID,
  );
  if (matching.length === 0) return null;
  return matching.sort((a, b) => b.version - a.version)[0];
}

// ---------------------------------------------------------------------------
// Wire the fakes onto the mocked modules.
// ---------------------------------------------------------------------------

beforeEach(() => {
  vi.resetAllMocks();
  storedRows = [];
  vi.mocked(ledgerClaim.markSubmissionAttemptStarted).mockImplementation(
    async (ctx, id, lockedAt) => markAttemptStartedFake(storedRows, ctx.organizationId, id, lockedAt),
  );
  nextLedgerRowId = 1;
  setStoredRemovalReportingWindow(null, null);
  durabilityFlag.live = false;
  vi.mocked(
    biocharApplicationsDA.getBiocharApplicationRegistryInputs,
  ).mockResolvedValue([
    {
      applicationId: APPLICATION_ID,
      applicationCode: "APP-TEST-001",
      applicationDate: new Date("2026-04-05T00:00:00Z"),
      appliedTonnes: 1,
      fieldSizeHa: 1,
      deliveryId: "del-1",
      deliveryCode: "DEL-TEST-001",
      deliveredWetMassKg: 1_000,
      facilityId: FACILITY_ID,
      certifierProjectId: "cert-proj-1",
      externalProjectId: EXTERNAL_PROJECT_ID,
      customerLocationId: "00000000-0000-4000-8000-000000000099",
      customerLocationName: "Test field",
      latitude: 46.948,
      longitude: 7.447,
    },
  ]);
  vi.mocked(
    biocharApplications.ensureRemovalBiocharApplications,
  ).mockResolvedValue();

  // The claim choreography is one mocked function backed by the in-memory
  // ledger + the real pure decision core; lock/CAS/re-resolution behavior
  // is the module's own concern (DB-backed tests).
  vi.mocked(ledgerClaim.claimSubmissionDraft).mockImplementation(
    makeClaimSubmissionDraftFake({
      latest: () => storedLatest(),
      insert: (input) => {
        const row = newLedgerRow(input);
        storedRows.push(row);
        return row;
      },
      resetToDraft: (rowId) => {
        const row = storedRows.find((r) => r.id === rowId);
        if (!row) throw new Error(`Test ledger missing row ${rowId}`);
        row.status = "draft";
        row.lockedAt = new Date();
        row.metadata = Object.fromEntries(
          Object.entries(row.metadata ?? {}).filter(
            ([key]) => !RETRY_CLEARED_METADATA_KEYS.has(key),
          ),
        );
        return row;
      },
    }),
  );
  vi.mocked(ledger.markSubmissionSubmitted).mockImplementation(
    async (_userId, id, args) => {
      const row = storedRows.find((r) => r.id === id);
      const ownsLock =
        !args.expectedLockedAt ||
        row?.lockedAt?.getTime() === args.expectedLockedAt.getTime();
      if (row?.status === "draft" && ownsLock) {
        row.status = "submitted";
        row.externalId = args.externalId;
        row.submittedAt = new Date();
        row.lockedAt = null;
        row.metadata = Object.fromEntries(
          Object.entries(row.metadata ?? {}).filter(
            ([key]) => !INTERRUPTION_METADATA_KEYS.has(key),
          ),
        );
      } else if (args.expectedLockedAt) {
        throw new Error("The submission changed before it could be finalized.");
      }
      if (args.supersedePreviousId) {
        const prev = storedRows.find((r) => r.id === args.supersedePreviousId);
        if (prev) {
          prev.status = "superseded";
          prev.supersededAt = new Date();
        }
      }
    },
  );
  vi.mocked(
    ledgerClaim.recordConfirmedSubmissionIdentity,
  ).mockImplementation(async (_ctx, id, args) => {
    const row = storedRows.find((candidate) => candidate.id === id);
    if (
      row?.status !== "draft" ||
      row.lockedAt?.getTime() !== args.expectedLockedAt.getTime()
    ) {
      return false;
    }
    row.externalId = args.externalId;
    row.metadata = {
      ...(row.metadata ?? {}),
      [SUBMISSION_METADATA_KEYS.externalMutation]: "confirmed",
    };
    return true;
  });
  vi.mocked(ledger.markSubmissionRejected).mockImplementation(
    async (_userId, id, args) => {
      const row = storedRows.find((r) => r.id === id);
      const ownsLock =
        !args.expectedLockedAt ||
        row?.lockedAt?.getTime() === args.expectedLockedAt.getTime();
      if (row?.status === "draft" && ownsLock) {
        // Mirrors rejectDraftSubmission: a definitive rejection leaves no
        // registry write in doubt, so the attempt markers are cleared.
        row.status = "rejected";
        row.lockedAt = null;
        row.metadata = {
          ...Object.fromEntries(
            Object.entries(row.metadata ?? {}).filter(
              ([key]) => !REJECTION_CLEARED_METADATA_KEYS.has(key),
            ),
          ),
          [SUBMISSION_METADATA_KEYS.lastError]: args.errorMessage,
        };
      }
    },
  );
  vi.mocked(productionClaimReservations.reserveProductionEmissionsClaims).mockImplementation(async (_ctx, { submissionId }) => {
    const row = storedRows.find(candidate => candidate.id === submissionId);
    return !row?.externalId && !BLOCKING_EXTERNAL_MUTATIONS.has(getMetadataValue(row?.metadata, SUBMISSION_METADATA_KEYS.externalMutation));
  });
  vi.mocked(
    productionClaimReservations.rejectSubmissionAndReleaseProductionClaims,
  ).mockImplementation(async (ctx, args) => {
    // Mirrors the real reject+release: a possible or confirmed external
    // mutation leaves the row alone; otherwise only the exact draft attempt is
    // rejected (the fake rejection checks draft status and lock ownership).
    const row = storedRows.find((candidate) => candidate.id === args.submissionId);
    const mutation = getMetadataValue(row?.metadata, SUBMISSION_METADATA_KEYS.externalMutation);
    const canClear = args.mutationFreeAttempt && row?.status === "draft" &&
      row.lockedAt?.getTime() === args.expectedLockedAt.getTime() &&
      !row.externalId && mutation === "possible";
    if (BLOCKING_EXTERNAL_MUTATIONS.has(mutation) && !canClear) return;
    await ledger.markSubmissionRejected(ctx, args.submissionId, {
      errorMessage: args.errorMessage,
      expectedLockedAt: args.expectedLockedAt,
    });
  });
  vi.mocked(ledgerClaim.markSubmissionInterrupted).mockImplementation(
    async (_userId, id, args) => {
      const row = storedRows.find((r) => r.id === id);
      const ownsLock =
        row?.lockedAt?.getTime() === args.expectedLockedAt.getTime();
      if (row?.status === "draft" && ownsLock) {
        row.metadata = {
          ...(row.metadata ?? {}),
          [SUBMISSION_METADATA_KEYS.lastError]: args.errorMessage,
          [SUBMISSION_METADATA_KEYS.lastAttemptOutcome]:
            SUBMISSION_ATTEMPT_OUTCOMES.interrupted,
          [SUBMISSION_METADATA_KEYS.externalMutation]: args.externalMutation,
        };
        return true;
      }
      return false;
    },
  );
  vi.mocked(ledger.retireStaleSubmissionDraft).mockImplementation(
    async (ctx, id, { expectedLockedAt }) => {
      const row = storedRows.find((r) => r.id === id && r.organizationId === ctx.organizationId);
      if (row?.status === "draft" && row.lockedAt?.getTime() === expectedLockedAt.getTime() && row.externalId === null &&
        !BLOCKING_EXTERNAL_MUTATIONS.has(getMetadataValue(row.metadata, SUBMISSION_METADATA_KEYS.externalMutation))) {
        row.status = "superseded";
        row.supersededAt = new Date();
        row.lockedAt = null;
        return true;
      }
      return false;
    },
  );
  vi.mocked(ledger.appendSyncEvent).mockResolvedValue(undefined as never);
  vi.mocked(removalsDA.updateRemovalDates).mockImplementation(
    async (_ctx, _removalId, dates) => {
      storedRemovalStartedOn = dates.startedOn;
      storedRemovalCompletedOn = dates.completedOn;
    },
  );
  vi.mocked(evidenceLedgers.ensureEvidenceLedgersFromContext).mockResolvedValue(
    undefined,
  );
  vi.mocked(sources.collectCandidateDocumentIdsForRemoval).mockResolvedValue([
    "doc-test-1",
  ]);
  vi.mocked(sources.resolveSourceIdsForRemoval).mockResolvedValue([
    "src-test-1",
  ]);
  vi.mocked(
    sources.collectCandidateSourceDocumentsForRemoval,
  ).mockResolvedValue([makeInventorySourceDocument("doc-test-1")]);
  vi.mocked(sources.resolveSourceBindingCandidates).mockResolvedValue([
    makeResolvedInventorySource("doc-test-1", "src-test-1"),
  ]);
  vi.mocked(
    sourcesMirror.mirrorCandidateSourcesForSubmission,
  ).mockResolvedValue(undefined);
  // §8.6.2 fresh-read re-assert (production-claim-gate): after the draft
  // claim, submitRemoval re-reads the removal scope (claims + lineage
  // fingerprint) through resolveScopeForRemoval. Default: unclaimed,
  // lineage matching makeContext; the TOCTOU tests override per-test.
  vi.mocked(certifyContext.resolveScopeForRemoval).mockResolvedValue(
    makeFreshScope({ claimedByRemovalId: null }),
  );

  vi.mocked(isometric.reconcileDatapoint).mockResolvedValue({ found: false });
  vi.mocked(isometric.reconcileRemoval).mockResolvedValue({ found: false });

  // Production-batch registration (#630): unregistered by default, so a
  // durability submit POSTs once and journals the returned `ptb_…`.
  vi.mocked(
    productionBatchesDA.getProductionBatchRegistryInputs,
  ).mockResolvedValue([
    {
      creditBatchId: CREDIT_BATCH_ID,
      creditBatchCode: "CB-TEST-001",
      // Same window as makeBatchesWithSamples for this credit batch: nothing
      // derives one from the other today, and matching them keeps a future
      // wiring change from passing on a coincidence.
      startDate: "2026-01-01",
      endDate: "2026-01-31",
      startedAt: "2026-01-01T00:00:00.000Z",
      endedAt: "2026-01-31T23:59:59.000Z",
      externalProjectId: EXTERNAL_PROJECT_ID,
      externalFacilityId: EXTERNAL_FACILITY_ID,
      isometricFeedstockTypeId: EXTERNAL_FEEDSTOCK_TYPE_ID,
      totalDryMassKg: ORIGINAL_BIOCHAR_MASS_KG,
      runsMissingDryMass: 0,
      runsMissingEndTime: 0,
      latestEndingRunCode: "RUN-LAST",
    },
  ]);
  vi.mocked(
    productionBatchesDA.getProductionBatchRegistrations,
  ).mockResolvedValue([]);
  vi.mocked(
    productionBatchesDA.upsertProductionBatchRegistration,
  ).mockImplementation(
    async (_ctx, input) =>
      ({
        ...input,
        id: "cpb-test-1",
        organizationId: TEST_ORG_ID,
        provider: "isometric",
        createdAt: new Date(),
        updatedAt: new Date(),
      }) as never,
  );
  isometricClientFake.paginate.mockImplementation(async function* () {});
  isometricClientFake.paginateAll.mockResolvedValue([]);
  isometricClientFake.post.mockImplementation(
    async (_path: string, body: { supplier_reference_id: string }) => ({
      id: EXTERNAL_PRODUCTION_BATCH_ID,
      ...body,
    }),
  );
});

// Returns a unique fake external id per HTTP call so the orchestrator's
// per-call recording can be inspected by id.
export function fakeExternalIds(prefix: string): () => Promise<{ id: string }> {
  let n = 0;
  return async () => ({ id: `${prefix}_${++n}` });
}
