import type { certificationSubmissions } from "@/db/schema/certification";
import { readRemovalEntrySnapshot } from "@/lib/certification/removal-entry-snapshot";
import { getMetadataValue, SUBMISSION_METADATA_KEYS, SUBMISSION_EXTERNAL_MUTATIONS } from "@/lib/certification/submission-metadata";

type EntryReservation = { id: string; sendReservedBySubmissionId: string | null };

export function ownsFrozenEntryReservation(
  submissionId: string,
  productionReserved: boolean,
  frozen: readonly { entryId: string }[],
  entries: readonly EntryReservation[],
): boolean {
  // Production and entry claims commit together, so production also freezes an empty entry set.
  return productionReserved || (frozen.length > 0 && frozen.every((item) => entries.some((entry) =>
    entry.id === item.entryId && entry.sendReservedBySubmissionId === submissionId)));
}

/** A crashed, unreserved draft must not hide fresh facts from reads or the resume gate. */
export function frozenEntriesForAttempt<T extends { entries: readonly EntryReservation[]; productionReservationSubmissionId?: string | null }>(submission: typeof certificationSubmissions.$inferSelect | null, context: { batchFacts: Record<string, T>; carryContext?: { entries: readonly EntryReservation[] } }, liveEntrySelection = false) {
  const { batchFacts: facts, carryContext } = context;
  if (liveEntrySelection || !submission || submission.status !== "draft" || !submission.payloadSnapshot ||
    typeof submission.payloadSnapshot !== "object" || !("frozenEntrySet" in submission.payloadSnapshot)) return undefined;
  const frozen = readRemovalEntrySnapshot(submission).frozenEntrySet;
  const entries = [...Object.values(facts).flatMap((batch) => batch.entries),
    ...(carryContext?.entries ?? [])];
  const productionReserved = Object.values(facts).some((batch) => batch.productionReservationSubmissionId === submission.id);
  const reserved = ownsFrozenEntryReservation(submission.id, productionReserved, frozen, entries);
  const mutation = getMetadataValue(submission.metadata, SUBMISSION_METADATA_KEYS.externalMutation);
  return reserved || mutation === SUBMISSION_EXTERNAL_MUTATIONS.possible || mutation === SUBMISSION_EXTERNAL_MUTATIONS.confirmed ? frozen : undefined;
}
