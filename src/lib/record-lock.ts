import type { UpdateFeedstockInput } from '@/data-access/feedstocks';
import type { UpdateBiocharProductInput } from '@/data-access/biochar-product-update';
import type { UpdateProductionRunData } from '@/schemas/production-runs';
import type { UpdateSampleRequest } from '@/data-access/samples/write-values';
import type { UpdateOrderInput } from '@/schemas/order-input';
import type { UpdateApplicationInput } from '@/schemas/application-input';
import type { UpdateCreditBatchData } from '@/schemas/credit-batches';
import type { UpdateStorageLocationData } from '@/schemas/storage-locations';
import type { updateDeliverySchema } from '@/schemas/deliveries';
import type { z } from 'zod';

interface RecordUpdateInputs {
  feedstock: UpdateFeedstockInput;
  productionRun: UpdateProductionRunData;
  sample: UpdateSampleRequest;
  biocharProduct: UpdateBiocharProductInput;
  order: UpdateOrderInput;
  delivery: z.output<typeof updateDeliverySchema>;
  application: UpdateApplicationInput;
  creditBatch: UpdateCreditBatchData;
  storageLocation: UpdateStorageLocationData;
  removal: Record<never, never>;
  stockEntry: Record<never, never>;
}

import type { LocalSubmissionStatus } from "@/lib/certification/status";
import { getMetadataValue } from "@/lib/certification/submission-metadata";

/** The second sentence of the In use notice: what to do. The default `howToFree` of an In use lock. */
export const IN_USE_HOW_TO_FREE = "To change them, first correct or remove those records.";
/** The same sentence when one record holds the lock. */
export const IN_USE_HOW_TO_FREE_ONE = "To change them, first correct or remove that record.";
/** The refusal variants: a refusal message has no "them" to point back at. */
export const IN_USE_REFUSAL_HOW_TO_FREE = "To change this, first correct or remove the records that use it.";
export const IN_USE_REFUSAL_HOW_TO_FREE_ONE = "To change this, first correct or remove the record that uses it.";

/** The Sent sentence: what to do once Isometric returns the GHG Statement. */
export const SENT_HOW_TO_FREE = "If Isometric sends the GHG Statement back, refresh its status to edit again.";

/** The Sent sentence when sending was started and not finished: what to do, for one or several Removals. */
export const INTERRUPTED_HOW_TO_FREE_ONE = "To edit again, delete or resume that Removal, or review its records in Isometric.";
export const INTERRUPTED_HOW_TO_FREE = "To edit again, delete or resume those Removals, or review their records in Isometric.";
/** The same sentence when other holders were sent: the lock also waits for Isometric's GHG Statement. */
export const INTERRUPTED_MIXED_HOW_TO_FREE_ONE = "To edit again, delete or resume that Removal, and wait for Isometric to send the GHG Statement back.";
export const INTERRUPTED_MIXED_HOW_TO_FREE = "To edit again, delete or resume those Removals, and wait for Isometric to send the GHG Statement back.";

/**
 * The In use sentence for a surface and holder count. Only for the default
 * `howToFree`; a lock with its own sentence keeps it.
 */
export function inUseHowToFree(surface: "notice" | "refusal", holderCount: number): string {
  const one = holderCount === 1;
  if (surface === "notice") return one ? IN_USE_HOW_TO_FREE_ONE : IN_USE_HOW_TO_FREE;
  return one ? IN_USE_REFUSAL_HOW_TO_FREE_ONE : IN_USE_REFUSAL_HOW_TO_FREE;
}

const TERMINAL_ATTEMPT_STATUSES: ReadonlySet<LocalSubmissionStatus> = new Set(["submitted", "accepted", "rejected", "superseded"]);
const REMOTELY_SUBMITTED_STATUSES: ReadonlySet<LocalSubmissionStatus> = new Set(["submitted", "accepted"]);

export function isTerminalAttemptStatus(status: string): boolean {
  return TERMINAL_ATTEMPT_STATUSES.has(status as LocalSubmissionStatus);
}

export function submissionHasRemoteEffect(row: { externalId?: string | null; metadata?: unknown; hasRemoteMutation?: boolean }): boolean {
  const mutation = getMetadataValue(row.metadata, "externalMutation");
  return Boolean(row.externalId || row.hasRemoteMutation) || mutation === "possible" || mutation === "confirmed";
}

export function isRemoteSubmission(submission: RecordLockSubmission): boolean {
  return REMOTELY_SUBMITTED_STATUSES.has(submission.status as LocalSubmissionStatus) || submissionHasRemoteEffect(submission);
}

export function isSubmittedAttempt(submission: RecordLockSubmission): boolean {
  return Boolean(submission.submittedAt) || REMOTELY_SUBMITTED_STATUSES.has(submission.status as LocalSubmissionStatus);
}

function isIdleAttempt(submission: RecordLockSubmission): boolean {
  return !submission.inFlight && isTerminalAttemptStatus(submission.status);
}

/** The status half of a return; freshness and attempt coverage are checked by the callers below. */
export function hasReturnedStatementStatus(statement: Pick<RecordLockStatement, "status" | "submittedToVerifier">): boolean {
  return statement.status === "FAILED_VERIFICATION" || (statement.status === "DRAFT" && statement.submittedToVerifier);
}

export function isReturnedStatement(statement: RecordLockStatement): boolean {
  return statement.fresh && !statement.inFlight && hasReturnedStatementStatus(statement);
}

/** Client-safe facts. Callers resolve dependencies and every ledger version. */
export interface RecordLockHolder {
  kind: string;
  id: string;
  label?: string;
}

export interface RecordLockSubmission {
  status: string;
  id?: string;
  externalId?: string | null;
  submittedAt?: string | null;
  createdAt?: string | null;
  inFlight?: boolean;
  hasRemoteMutation?: boolean;
}

export interface RecordLockStatement {
  id: string;
  status: string | null;
  fresh: boolean;
  submittedToVerifier: boolean;
  /** Known return time or a conservative lower bound, never the refresh time. */
  returnedAt?: string | null;
  removalExternalIds?: readonly string[];
  inFlight?: boolean;
}

export interface RecordLockRemoval {
  id: string;
  label?: string;
  submissions: readonly RecordLockSubmission[];
  statements: readonly RecordLockStatement[];
}

export interface RecordLockFacts {
  certifiedBatch?: RecordLockHolder;
  dependents: readonly RecordLockHolder[];
  removals: readonly RecordLockRemoval[];
}

/** A sent Removal whose covering statements Isometric returned, so Sent was lifted. */
export interface RecordLockReturn {
  removalId: string;
  statements: readonly { id: string; status: string | null }[];
}

export interface RecordLock<Field extends string = string> {
  level: "open" | "inUse" | "sent";
  heldBy: readonly RecordLockHolder[];
  /** Fields accepted while In use, subject to ordinary validation and stock sufficiency. */
  freeFields: readonly Field[];
  howToFree: string | null;
  /**
   * Sent only: the subset of `heldBy` whose sending was started and not
   * finished, so those records were not sent. Absent when every holder was sent.
   */
  interruptedHolders?: readonly RecordLockHolder[];
  /** Open or In use only: the returned Removals whose resubmission will carry corrections. */
  returnedBy?: readonly RecordLockReturn[];
}

/**
 * Sending was started and not finished: still Sent, but nothing reached
 * Isometric (no submitted or accepted attempt, no remote effect) and no
 * statement covers it. An earlier rejected attempt does not change that.
 */
/**
 * Sent, with no statement and no attempt that Isometric took as submitted or
 * accepted. A draft already created at Isometric still counts: sending it was
 * started and not finished, so delete or resume is the way out.
 */
export function isInterruptedRemoval(removal: RecordLockRemoval): boolean {
  return isSentRemoval(removal) && !removal.statements.length &&
    !removal.submissions.some(submission => REMOTELY_SUBMITTED_STATUSES.has(submission.status as LocalSubmissionStatus));
}

export function isSentRemoval(removal: RecordLockRemoval): boolean {
  const unknownOrInFlight = removal.submissions.some(submission =>
    !isIdleAttempt(submission),
  );
  if (unknownOrInFlight) return true;
  const allStatementsSafe = removal.statements.length > 0 && removal.statements.every(isReturnedStatement);
  const remoteAttempts = removal.submissions.filter(isRemoteSubmission);
  const allAttemptsReturned = remoteAttempts.every(submission => removal.statements.some(statement => {
    if (!isReturnedStatement(statement) || !submission.externalId || !statement.removalExternalIds?.includes(submission.externalId)) return false;
    // Creation may predate the remote attempt, so it cannot prove a later return.
    const attemptedAt = Date.parse(submission.submittedAt ?? "");
    const returnedAt = Date.parse(statement.returnedAt ?? "");
    return Number.isFinite(attemptedAt) && Number.isFinite(returnedAt) && attemptedAt < returnedAt;
  }));
  if (allStatementsSafe && allAttemptsReturned) return false;
  return removal.statements.length > 0 || removal.submissions.some(isRemoteSubmission);
}

/**
 * Reopened, not merely Open: the Removal reached Isometric, every covering
 * statement came back fresh, and no attempt is newer than the return (a
 * newer attempt keeps it Sent).
 */
export function isReturnedRemoval(removal: RecordLockRemoval): boolean {
  return !isSentRemoval(removal) && removal.submissions.some(isRemoteSubmission) &&
    removal.statements.length > 0 && removal.statements.every(isReturnedStatement);
}

/**
 * Display only, from persisted lineage: the same Returned rule as a fresh read,
 * so a mixed, unknown or superseded lineage never reads as returned. Never
 * authorizes an edit; that still needs `isReturnedRemoval` on a fresh read.
 */
export function readsAsReturnedFromPersisted(removal: RecordLockRemoval): boolean {
  return isReturnedRemoval({ ...removal, statements: removal.statements.map(statement => ({ ...statement, fresh: true })) });
}

/** Entry corrections use the existing returned state and every shared lineage holder. */
export function isRemovalCorrectionWindowOpen(
  removal: RecordLockRemoval,
  lineage: readonly RecordLockRemoval[] = [removal],
  /** Send again: the Removal's own version is gone (retired, its statement unlinked), so it need not be returned and its
   * own retired attempt is not an open one. Every other holder's checks still apply. */
  options: { ownReturnedNotRequired?: boolean } = {},
): boolean {
  return (options.ownReturnedNotRequired || isReturnedRemoval(removal)) && lineage.every((holder) =>
    (options.ownReturnedNotRequired && holder.id === removal.id) ||
    holder.submissions.every(isIdleAttempt) &&
    // An unsubmitted DRAFT on another holder has never locked its lineage.
    holder.statements.every((statement) => isReturnedStatement(statement) ||
      (statement.fresh && !statement.inFlight && statement.status === "DRAFT" && !statement.submittedToVerifier)));
}

/** Display only: persisted statuses use the correction rule for every shared holder.
 * Missing/failed lineage reads must be rejected by the caller, never replaced by [].
 */
export function readsAsCorrectionWindowOpenFromPersisted(removalId: string, lineage: readonly RecordLockRemoval[], options: { ownReturnedNotRequired?: boolean } = {}): boolean {
  const persisted = lineage.map(holder => ({ ...holder,
    statements: holder.statements.map(statement => ({ ...statement, fresh: true })),
  }));
  const removal = persisted.find(holder => holder.id === removalId);
  return !!removal && isRemovalCorrectionWindowOpen(removal, persisted, options);
}

function returnedBy(facts: RecordLockFacts): Pick<RecordLock, "returnedBy"> {
  const returned = facts.removals.filter(isReturnedRemoval).map(removal => ({
    removalId: removal.id, statements: removal.statements.map(statement => ({ id: statement.id, status: statement.status })),
  }));
  return returned.length ? { returnedBy: returned } : {};
}

function recordLock<Kind extends keyof RecordUpdateInputs>(facts: RecordLockFacts, freeFields: readonly (keyof RecordUpdateInputs[Kind] & string)[]): RecordLock<keyof RecordUpdateInputs[Kind] & string> {
  if (facts.certifiedBatch) return { level: "sent", heldBy: [facts.certifiedBatch], freeFields: [], howToFree: CERTIFIED_BATCH_GUIDANCE };
  const sent = facts.removals.filter(isSentRemoval);
  const toHolder = (removal: RecordLockRemoval): RecordLockHolder => ({ kind: "removal", id: removal.id, ...(removal.label ? { label: removal.label } : {}) });
  const heldBy = [...new Map(sent.map(removal => [removal.id, toHolder(removal)])).values()];
  if (heldBy.length) {
    const interruptedHolders = [...new Map(sent.filter(isInterruptedRemoval).map(removal => [removal.id, toHolder(removal)])).values()];
    if (interruptedHolders.length === heldBy.length) return { level: "sent", heldBy, freeFields: [], interruptedHolders,
      howToFree: heldBy.length > 1 ? INTERRUPTED_HOW_TO_FREE : INTERRUPTED_HOW_TO_FREE_ONE };
    if (interruptedHolders.length) return { level: "sent", heldBy, freeFields: [], interruptedHolders,
      howToFree: interruptedHolders.length > 1 ? INTERRUPTED_MIXED_HOW_TO_FREE : INTERRUPTED_MIXED_HOW_TO_FREE_ONE };
    return { level: "sent", heldBy, freeFields: [], howToFree: SENT_HOW_TO_FREE };
  }
  if (facts.dependents.length) return { level: "inUse", heldBy: facts.dependents, freeFields,
    howToFree: IN_USE_HOW_TO_FREE, ...returnedBy(facts) };
  return { level: "open", heldBy: [], freeFields, howToFree: null, ...returnedBy(facts) };
}

const CERTIFIED_BATCH_FREE_FIELDS = ["name", "siteManagementNotes", "certified"] as const satisfies readonly (keyof UpdateCreditBatchData)[];
const CERTIFIED_BATCH_GUIDANCE = "Untick Already certified on the credit batch first to make this change.";

export function certifiedBatchHolder(batch: { id: string; code: string; certifiedAt: Date | null }): RecordLockHolder | undefined {
  return batch.certifiedAt ? { kind: "creditBatch", id: batch.id, label: batch.code } : undefined;
}

export const recordLocks = {
  feedstock: (facts: RecordLockFacts) => recordLock<"feedstock">(facts, ["notes", "massWetKg", "moistureContentPercent", "facilityId", "deliveryDate", "supplierId", "vehicleId", "feedstockTypeId", "storageLocationId", "overrideJustification", "transportDistanceKm", "transportDistanceSource"]),
  productionRun: (facts: RecordLockFacts) => recordLock<"productionRun">(facts, ["code", "operatorId", "cancellationReason", "feedstockDraws", "feedstockMoisturePercent", "feedingRateKgHr", "residenceTimeMinutes", "dieselOperationLiters", "dieselGensetLiters", "preprocessingFuelLiters", "electricityKwh", ...(facts.dependents.every(holder => holder.kind === "creditBatch") ? ["status", "startTime", "endTime", "facilityId", "reactorId", "biocharStorageLocationId", "biocharOutputKg", "biocharMoisturePercent"] as const : [])]),
  sample: (facts: RecordLockFacts) => recordLock<"sample">(facts, ["sampleCode", "creditBatchId", "samplingTime", "totalCarbonPercent", "organicCarbonPercent",
    "labName", "labAccreditation", "analysisDate", "weightGrams", "volumeMl", "inorganicCarbonPercent", "totalHydrogenPercent", "totalNitrogenPercent",
    "totalOxygenPercent", "totalSulfurPercent", "ashContentPercent", "moistureContentPercent", "bulkDensityKgPerM3", "ph", "saltContentGPerKg",
    "oToCOrgRatio", "randomReflectanceR0Percent", "sReflectanceFraction", "r0MeasurementCount", "r0AnalysisDate", "reactiveCarbonPercent",
    "residualCarbonPercent", "tgaAnalysisDate", "phosphorusPercent", "potassiumPercent", "magnesiumPercent", "calciumPercent", "ironPercent"]),
  biocharProduct: (facts: RecordLockFacts) => recordLock<"biocharProduct">(facts, ["code", "status", "densityKgM3"]),
  order: (facts: RecordLockFacts) => recordLock<"order">(facts, ["code", "quantityKg", "orderDate", "packaging"]),
  delivery: (facts: RecordLockFacts) => recordLock<"delivery">(facts, ["code", "driverId", "vehicleId", "distanceKmOverride", "distanceSource", "distanceNote"]),
  application: (facts: RecordLockFacts) => recordLock<"application">(facts, ["code", "applicationDate", "fieldSizeHa", "fieldIdentifier", "cropType", "applicationMethod", "evidenceMethod", "gpsLatitude", "gpsLongitude", "gisBoundary", "soilTemperatureSource", "soilTemperatureC"]),
  creditBatch: (facts: RecordLockFacts): RecordLock<keyof UpdateCreditBatchData> => facts.certifiedBatch
    ? { level: "sent", heldBy: [facts.certifiedBatch], freeFields: CERTIFIED_BATCH_FREE_FIELDS, howToFree: CERTIFIED_BATCH_GUIDANCE }
    : recordLock<"creditBatch">(facts, ["code", "name", "siteManagementNotes", ...(facts.dependents.some(holder => holder.kind === "removal") ? [] : ["certified"] as const), ...(facts.dependents.every(holder => holder.kind === "sample") ? ["startDate", "endDate", "facilityId", "feedstockTypeId", "productionRunIds"] as const : [])]),
  removal: (facts: RecordLockFacts) => recordLock<"removal">(facts, []),
  stockEntry: (facts: RecordLockFacts) => recordLock<"stockEntry">(facts, []),
  storageLocation: (facts: RecordLockFacts) => recordLock<"storageLocation">(facts, ["code", "name", "capacityKg", "storageDescription", "storageMethod", "drawOrder", "stockMode", "mergedAt", "formulationId"]),
} as const;

export type RecordLockKind = keyof typeof recordLocks;

/** The fields a kind keeps free while In use, for forms whose lock has not answered. */
export function recordInUseFreeFields(kind: RecordLockKind): readonly string[] {
  return recordLocks[kind]({ dependents: [{ kind: "record", id: "" }], removals: [] }).freeFields;
}

/** Every lock refusal names its holder, then explains how to free the record. */
export function withRecordLockGuidance(message: string, lock: RecordLock): string {
  if (lock.level === "open") return message;
  // The notice's "them" points at the fields it just named; a refusal message has no such referent.
  const howToFree = lock.level === "inUse" && (!lock.howToFree || lock.howToFree === IN_USE_HOW_TO_FREE)
    ? inUseHowToFree("refusal", lock.heldBy.length)
    : lock.howToFree;
  // Mixed: say which holders were not sent, so "delete or resume" has a referent.
  const mixed = lock.level === "sent" && lock.interruptedHolders?.length && lock.interruptedHolders.length < lock.heldBy.length;
  const unfinished = mixed ? ` Sending ${describeHolders(lock.interruptedHolders ?? [])} to Isometric was started and not finished.` : "";
  return `${message}${formatRecordLockHolders(lock)}${unfinished} ${howToFree}`;
}

const HOLDER_LABELS: Record<string, string> = {
  removal: "Removal", ghgStatement: "GHG Statement", feedstock: "feedstock", productionRun: "production run",
  sample: "sample", biocharProduct: "biochar product", order: "order", delivery: "delivery",
  application: "application", creditBatch: "credit batch", stockEntry: "stock entry", storageLocation: "storage bin",
};

export type RecordLockHolderLabel = { kind: string; label?: string | null };

function describeHolders(holderList: readonly RecordLockHolderLabel[]): string {
  const holders = holderList.map(holder => {
    const kind = HOLDER_LABELS[holder.kind] ?? "record";
    return holder.label ? `${kind} ${holder.label}` : `${/^[aeiou]/i.test(kind) ? "an" : "a"} ${kind}`;
  });
  return [...new Set(holders)].join(", ");
}

export function formatRecordLockHolders(lock: { heldBy: readonly RecordLockHolderLabel[] }): string {
  const holders = describeHolders(lock.heldBy);
  return holders ? ` Held by ${holders}.` : "";
}
