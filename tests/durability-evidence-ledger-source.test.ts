import { makeTestOrgContext, TEST_ORG_ID } from "./helpers/test-org";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RemovalSubmissionContext } from "@/lib/certification/certify-context-core";

const USER = "user-1";
const REMOVAL = "removal-1";
const BATCH = "batch-1";
const FACILITY = "facility-1";

const ledgerDbMocks = vi.hoisted(() => {
  const tx = { execute: vi.fn(async () => ({ rows: [] })) };
  return {
    transaction: vi.fn(
      async (fn: (txArg: typeof tx) => Promise<unknown>) => fn(tx),
    ),
  };
});

vi.mock("@/db", () => ({
  db: { transaction: ledgerDbMocks.transaction },
  withDedicatedLockConnection: ledgerDbMocks.transaction,
}));
vi.mock("@/lib/certification/submission-lock", () => ({
  acquireCertificationArtifactLocksSorted: vi.fn(async () => {}),
}));
vi.mock("@/lib/certification/certify-context-core", () => ({
  loadRemovalSubmissionContext: vi.fn(),
}));
vi.mock("@/lib/certification/evidence-ledger/durability-pdf", () => ({
  renderDurabilityLedgerPdf: vi.fn(async () => Buffer.from("%PDF-fake")),
}));
vi.mock("@/lib/certification/evidence-ledger/durability-1000-pdf", () => ({
  renderThousandYearDurabilityLedgerPdf: vi.fn(async () =>
    Buffer.from("%PDF-fake-1000"),
  ),
}));
vi.mock("@/lib/certification/evidence-ledger/durability-build-model", () => ({
  buildDurabilityLedgerModel: vi.fn(() => ({
    organizationName: "Example Carbon",
    memberBatchCodes: "CB-26-001",
    facilityName: "Dark Earth Hub",
    externalProjectId: "prj_TEST",
    generatedAtIso: "2026-07-13T00:00:00.000Z",
    batches: [{ creditBatchId: BATCH }],
    soil: {},
    eligibleBatchCount: 1,
    totalReplicates: 3,
  })),
}));
vi.mock(
  "@/lib/certification/evidence-ledger/durability-1000-build-model",
  () => ({
    buildThousandYearDurabilityLedgerModel: vi.fn(() => ({
      organizationName: "Example Carbon",
      memberBatchCodes: "CB-26-001",
      facilityName: "Dark Earth Hub",
      externalProjectId: "prj_TEST",
      generatedAtIso: "2026-07-13T00:00:00.000Z",
      batches: [{ creditBatchId: BATCH }],
      totalReplicates: 3,
    })),
  }),
);
vi.mock("@/data-access/certification-submissions", () => ({
  getLatestSubmission: vi.fn(async () => null),
}));
vi.mock("@/data-access/organizations", () => ({
  getActiveOrganization: vi.fn(async () => ({ id: TEST_ORG_ID, name: "Example Carbon" })),
}));
vi.mock("@/data-access/facilities", () => ({
  getFacilityById: vi.fn(async () => ({ id: FACILITY, name: "Dark Earth Hub" })),
}));
vi.mock("@/data-access/documents", () => ({
  listDocumentsByKindForRemoval: vi.fn(async () => []),
  insertDocument: vi.fn(async (_ctx: unknown, row: Record<string, unknown>) => ({
    ...row,
    id: "doc-new",
  })),
  deleteDocumentRow: vi.fn(async () => null),
}));
vi.mock("@/data-access/certifier-document-uploads", () => ({
  getDocumentUploadByDocument: vi.fn(async () => null),
  deleteDocumentUploadByDocument: vi.fn(async () => {}),
}));
vi.mock("@/fn/certification/sources-mirror-core", () => ({
  mirrorDocumentToSourceForUser: vi.fn(async () => ({
    externalDocumentId: "src-new",
    isPublic: false,
    recovered: false,
  })),
}));

const putObject = vi.fn(async () => {});
const deleteObject = vi.fn(async () => {});
vi.mock("@/lib/storage", () => ({
  getStorageProvider: vi.fn(() => ({
    name: "local-fs",
    bucket: "local-fs",
    putObject,
    deleteObject,
  })),
}));

import {
  deleteDocumentRow,
  insertDocument,
  listDocumentsByKindForRemoval,
} from "@/data-access/documents";
import { getLatestSubmission } from "@/data-access/certification-submissions";
import { deleteDocumentUploadByDocument } from "@/data-access/certifier-document-uploads";
import { buildDurabilityLedgerModel } from "@/lib/certification/evidence-ledger/durability-build-model";
import { renderDurabilityLedgerPdf } from "@/lib/certification/evidence-ledger/durability-pdf";
import { renderThousandYearDurabilityLedgerPdf } from "@/lib/certification/evidence-ledger/durability-1000-pdf";
import { mirrorDocumentToSourceForUser } from "@/fn/certification/sources-mirror-core";
import { ensureDurabilityEvidenceLedgerSourceFromContext } from "@/fn/certification/durability-evidence-ledger";
import { getActiveOrganization } from "@/data-access/organizations";
import { buildThousandYearDurabilityLedgerModel } from "@/lib/certification/evidence-ledger/durability-1000-build-model";
import {
  CURRENT_SEQUESTRATION_BLUEPRINT_1000_YEAR,
  DEPRECATED_SEQUESTRATION_BLUEPRINT_1000_YEAR,
} from "@/lib/isometric/storage-blueprints";
import { CURRENT_1000_YEAR_PREVIEW_FORMULA_VERSION } from "@/lib/calculations/biochar-removal";

function context(args: {
  durabilityOption: "200_year" | "1000_year";
  hasSoilReference: boolean;
}): RemovalSubmissionContext {
  return {
    facilityTimezone: "UTC",
    facilityId: FACILITY,
    removalId: REMOVAL,
    mapping: { externalProjectId: "prj_TEST" },
    memberBatches: [{ id: BATCH, code: "CB-26-001" }],
    batchesWithSamples: [
      {
        creditBatchId: BATCH,
        creditBatchCode: "CB-26-001",
        durabilityOption: args.durabilityOption,
        samples: [],
        runs: [],
      },
    ],
    attributionByRunId: new Map(),
    facilityReferenceSoilTemperature: args.hasSoilReference
      ? {
          declaredSoilTemperatureC: 12,
          effectiveSoilTemperatureC: 12,
          temperatureFloored: false,
          source: "Test reference",
          method: "Test method",
          warnings: [],
        }
      : null,
  } as unknown as RemovalSubmissionContext;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(listDocumentsByKindForRemoval).mockResolvedValue([
    {
      id: "doc-old",
      storageKey: "durability-evidence/old.pdf",
      metadata: {
        kind: "durability_evidence_ledger",
        removalId: REMOVAL,
        contentHash: "stale",
      },
    } as never,
  ]);
});

describe("ensureDurabilityEvidenceLedgerSourceFromContext", () => {
  it("generates the ledger for a 200-year facility with a soil reference", async () => {
    const result = await ensureDurabilityEvidenceLedgerSourceFromContext(
      makeTestOrgContext(USER),
      REMOVAL,
      context({ durabilityOption: "200_year", hasSoilReference: true }),
    );

    expect(result).toMatchObject({ status: "created", documentId: "doc-new" });
    expect(renderDurabilityLedgerPdf).toHaveBeenCalledOnce();
    expect(getActiveOrganization).toHaveBeenCalledWith(makeTestOrgContext(USER));
    expect(mirrorDocumentToSourceForUser).toHaveBeenCalledWith(
      makeTestOrgContext(USER),
      {
        removalId: REMOVAL,
        documentId: "doc-new",
      },
      { enforceRemovalLifecycle: false },
    );
  });

  it("generates a 1000-year durability ledger without a soil reference", async () => {
    const result = await ensureDurabilityEvidenceLedgerSourceFromContext(
      makeTestOrgContext(USER),
      REMOVAL,
      context({ durabilityOption: "1000_year", hasSoilReference: false }),
    );

    expect(result).toMatchObject({ status: "created", documentId: "doc-new" });
    expect(renderDurabilityLedgerPdf).not.toHaveBeenCalled();
    expect(renderThousandYearDurabilityLedgerPdf).toHaveBeenCalledOnce();
    expect(buildThousandYearDurabilityLedgerModel).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationName: "Example Carbon",
        componentKey: CURRENT_SEQUESTRATION_BLUEPRINT_1000_YEAR,
      }),
    );
    expect(insertDocument).toHaveBeenCalledWith(
      makeTestOrgContext(USER),
      expect.objectContaining({
        metadata: expect.objectContaining({
          componentKey: CURRENT_SEQUESTRATION_BLUEPRINT_1000_YEAR,
          formulaVersion: CURRENT_1000_YEAR_PREVIEW_FORMULA_VERSION,
        }),
      }),
    );
    expect(mirrorDocumentToSourceForUser).toHaveBeenCalledWith(
      makeTestOrgContext(USER),
      {
        removalId: REMOVAL,
        documentId: "doc-new",
      },
      { enforceRemovalLifecycle: false },
    );
  });

  it("uses current semantics when superseding a historical submission", async () => {
    const ctx = context({ durabilityOption: "1000_year", hasSoilReference: false });
    ctx.latestSubmission = {
      payloadSnapshot: {
        semantic: {
          sequestrationTemplate: [
            { blueprintKey: DEPRECATED_SEQUESTRATION_BLUEPRINT_1000_YEAR },
          ],
        },
      },
    } as never;

    await ensureDurabilityEvidenceLedgerSourceFromContext(
      makeTestOrgContext(USER),
      REMOVAL,
      ctx,
    );

    expect(buildThousandYearDurabilityLedgerModel).toHaveBeenCalledWith(
      expect.objectContaining({
        componentKey: CURRENT_SEQUESTRATION_BLUEPRINT_1000_YEAR,
      }),
    );
  });

  // Both the empty-model path and the direct retirement (no soil reference) stop for a plain draft.
  it.each([true, false])("leaves the durability ledger alone while the latest submission is a plain draft (soil reference: %s)", async (hasSoilReference) => {
    vi.mocked(buildDurabilityLedgerModel).mockReturnValueOnce({ batches: [] } as never);
    vi.mocked(getLatestSubmission).mockResolvedValueOnce({
      status: "draft",
      payloadSnapshot: { semantic: { candidateSources: [{ documentId: "doc-old", binding: null }] } },
    } as never);

    const result = await ensureDurabilityEvidenceLedgerSourceFromContext(
      makeTestOrgContext(USER), REMOVAL, context({ durabilityOption: "200_year", hasSoilReference }),
    );

    expect(result).toEqual({ status: "skipped", reason: "draft-resends-snapshot" });
    expect(renderDurabilityLedgerPdf).not.toHaveBeenCalled();
    expect(deleteDocumentUploadByDocument).not.toHaveBeenCalled();
    expect(deleteDocumentRow).not.toHaveBeenCalled();
    expect(deleteObject).not.toHaveBeenCalled();
  });

  it("retires stale durability evidence when there are no sampled batches", async () => {
    const ctx = context({ durabilityOption: "200_year", hasSoilReference: true });
    ctx.batchesWithSamples = [];

    const result = await ensureDurabilityEvidenceLedgerSourceFromContext(
      makeTestOrgContext(USER),
      REMOVAL,
      ctx,
    );

    expect(result).toEqual({ status: "skipped", reason: "no-samples" });
    expect(renderDurabilityLedgerPdf).not.toHaveBeenCalled();
    expect(deleteDocumentRow).toHaveBeenCalledWith(
      makeTestOrgContext(USER),
      "doc-old",
      "form",
    );
  });

  it("retires stale durability evidence when the soil reference is absent", async () => {
    const result = await ensureDurabilityEvidenceLedgerSourceFromContext(
      makeTestOrgContext(USER),
      REMOVAL,
      context({ durabilityOption: "200_year", hasSoilReference: false }),
    );

    expect(result).toEqual({ status: "skipped", reason: "no-soil-reference" });
    expect(renderDurabilityLedgerPdf).not.toHaveBeenCalled();
    expect(deleteDocumentRow).toHaveBeenCalledWith(
      makeTestOrgContext(USER),
      "doc-old",
      "form",
    );
    expect(deleteObject).toHaveBeenCalledWith("durability-evidence/old.pdf");
  });
});
