/**
 * Shared evidence-ledger generation core (transport + durability ledgers).
 *
 * Both evidence ledgers follow the SAME storage choreography — only the model
 * shape, renderer, document kind, and storage path differ. This module owns the
 * shared half: the per-removal serialization lock, the content-hash idempotency,
 * the reuse-or-render-or-retire decision, and the document → Source mirror. A
 * caller (`evidence-ledger.ts`, `durability-evidence-ledger.ts`) builds its pure
 * model, computes a stable content hash, and hands a `LedgerArtifactSpec` here.
 *
 * Idempotency / supersede (decided 2026-06-19): the ledger is content-hashed
 * over its model (NOT the rendered bytes, which carry a render timestamp).
 *   • identical content already mirrored → reuse the existing Source (no-op);
 *   • content changed (or never mirrored) → render a NEW document + Source, then
 *     retire superseded versions of that artifact.
 * A ledger named by the live draft snapshot is kept because a draft retry
 * resends that snapshot exactly.
 * A retired ledger's registry Source is deliberately left on Isometric: it stays
 * immutable evidence for any already-submitted snapshot that referenced it.
 * Generated-ledger retirement is therefore an internal direct local delete,
 * distinct from owning-document deletion and never exposed on the Removal UI.
 * See docs/isometric/changes.md.
 *
 * Server-internal (no "use server" — takes an explicit `orgCtx`, called from the
 * submit pipeline which already resolved the caller).
 */
import type { OrgContext } from "@/lib/auth/server";
import { createHash } from "node:crypto";
import { getLatestSubmission } from "@/data-access/certification-submissions";
import {
  deleteDocumentUploadByDocument,
  getDocumentUploadByDocument,
} from "@/data-access/certifier-document-uploads";
import {
  deleteDocumentRow,
  insertDocument,
  listDocumentsByKindForRemoval,
  type DocumentRow,
} from "@/data-access/documents";
import { withDedicatedLockConnection } from "@/db";
import { filterCandidateSourcesForSubmissionLifecycle } from "@/lib/certification/removal-source-freeze";
import { acquireCertificationArtifactLocksSorted } from "@/lib/certification/submission-lock";
import { SafeError } from "@/lib/errors";
import { ISOMETRIC_PROVIDER, REMOVAL_ENTITY_TYPE, REMOVAL_SUBMISSION_TYPE } from "@/lib/isometric/utils/constants";
import type { logger } from "@/lib/log";
import { getStorageProvider } from "@/lib/storage";
import { mirrorDocumentToSourceForUser } from "./sources-mirror-core";

const PDF_MIME = "application/pdf";

export type LedgerLog = ReturnType<typeof logger.child>;

export type EnsureLedgerResult =
  | {
      status: "created" | "reused";
      documentId: string;
      externalSourceId: string;
      contentHash: string;
    }
  | { status: "skipped"; reason: string };

/**
 * Everything the shared core needs to materialise one ledger artifact. The
 * caller has already built + hashed its pure model; `render` is a thunk so the
 * (expensive) PDF render only runs on the content-changed path, inside the lock.
 */
export interface LedgerArtifactSpec {
  /** `documents.metadata.kind` tag — scopes prior-ledger lookup + supersede. */
  kind: string;
  removalId: string;
  facilityId: string;
  /** Member credit batch the document attaches to (candidate-doc walk finds it). */
  attachBatchId: string;
  /** Semantic fingerprint of the model (render timestamp excluded). */
  contentHash: string;
  /** True when the model has no content to evidence → retire priors + skip. */
  isEmpty: boolean;
  /** Skip reason returned when `isEmpty` (e.g. "no-legs" / "no-samples"). */
  emptyReason: string;
  /** Storage-key namespace, e.g. "transport-evidence" / "durability-evidence". */
  storageKeyPrefix: string;
  /** Document file name (human-facing). */
  fileName: string;
  /** Builds the JSON document metadata stored on the row (must carry kind + removalId). */
  buildMetadata: () => Record<string, unknown>;
  /** Renders the PDF bytes — called only when content changed. */
  render: () => Promise<Buffer>;
  log: LedgerLog;
}

export interface RetireLedgerSourcesSpec {
  kind: string;
  removalId: string;
  reason: string;
  log: LedgerLog;
}

function errorCategory(error: unknown): string {
  if (error instanceof SafeError) return "safe_error";
  if (error instanceof Error) return "error";
  return typeof error;
}

/** Retirement must complete before a now-inapplicable ledger can be ignored. */
export class EvidenceLedgerRetirementError extends SafeError {
  override readonly cause: unknown;
  readonly generationCause?: unknown;
  readonly ledgerKind: string;

  constructor(kind: string, cause: unknown, generationCause?: unknown) {
    super(
      "Old certification evidence could not be replaced. Submit the Removal again.",
    );
    this.name = "EvidenceLedgerRetirementError";
    this.ledgerKind = kind;
    this.cause = cause;
    this.generationCause = generationCause;
  }
}

function docMetadataString(doc: DocumentRow, key: "contentHash" | "componentId"): string | null {
  const meta = doc.metadata as Record<string, unknown> | null;
  const value = meta?.[key];
  return typeof value === "string" ? value : null;
}

/**
 * Serializes ledger generation per removal. The advisory lock is held on a
 * dedicated connection so the shared application pool (which may have max=1)
 * remains available to the storage, mirror, and data-access work inside `fn`.
 * The flow is idempotent/self-healing rather than atomic across those external
 * effects.
 */
async function withRemovalLedgerSerialization<T>(
  removalId: string,
  kind: string,
  log: LedgerLog,
  fn: () => Promise<T>,
): Promise<T> {
  let operationFailed = false;
  let operationError: unknown;
  try {
    return await withDedicatedLockConnection(async (tx) => {
      try {
        await acquireCertificationArtifactLocksSorted(tx, [
          {
            provider: ISOMETRIC_PROVIDER,
            localEntityType: REMOVAL_ENTITY_TYPE,
            localEntityId: removalId,
          },
        ]);
      } catch (err) {
        log.error(
          {
            removalId,
            ledgerKind: kind,
            causeName: err instanceof Error ? err.name : typeof err,
            causeCategory: errorCategory(err),
          },
          "failed to acquire evidence ledger serialization lock",
        );
        throw new EvidenceLedgerRetirementError(kind, err);
      }
      try {
        return await fn();
      } catch (err) {
        operationFailed = true;
        operationError = err;
        throw err;
      }
    });
  } catch (err) {
    if (err instanceof EvidenceLedgerRetirementError) throw err;
    if (operationFailed) throw operationError;
    log.error(
      {
        removalId,
        ledgerKind: kind,
        causeName: err instanceof Error ? err.name : typeof err,
        causeCategory: errorCategory(err),
      },
      "failed to establish evidence ledger serialization lock transaction",
    );
    throw new EvidenceLedgerRetirementError(kind, err);
  }
}

interface DraftLedgerProtection {
  documentIds: Set<string>;
  storageKeys: Set<string>;
}

/**
 * List prior ledgers of one kind and, under the Removal ledger lock, the ones the
 * live draft snapshot still sends. Retirement never deletes those.
 */
async function loadLedgerPriorsAndDraftProtection(
  orgCtx: OrgContext,
  { kind, removalId, log }: Pick<RetireLedgerSourcesSpec, "kind" | "removalId" | "log">,
) {
  try {
    const priors = await listDocumentsByKindForRemoval(orgCtx, kind, removalId);
    const protection: DraftLedgerProtection = { documentIds: new Set(), storageKeys: new Set() };
    if (!priors.length) return { priors, protection };

    const latest = await getLatestSubmission(orgCtx, {
      provider: ISOMETRIC_PROVIDER,
      submissionType: REMOVAL_SUBMISSION_TYPE,
      localEntityType: REMOVAL_ENTITY_TYPE,
      localEntityId: removalId,
    });
    if (latest?.status === "draft") {
      let protectedPriors = priors;
      try {
        // Ask the lifecycle rule which frozen documents this draft still sends. A plain
        // retry resends its snapshot ledgers; a reviewed refresh takes current ledgers.
        const ids = new Set(filterCandidateSourcesForSubmissionLifecycle([], latest).map(source => source.documentId));
        protectedPriors = priors.filter(doc => ids.has(doc.id));
      } catch (err) {
        if (!(err instanceof SafeError)) throw err;
        log.warn(
          { removalId, submissionId: latest.id },
          "kept prior evidence ledgers because draft candidates could not be read",
        );
      }
      for (const doc of protectedPriors) {
        protection.documentIds.add(doc.id);
        if (doc.storageKey) protection.storageKeys.add(doc.storageKey);
      }
    }
    return { priors, protection };
  } catch (err) {
    throw new EvidenceLedgerRetirementError(kind, err);
  }
}

async function getLedgerUpload(
  orgCtx: OrgContext,
  kind: string,
  documentId: string,
) {
  try {
    return await getDocumentUploadByDocument(
      orgCtx,
      ISOMETRIC_PROVIDER,
      documentId,
    );
  } catch (err) {
    throw new EvidenceLedgerRetirementError(kind, err);
  }
}

/**
 * Generate (or reuse) one ledger artifact and mirror it to an Isometric Source.
 * Idempotent on `spec.contentHash`; supersedes prior ledgers of the same kind
 * for the removal, except those the live draft snapshot still sends. Throws on render/storage/mirror failure. The submit
 * orchestrator treats that as a blocking evidence-preparation failure.
 */
export async function ensureLedgerSource(
  orgCtx: OrgContext,
  spec: LedgerArtifactSpec,
): Promise<EnsureLedgerResult> {
  return withRemovalLedgerSerialization(
    spec.removalId,
    spec.kind,
    spec.log,
    async () => {
      const { priors, protection } = await loadLedgerPriorsAndDraftProtection(orgCtx, spec);

      return ensureLedgerWithPriors(orgCtx, spec, priors, protection);
    },
  );
}

/** Reconcile the complete transport set while holding one Removal lock. */
export async function ensureComponentLedgerSources(
  orgCtx: OrgContext,
  set: Pick<LedgerArtifactSpec, "removalId" | "kind" | "log">,
  specs: (LedgerArtifactSpec & { componentId: string })[],
): Promise<EnsureLedgerResult[]> {
  return withRemovalLedgerSerialization(set.removalId, set.kind, set.log, async () => {
    const { priors, protection } = await loadLedgerPriorsAndDraftProtection(orgCtx, set);
    const active = new Set(specs.map(spec => spec.componentId));
    const results = [];
    for (const spec of specs) {
      const matching = priors.filter(doc => docMetadataString(doc, "componentId") === spec.componentId);
      results.push(await ensureLedgerWithPriors(orgCtx, spec, matching, protection));
    }
    const obsolete = priors.filter(doc => !active.has(docMetadataString(doc, "componentId") ?? ""));
    await retireSupersededLedgers(orgCtx, protection, obsolete, null, set.kind, set.log);
    return results;
  });
}

async function ensureLedgerWithPriors(
  orgCtx: OrgContext,
  spec: LedgerArtifactSpec,
  priors: DocumentRow[],
  protection: DraftLedgerProtection,
): Promise<EnsureLedgerResult> {
  if (spec.isEmpty) {
    // Nothing to evidence — drop any stale ledger so it stops riding into
    // source_ids, then skip.
    await retireSupersededLedgers(orgCtx, protection, priors, null, spec.kind, spec.log);
    return { status: "skipped", reason: spec.emptyReason };
  }

  // Reuse path: a prior with identical content that's already mirrored.
  const sameContent = priors.find(
    (p) => docMetadataString(p, "contentHash") === spec.contentHash,
  );
  if (sameContent) {
    const upload = await getLedgerUpload(orgCtx, spec.kind, sameContent.id);
    if (upload) {
      await retireSupersededLedgers(
        orgCtx,
        protection,
        priors,
        sameContent,
        spec.kind,
        spec.log,
      );
      spec.log.info(
        { documentId: sameContent.id },
        "reused evidence ledger",
      );
      return {
        status: "reused",
        documentId: sameContent.id,
        externalSourceId: upload.externalDocumentId,
        contentHash: spec.contentHash,
      };
    }
  }

  // Render + store + insert a fresh ledger document. Past the reuse check the
  // priors are known-stale (their content hash differs from the current
  // model), so if any step here throws, retire them before propagating —
  // otherwise stale evidence would remain discoverable after the failed submit.
  try {
    const pdf = await spec.render();
    const provider = getStorageProvider();
    const storageKey = `org/${orgCtx.organizationId}/${spec.storageKeyPrefix}/${spec.facilityId}/${spec.removalId}/${spec.contentHash}.pdf`;
    await provider.putObject(storageKey, pdf, PDF_MIME);

    const doc = await insertDocument(orgCtx, {
      entityType: "credit_batch",
      entityId: spec.attachBatchId,
      documentType: "pdf",
      storageProvider: provider.name,
      storageBucket: provider.bucket,
      storageKey,
      fileName: spec.fileName,
      fileSizeBytes: pdf.byteLength,
      mimeType: PDF_MIME,
      checksumSha256: createHash("sha256").update(pdf).digest("hex"),
      visibility: "private",
      uploadStatus: "uploaded",
      capturedAt: new Date(),
      metadata: spec.buildMetadata(),
      createdBy: orgCtx.userId,
    });

    // Mirror to a Source (idempotent on documentId). The document sits on a
    // member credit batch, so the candidate-document lineage walk already
    // finds it → its Source rides into source_ids on submit with no extra
    // plumbing.
    // Ledgers are generated only inside the submit pipeline, which owns
    // the Removal lifecycle transition (including a supersede of a
    // submitted Removal), so the operator-facing lifecycle guard is off.
    const mirror = await mirrorDocumentToSourceForUser(
      orgCtx,
      { removalId: spec.removalId, documentId: doc.id },
      { enforceRemovalLifecycle: false },
    );

    // Supersede: retire unprotected priors now that the current one is mirrored.
    await retireSupersededLedgers(
      orgCtx,
      protection,
      priors,
      doc,
      spec.kind,
      spec.log,
    );
    spec.log.info(
      { documentId: doc.id },
      "generated evidence ledger",
    );

    return {
      status: "created",
      documentId: doc.id,
      externalSourceId: mirror.externalDocumentId,
      contentHash: spec.contentHash,
    };
  } catch (err) {
    if (err instanceof EvidenceLedgerRetirementError) throw err;
    // Drop the stale priors so they can't masquerade as current evidence;
    // a failed retirement takes precedence because submission must not carry
    // a stale Source after the ordinary render/storage/mirror failure.
    try {
      await retireSupersededLedgers(
        orgCtx,
        protection,
        priors,
        null,
        spec.kind,
        spec.log,
      );
    } catch (retireErr) {
      const retirementCause =
        retireErr instanceof EvidenceLedgerRetirementError
          ? retireErr.cause
          : retireErr;
      spec.log.warn(
        {
          generationErrorName: err instanceof Error ? err.name : typeof err,
          retirementErrorName:
            retireErr instanceof Error ? retireErr.name : typeof retireErr,
        },
        "evidence ledger generation and stale retirement both failed",
      );
      throw new EvidenceLedgerRetirementError(
        spec.kind,
        retirementCause,
        err,
      );
    }
    throw err;
  }
}

/**
 * Retire every current ledger of one kind when the artifact no longer applies,
 * except those the live draft snapshot still sends.
 * Kept as a first-class operation because some applicability checks (for
 * example durability tier and soil-reference presence) happen before a model
 * can be built and therefore cannot use `LedgerArtifactSpec.isEmpty`.
 */
export async function retireLedgerSources(
  orgCtx: OrgContext,
  spec: RetireLedgerSourcesSpec,
): Promise<EnsureLedgerResult> {
  try {
    return await withRemovalLedgerSerialization(
      spec.removalId,
      spec.kind,
      spec.log,
      async () => {
        const { priors, protection } = await loadLedgerPriorsAndDraftProtection(orgCtx, spec);
        await retireSupersededLedgers(
          orgCtx,
          protection,
          priors,
          null,
          spec.kind,
          spec.log,
        );
        return { status: "skipped", reason: spec.reason };
      },
    );
  } catch (err) {
    if (err instanceof EvidenceLedgerRetirementError) throw err;
    throw new EvidenceLedgerRetirementError(spec.kind, err);
  }
}

/**
 * Retire priors other than the current ledger and those protected by a draft.
 * Deletes the mirror mapping first (FK is RESTRICT), then the document row, then
 * best-effort the storage object — skipping the object when it's content-shared
 * with a retained document.
 */
async function retireSupersededLedgers(
  orgCtx: OrgContext,
  protection: DraftLedgerProtection,
  priors: DocumentRow[],
  keep: DocumentRow | null,
  kind: string,
  log: LedgerLog,
): Promise<void> {
  const stale = priors.filter((p) => p.id !== keep?.id && !protection.documentIds.has(p.id));
  if (stale.length === 0) return;

  try {
    const provider = getStorageProvider();
    await Promise.all(
      stale.map(async (doc) => {
        await deleteDocumentUploadByDocument(orgCtx, ISOMETRIC_PROVIDER, doc.id);
        await deleteDocumentRow(orgCtx, doc.id, "form");
        if (doc.storageKey && doc.storageKey !== keep?.storageKey && !protection.storageKeys.has(doc.storageKey)) {
          // Orphaned bytes are harmless (the row + mapping are gone, so it can
          // never re-enter source_ids); a delete failure must not fail the submit.
          await provider.deleteObject(doc.storageKey).catch((err) => {
            log.warn(
              {
                documentId: doc.id,
                errorName: err instanceof Error ? err.name : typeof err,
              },
              "failed to delete retired ledger object",
            );
          });
        }
      }),
    );
  } catch (err) {
    throw new EvidenceLedgerRetirementError(kind, err);
  }
  log.info({ retired: stale.length }, "retired prior evidence ledgers");
}
