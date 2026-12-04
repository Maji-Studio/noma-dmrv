import type { BatchEmissionContext } from "./batch-emission-context";
import { z } from "zod";
import { SafeError } from "@/lib/errors";

export type ObservedEntryRevision = {
  entryId: string;
  contentRevision: number;
  version: number;
  heldForRemovalId: string | null;
};

export function toObservedEntryRevision({ id, contentRevision, version, heldForRemovalId }: {
  id: string;
  contentRevision: number;
  version: number;
  heldForRemovalId: string | null;
}): ObservedEntryRevision {
  return { entryId: id, contentRevision, version, heldForRemovalId };
}

/** Older drafts predate entries; malformed new snapshots must never select a fresh set. */
export function readRemovalEntrySnapshot(row: { payloadSnapshot: unknown }): {
  templateObservationId: string | null;
  frozenEntrySet: { entryId: string; contentRevision: number }[];
} {
  const parsed = z.object({
    templateObservationId: z.string().min(1).optional(),
    frozenEntrySet: z.array(z.object({ entryId: z.string().min(1), contentRevision: z.number().int().positive() })).optional(),
  }).safeParse(row.payloadSnapshot ?? {});
  if (!parsed.success) throw new SafeError("The saved emissions entry set could not be read. Refresh the Removal before submitting.");
  return { templateObservationId: parsed.data.templateObservationId ?? null, frozenEntrySet: parsed.data.frozenEntrySet ?? [] };
}

/** Identity and revision must both match the reviewed contribution set. */
export function isInFrozenEntrySet(entry: { entryId: string; contentRevision: number }, frozen: readonly { entryId: string; contentRevision: number }[] | undefined): boolean {
  return frozen?.some((item) => item.entryId === entry.entryId && item.contentRevision === entry.contentRevision) ?? false;
}

/** All live member entries from the batch read, before Removal eligibility or frozen-set filtering. */
export function collectObservedMemberEntries(batchFacts: BatchEmissionContext): ObservedEntryRevision[] {
  // reserveProductionEmissionsClaims compares these with the fingerprints read under lock.
  return Object.values(batchFacts).flatMap(batch => batch.entries.map(toObservedEntryRevision));
}

export function removalEntrySetsMatch(
  frozen: readonly Pick<ObservedEntryRevision, "entryId" | "contentRevision">[],
  live: readonly Pick<ObservedEntryRevision, "entryId" | "contentRevision">[],
): boolean {
  if (frozen.length !== live.length) return false;
  const revisions = new Map(frozen.map(entry => [entry.entryId, entry.contentRevision]));
  return revisions.size === frozen.length && live.every(entry =>
    revisions.get(entry.entryId) === entry.contentRevision && revisions.delete(entry.entryId));
}

export function memberEntryFingerprintsMatch(
  observed: readonly ObservedEntryRevision[],
  live: readonly ObservedEntryRevision[],
): boolean {
  if (observed.length !== live.length) return false;
  const remaining = new Map(observed.map(entry => [entry.entryId, entry]));
  return remaining.size === observed.length && live.every(entry => {
    const prior = remaining.get(entry.entryId);
    remaining.delete(entry.entryId);
    return prior !== undefined && prior.contentRevision === entry.contentRevision && prior.version === entry.version &&
      prior.heldForRemovalId === entry.heldForRemovalId;
  });
}
