import { makeTestOrgContext, TEST_ORG_ID } from "./helpers/test-org";
/**
 * Core-logic tests for `ensureTransportEvidenceLedgerSourceFromContext` — the
 * generate → store → mirror → supersede flow that rides into a removal's
 * `source_ids` on submit. All boundaries (renderer, storage, documents
 * data-access, mirror) are faked; the real content-hash + reuse/supersede
 * branching runs. Covers: fresh create, identical-content reuse (no-op),
 * changed-content supersede (retire prior), legs-removed, and no-mapping skip.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TransportLeg } from "@/db/schema";
import type { RemovalSubmissionContext } from "@/lib/certification/certify-context-core";

const USER = "user-1";
const REMOVAL = "removal-1";
const BATCH = "batch-1";
const FACILITY = "facility-1";

const ledgerDbMocks = vi.hoisted(() => {
  const tx = { execute: vi.fn(async () => ({ rows: [] })) };
  return {
    tx,
    transaction: vi.fn(
      async (fn: (txArg: typeof tx) => Promise<unknown>) => fn(tx),
    ),
  };
});

// ── Boundary mocks ───────────────────────────────────────────────────────────
vi.mock("@/db", () => ({
  db: {
    transaction: ledgerDbMocks.transaction,
  },
  withDedicatedLockConnection: ledgerDbMocks.transaction,
}));
vi.mock("@/lib/certification/submission-lock", () => ({
  acquireCertificationArtifactLocksSorted: vi.fn(async () => {}),
}));
vi.mock("@/lib/certification/certify-context-core", () => ({
  loadRemovalSubmissionContext: vi.fn(),
}));
vi.mock("@/lib/certification/evidence-ledger/pdf", () => ({
  renderEvidenceLedgerPdf: vi.fn(async () => Buffer.from("%PDF-fake")),
}));
vi.mock("@/data-access/organizations", () => ({
  getActiveOrganization: vi.fn(async () => ({ id: TEST_ORG_ID, name: "Example Carbon" })),
}));
vi.mock("@/data-access/facilities", () => ({
  getFacilityById: vi.fn(async () => ({ id: FACILITY, name: "Dark Earth Hub" })),
}));
vi.mock("@/data-access/documents", () => ({
  listDocumentsByKindForRemoval: vi.fn(async () => []),
  insertDocument: vi.fn(async (_userId: string, row: Record<string, unknown>) => ({
    ...row,
    id: "doc-new",
  })),
  deleteDocumentRow: vi.fn(async () => null),
}));
vi.mock("@/data-access/certifier-document-uploads", () => ({
  getDocumentUploadByDocument: vi.fn(async () => null),
  deleteDocumentUploadByDocument: vi.fn(async () => {}),
}));
vi.mock("@/data-access/certification-submissions", () => ({
  getLatestSubmission: vi.fn(async () => null),
}));
vi.mock("@/fn/certification/sources-mirror-core", () => ({
  mirrorDocumentToSourceForUser: vi.fn(async () => ({
    externalDocumentId: "src_new",
    isPublic: false,
    recovered: false,
  })),
}));

const putObject = vi.fn(
  async (key: string, body: Buffer, contentType: string) => {
    void key;
    void body;
    void contentType;
  },
);
const deleteObject = vi.fn(async (key: string) => {
  void key;
});
vi.mock("@/lib/storage", () => ({
  getStorageProvider: vi.fn(() => ({
    name: "local-fs",
    bucket: "local-fs",
    putObject,
    deleteObject,
  })),
}));

import {
  listDocumentsByKindForRemoval,
  insertDocument,
  deleteDocumentRow,
} from "@/data-access/documents";
import {
  getDocumentUploadByDocument,
  deleteDocumentUploadByDocument,
} from "@/data-access/certifier-document-uploads";
import { getActiveOrganization } from "@/data-access/organizations";
import { getLatestSubmission } from "@/data-access/certification-submissions";
import { renderEvidenceLedgerPdf } from "@/lib/certification/evidence-ledger/pdf";
import { acquireCertificationArtifactLocksSorted } from "@/lib/certification/submission-lock";
import { mirrorDocumentToSourceForUser } from "@/fn/certification/sources-mirror-core";
import { ensureTransportEvidenceLedgerSourceFromContext } from "@/fn/certification/evidence-ledger";
import { EvidenceLedgerRetirementError } from "@/fn/certification/evidence-ledger-core";

// ── Fixtures ─────────────────────────────────────────────────────────────────
function frozenLedgerCandidate(documentId: string) {
  return {
    documentId,
    binding: {
      nomaRole: "transport_evidence_ledger",
      nomaRoleLabel: "Transport evidence ledger",
      lineage: { entityType: "credit_batch", entityId: BATCH, entityLabel: "Credit batch CB-26-001" },
      intendedTarget: {
        kind: "ordinary",
        groupKey: "biomass-feedstock-transport",
        componentBlueprintKey: "mass_distance_based_ci_emissions",
        inputKey: "mass_distance",
        optionalInTemplate: true,
      },
      mappingRevision: "source-bindings-v1",
    },
    biocharApplicationId: null,
  };
}

function leg(distanceKm: number, loadMassKg: number): TransportLeg {
  return {
    id: "leg-x",
    entityType: "feedstock",
    entityId: "ent-x",
    originName: "Origin Co.",
    originGpsLatitude: -3.286,
    originGpsLongitude: 37.157,
    destinationName: "Facility",
    destinationGpsLatitude: -3.348,
    destinationGpsLongitude: 37.34,
    distanceKm,
    distanceSource: "map_estimate",
    transportMethodType: "road",
    vehicleType: "Heavy truck",
    modelYear: null,
    loadMassKg,
    calculationMethodType: "distance_based",
    isDerived: true,
  } as unknown as TransportLeg;
}

function ctx(overrides?: {
  mapping?: unknown;
  legs?: { feedstock: TransportLeg[]; biochar: TransportLeg[]; sample: TransportLeg[] };
}): RemovalSubmissionContext {
  return {
    facilityTimezone: "UTC",
    facilityId: FACILITY,
    removalId: REMOVAL,
    mapping:
      overrides?.mapping === undefined
        ? { externalProjectId: "prj_TEST" }
        : overrides.mapping,
    memberBatches: [{ id: BATCH, code: "CB-26-001" }],
    // Biochar transport legs already carry their attributed delivery loads.
    runSummary: {
      runCount: 1,
      totalBiocharOutputKg: 1000,
      appliedDryKg: 1000,
    },
    removalTemplate: { groups: [{ key: "biomass-feedstock-transport", components: [{ id: "feed", display_name: "Feedstock", blueprint_key: "mass_distance_based_ci_emissions", inputs: [{ type: "monitored", input_key: "mass_distance" }] }] }] },
    lineSources: { feed: { origin: "reviewed", scope: "operating", automaticSource: "feedstock-transport", entryPolicy: "none" } },
    transportLegs: overrides?.legs ?? {
      feedstock: [leg(34, 4500)],
      biochar: [],
      sample: [],
    },
  } as unknown as RemovalSubmissionContext;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(listDocumentsByKindForRemoval).mockResolvedValue([]);
  vi.mocked(getLatestSubmission).mockResolvedValue(null);
  vi.mocked(getDocumentUploadByDocument).mockResolvedValue(null);
  vi.mocked(deleteDocumentUploadByDocument).mockResolvedValue(undefined);
  vi.mocked(renderEvidenceLedgerPdf).mockResolvedValue(Buffer.from("%PDF-fake"));
  vi.mocked(acquireCertificationArtifactLocksSorted).mockResolvedValue(undefined);
  vi.mocked(insertDocument).mockImplementation(
    async (_ctx, row: Record<string, unknown>) =>
      ({ ...row, id: "doc-new" }) as never,
  );
  vi.mocked(mirrorDocumentToSourceForUser).mockResolvedValue({
    externalDocumentId: "src_new",
    isPublic: false,
    recovered: false,
  });
});

describe("ensureTransportEvidenceLedgerSourceFromContext", () => {
  it("creates a fresh ledger document, stores it, and mirrors it", async () => {
    const result = await ensureTransportEvidenceLedgerSourceFromContext(
      makeTestOrgContext(USER),
      REMOVAL,
      ctx(),
    );

    expect(renderEvidenceLedgerPdf).toHaveBeenCalledOnce();
    expect(getActiveOrganization).toHaveBeenCalledWith(makeTestOrgContext(USER));
    expect(renderEvidenceLedgerPdf).toHaveBeenCalledWith(expect.objectContaining({ organizationName: "Example Carbon" }));
    expect(putObject).toHaveBeenCalledOnce();
    const [key, body, contentType] = putObject.mock.calls[0];
    expect(key).toMatch(
      new RegExp(`^org/${TEST_ORG_ID}/transport-evidence/${FACILITY}/${REMOVAL}/[a-f0-9]{64}\\.pdf$`),
    );
    expect(Buffer.isBuffer(body)).toBe(true);
    expect(contentType).toBe("application/pdf");

    const insertedRow = vi.mocked(insertDocument).mock.calls[0][1] as Record<
      string,
      unknown
    >;
    expect(insertedRow.entityType).toBe("credit_batch");
    expect(insertedRow.entityId).toBe(BATCH);
    expect(insertedRow.documentType).toBe("pdf");
    expect(insertedRow.storageProvider).toBe("local-fs");
    expect(insertedRow.storageBucket).toBe("local-fs");
    expect(insertedRow.visibility).toBe("private");
    expect(insertedRow.uploadStatus).toBe("uploaded");
    expect(insertedRow.mimeType).toBe("application/pdf");
    const meta = insertedRow.metadata as Record<string, unknown>;
    expect(meta.kind).toBe("transport_evidence_ledger");
    expect(meta.removalId).toBe(REMOVAL);
    expect(meta.componentId).toBe("feed");
    expect(meta.groupKey).toBe("biomass-feedstock-transport");
    expect(typeof meta.contentHash).toBe("string");

    expect(mirrorDocumentToSourceForUser).toHaveBeenCalledWith(
      makeTestOrgContext(USER),
      { removalId: REMOVAL, documentId: "doc-new" },
      { enforceRemovalLifecycle: false },
    );

    expect(result[0]).toMatchObject({
      status: "created",
      documentId: "doc-new",
      externalSourceId: "src_new",
    });
    expect(ledgerDbMocks.transaction).toHaveBeenCalledOnce();
    expect(acquireCertificationArtifactLocksSorted).toHaveBeenCalledWith(
      ledgerDbMocks.tx,
      [
        {
          provider: "isometric",
          localEntityType: "removal",
          localEntityId: REMOVAL,
        },
      ],
    );
    expect(deleteDocumentRow).not.toHaveBeenCalled();
  });

  it("reuses an identical-content ledger that is already mirrored (no-op)", async () => {
    // Phase 1: a fresh create captures the real content hash for these legs.
    const [created] = await ensureTransportEvidenceLedgerSourceFromContext(
      makeTestOrgContext(USER),
      REMOVAL,
      ctx(),
    );
    expect(created.status).toBe("created");
    const hash = (created as { contentHash: string }).contentHash;

    // Phase 2: a prior doc with that exact hash exists and is mirrored.
    vi.clearAllMocks();
    vi.mocked(listDocumentsByKindForRemoval).mockResolvedValue([
      {
        id: "doc-prior",
        storageKey: "transport-evidence/old.pdf",
        metadata: { kind: "transport_evidence_ledger", removalId: REMOVAL, componentId: "feed", contentHash: hash },
      } as never,
    ]);
    vi.mocked(getDocumentUploadByDocument).mockResolvedValue({
      externalDocumentId: "src_prior",
    } as never);

    const result = await ensureTransportEvidenceLedgerSourceFromContext(
      makeTestOrgContext(USER),
      REMOVAL,
      ctx(),
    );

    expect(result[0]).toMatchObject({
      status: "reused",
      documentId: "doc-prior",
      externalSourceId: "src_prior",
    });
    expect(renderEvidenceLedgerPdf).not.toHaveBeenCalled();
    expect(putObject).not.toHaveBeenCalled();
    expect(insertDocument).not.toHaveBeenCalled();
    expect(mirrorDocumentToSourceForUser).not.toHaveBeenCalled();
    // Only one prior, and it's the kept one → nothing retired.
    expect(deleteDocumentRow).not.toHaveBeenCalled();
  });

  it("supersedes a changed-content prior: new doc + retire the stale one", async () => {
    vi.mocked(listDocumentsByKindForRemoval).mockResolvedValue([
      {
        id: "doc-old",
        storageKey: "transport-evidence/old-hash.pdf",
        metadata: { kind: "transport_evidence_ledger", removalId: REMOVAL, contentHash: "stale" },
      } as never,
    ]);

    const result = await ensureTransportEvidenceLedgerSourceFromContext(
      makeTestOrgContext(USER),
      REMOVAL,
      ctx(),
    );

    expect(result[0]).toMatchObject({ status: "created", documentId: "doc-new" });
    expect(renderEvidenceLedgerPdf).toHaveBeenCalledOnce();
    expect(insertDocument).toHaveBeenCalledOnce();
    // Retire order: mapping first (FK is RESTRICT), then row, then bytes.
    expect(deleteDocumentUploadByDocument).toHaveBeenCalledWith(
      makeTestOrgContext(USER),
      "isometric",
      "doc-old",
    );
    expect(deleteDocumentRow).toHaveBeenCalledWith(makeTestOrgContext(USER), "doc-old", "form");
    expect(deleteObject).toHaveBeenCalledWith("transport-evidence/old-hash.pdf");
  });

  // #1775: a draft retry sends its stored snapshot, so the ledgers it names must survive a content change.
  it.each([
    { status: "draft" as const, retired: false },
    { status: "submitted" as const, retired: true },
  ])("retires a changed prior only when no live draft snapshot names it ($status)", async ({ status, retired }) => {
    vi.mocked(listDocumentsByKindForRemoval).mockResolvedValue([
      {
        id: "doc-old",
        storageKey: "transport-evidence/old-hash.pdf",
        metadata: { kind: "transport_evidence_ledger", removalId: REMOVAL, componentId: "feed", contentHash: "stale" },
      } as never,
    ]);
    vi.mocked(getLatestSubmission).mockResolvedValue({
      status,
      metadata: {},
      payloadSnapshot: { semantic: { candidateSources: [frozenLedgerCandidate("doc-old")] } },
    } as never);

    const [result] = await ensureTransportEvidenceLedgerSourceFromContext(makeTestOrgContext(USER), REMOVAL, ctx());

    expect(result).toMatchObject({ status: "created", documentId: "doc-new" });
    const retiredIds = vi.mocked(deleteDocumentRow).mock.calls.map(([, id]) => id);
    const unmappedIds = vi.mocked(deleteDocumentUploadByDocument).mock.calls.map(([, , id]) => id);
    expect(retiredIds).toEqual(retired ? ["doc-old"] : []);
    expect(unmappedIds).toEqual(retired ? ["doc-old"] : []);
  });

  it("reuses identical content while keeping an older draft ledger and its shared bytes", async () => {
    const orgCtx = makeTestOrgContext(USER);
    await ensureTransportEvidenceLedgerSourceFromContext(orgCtx, REMOVAL, ctx());
    const current = vi.mocked(insertDocument).mock.calls[0][1];
    const sharedKey = "transport-evidence/shared.pdf";
    vi.mocked(listDocumentsByKindForRemoval).mockResolvedValue([
      { ...current, id: "current" },
      { id: "draft", storageKey: sharedKey, metadata: { componentId: "feed" } },
      { id: "obsolete", storageKey: sharedKey, metadata: {} },
    ] as never);
    vi.mocked(getLatestSubmission).mockResolvedValue({
      status: "draft",
      payloadSnapshot: { semantic: { candidateSources: [frozenLedgerCandidate("draft")] } },
    } as never);
    vi.mocked(getDocumentUploadByDocument).mockResolvedValue({ externalDocumentId: "src_current" } as never);

    const [result] = await ensureTransportEvidenceLedgerSourceFromContext(orgCtx, REMOVAL, ctx());

    expect(result).toMatchObject({ status: "reused", documentId: "current" });
    expect(vi.mocked(deleteDocumentRow).mock.calls.map(([, id]) => id)).toEqual(["obsolete"]);
    expect(vi.mocked(deleteDocumentUploadByDocument).mock.calls.map(([, , id]) => id)).toEqual(["obsolete"]);
    expect(deleteObject).not.toHaveBeenCalled();
  });

  it("retires the frozen ledger when a reviewed refresh takes current ledgers", async () => {
    vi.mocked(listDocumentsByKindForRemoval).mockResolvedValue([
      { id: "doc-old", storageKey: "old.pdf", metadata: { componentId: "feed", contentHash: "stale" } },
    ] as never);
    vi.mocked(getLatestSubmission).mockResolvedValue({
      status: "draft",
      metadata: { evidenceRefreshCandidates: [frozenLedgerCandidate("doc-old")] },
      payloadSnapshot: { semantic: { candidateSources: [frozenLedgerCandidate("doc-old")] } },
    } as never);

    const [result] = await ensureTransportEvidenceLedgerSourceFromContext(makeTestOrgContext(USER), REMOVAL, ctx());

    expect(result).toMatchObject({ status: "created", documentId: "doc-new" });
    expect(vi.mocked(deleteDocumentRow).mock.calls.map(([, id]) => id)).toEqual(["doc-old"]);
  });

  it("keeps all priors when the live draft candidate list cannot be read", async () => {
    vi.mocked(getLatestSubmission).mockResolvedValue({ status: "draft", payloadSnapshot: {} } as never);
    vi.mocked(listDocumentsByKindForRemoval).mockResolvedValue([
      { id: "prior", metadata: { componentId: "feed" }, storageKey: "prior.pdf" },
      { id: "obsolete", metadata: {}, storageKey: "obsolete.pdf" },
    ] as never);

    const [result] = await ensureTransportEvidenceLedgerSourceFromContext(makeTestOrgContext(USER), REMOVAL, ctx());

    expect(result.status).toBe("created");
    expect(deleteDocumentUploadByDocument).not.toHaveBeenCalled();
    expect(deleteDocumentRow).not.toHaveBeenCalled();
    expect(deleteObject).not.toHaveBeenCalled();
  });

  it("fails closed when the latest submission lookup fails under the Removal lock", async () => {
    const cause = new Error("lookup failed");
    const orgCtx = makeTestOrgContext(USER);
    vi.mocked(listDocumentsByKindForRemoval).mockResolvedValue([{ id: "prior" }] as never);
    vi.mocked(getLatestSubmission).mockRejectedValueOnce(cause);

    const result = ensureTransportEvidenceLedgerSourceFromContext(orgCtx, REMOVAL, ctx());

    await expect(result).rejects.toBeInstanceOf(EvidenceLedgerRetirementError);
    await expect(result).rejects.toMatchObject({ cause });
    expect(getLatestSubmission).toHaveBeenCalledWith(orgCtx, {
      provider: "isometric", submissionType: "removal", localEntityType: "removal", localEntityId: REMOVAL,
    });
    expect(acquireCertificationArtifactLocksSorted).toHaveBeenCalledBefore(vi.mocked(getLatestSubmission));
    expect(deleteDocumentUploadByDocument).not.toHaveBeenCalled();
    expect(deleteDocumentRow).not.toHaveBeenCalled();
    expect(deleteObject).not.toHaveBeenCalled();
  });

  it("replaces one component, reuses its sibling, and retires removed and legacy ledgers", async () => {
    const context = ctx();
    const group = context.removalTemplate!.groups[0];
    const [feedstock] = group.components;
    group.key = "biochar-transport";
    group.components = ["trike", "truck"].map(id => ({ ...feedstock, id, display_name: id }));
    context.lineSources = Object.fromEntries(group.components.map(({ id }) => [id, {
      scope: "operating", origin: "reviewed", entryPolicy: "none", automaticSource: "delivery-transport", vehicleTypes: [id],
    }]));
    context.transportLegs.biochar = group.components.map(({ id }) => ({ ...leg(10, 300), id, vehicleType: id }));
    const ensure = () => ensureTransportEvidenceLedgerSourceFromContext(makeTestOrgContext(USER), REMOVAL, context);
    await ensure();
    const priors = vi.mocked(insertDocument).mock.calls.map(([, row]) => ({
      ...row, id: (row.metadata as { componentId: string }).componentId,
    }));
    vi.mocked(listDocumentsByKindForRemoval).mockResolvedValue([
      ...priors, { id: "legacy", metadata: {} }, { id: "removed", metadata: { componentId: "former-owner" } },
    ] as never);
    vi.mocked(getDocumentUploadByDocument).mockResolvedValue({ externalDocumentId: "src_truck" } as never);
    context.transportLegs.biochar[0].distanceKm++;
    vi.clearAllMocks();

    expect(await ensure()).toMatchObject([{ status: "created" }, { status: "reused", documentId: "truck" }]);
    expect(vi.mocked(deleteDocumentRow).mock.calls.map(([, id]) => id).sort()).toEqual(["legacy", "removed", "trike"]);
    expect(renderEvidenceLedgerPdf).toHaveBeenCalledOnce();
    expect(ledgerDbMocks.transaction).toHaveBeenCalledOnce();
  });

  it("skips and retires priors when all legs are gone", async () => {
    vi.mocked(listDocumentsByKindForRemoval).mockResolvedValue([
      {
        id: "doc-old",
        storageKey: "transport-evidence/old.pdf",
        metadata: { kind: "transport_evidence_ledger", removalId: REMOVAL, contentHash: "stale" },
      } as never,
    ]);

    const result = await ensureTransportEvidenceLedgerSourceFromContext(
      makeTestOrgContext(USER),
      REMOVAL,
      ctx({ legs: { feedstock: [], biochar: [], sample: [] } }),
    );

    expect(result).toEqual([]);
    expect(renderEvidenceLedgerPdf).not.toHaveBeenCalled();
    expect(insertDocument).not.toHaveBeenCalled();
    expect(mirrorDocumentToSourceForUser).not.toHaveBeenCalled();
    expect(deleteDocumentUploadByDocument).toHaveBeenCalledWith(
      makeTestOrgContext(USER),
      "isometric",
      "doc-old",
    );
    expect(deleteDocumentRow).toHaveBeenCalledWith(makeTestOrgContext(USER), "doc-old", "form");
  });

  it("fails closed when an empty-ledger retirement cannot remove the stale mapping", async () => {
    vi.mocked(listDocumentsByKindForRemoval).mockResolvedValue([
      {
        id: "doc-old",
        storageKey: "transport-evidence/old.pdf",
        metadata: { kind: "transport_evidence_ledger", removalId: REMOVAL, componentId: "feed" },
      } as never,
    ]);
    vi.mocked(deleteDocumentUploadByDocument).mockRejectedValue(
      new Error("delete failed"),
    );

    await expect(
      ensureTransportEvidenceLedgerSourceFromContext(
        makeTestOrgContext(USER),
        REMOVAL,
        ctx({ legs: { feedstock: [], biochar: [], sample: [] } }),
      ),
    ).rejects.toBeInstanceOf(EvidenceLedgerRetirementError);
    expect(deleteDocumentRow).not.toHaveBeenCalled();
  });

  it("fails closed when cleanup after a generation failure cannot retire stale evidence", async () => {
    const generationFailure = new Error("render failed");
    const retirementFailure = new Error("delete failed");
    vi.mocked(listDocumentsByKindForRemoval).mockResolvedValue([
      {
        id: "doc-old",
        storageKey: "transport-evidence/old.pdf",
        metadata: { kind: "transport_evidence_ledger", removalId: REMOVAL, componentId: "feed" },
      } as never,
    ]);
    vi.mocked(renderEvidenceLedgerPdf).mockRejectedValue(generationFailure);
    vi.mocked(deleteDocumentUploadByDocument).mockRejectedValue(
      retirementFailure,
    );

    const promise = ensureTransportEvidenceLedgerSourceFromContext(
      makeTestOrgContext(USER),
      REMOVAL,
      ctx(),
    );
    await expect(promise).rejects.toMatchObject({
      cause: retirementFailure,
      generationCause: generationFailure,
    });
  });

  it("fails closed when the serialization transaction cannot start", async () => {
    ledgerDbMocks.transaction.mockRejectedValueOnce(
      new Error("transaction failed"),
    );

    await expect(
      ensureTransportEvidenceLedgerSourceFromContext(
        makeTestOrgContext(USER),
        REMOVAL,
        ctx(),
      ),
    ).rejects.toBeInstanceOf(EvidenceLedgerRetirementError);
  });

  it("fails closed when the advisory lock cannot be acquired", async () => {
    vi.mocked(acquireCertificationArtifactLocksSorted).mockRejectedValueOnce(
      new Error("lock failed"),
    );

    await expect(
      ensureTransportEvidenceLedgerSourceFromContext(
        makeTestOrgContext(USER),
        REMOVAL,
        ctx(),
      ),
    ).rejects.toBeInstanceOf(EvidenceLedgerRetirementError);
  });

  it("fails closed when an existing ledger upload cannot be inspected", async () => {
    const [created] = await ensureTransportEvidenceLedgerSourceFromContext(
      makeTestOrgContext(USER),
      REMOVAL,
      ctx(),
    );
    const hash = (created as { contentHash: string }).contentHash;
    vi.clearAllMocks();
    vi.mocked(listDocumentsByKindForRemoval).mockResolvedValue([
      {
        id: "doc-prior",
        metadata: { componentId: "feed", contentHash: hash },
      } as never,
    ]);
    vi.mocked(getDocumentUploadByDocument).mockRejectedValue(
      new Error("lookup failed"),
    );

    await expect(
      ensureTransportEvidenceLedgerSourceFromContext(
        makeTestOrgContext(USER),
        REMOVAL,
        ctx(),
      ),
    ).rejects.toBeInstanceOf(EvidenceLedgerRetirementError);
  });

  it("skips entirely when the facility has no Isometric project", async () => {
    const result = await ensureTransportEvidenceLedgerSourceFromContext(
      makeTestOrgContext(USER),
      REMOVAL,
      ctx({ mapping: null }),
    );

    expect(result).toEqual([{ status: "skipped", reason: "no-mapping" }]);
    expect(ledgerDbMocks.transaction).not.toHaveBeenCalled();
    expect(listDocumentsByKindForRemoval).not.toHaveBeenCalled();
    expect(renderEvidenceLedgerPdf).not.toHaveBeenCalled();
    expect(mirrorDocumentToSourceForUser).not.toHaveBeenCalled();
  });
});
