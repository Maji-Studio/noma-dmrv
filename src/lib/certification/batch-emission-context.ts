import { batchComponentFileLocked } from "@/lib/certification/component-file-lock";
import { loadComponentFileReservations } from "@/data-access/component-file-reservations";
import { groupEmissionLineFiles } from "./emission-line-file-facts";
import { listEmissionLineFilesForBatches } from "@/data-access/emission-line-files";
import { coversBatches, type CoveredContenders } from "@/lib/certification/covered-contenders";
import { mergeEntryCarryFacts } from "@/lib/certification/merge-entry-carry-facts";
import { loadFacilityEmissionEntryCarry } from "@/data-access/emission-entry-carry";
import type { EntryCorrectionState } from "@/lib/certification/removal-entry-correction";
import { listEmissionEntryDraftContenders, listEmissionEntryAvailableApplications, loadEmissionEntryReservations } from "@/data-access/emission-entry-contenders";
import { isLiveEntryReservation, entriesWithoutRemoval, type EntryContender } from "@/lib/certification/removal-emission-contributions";
import type { OrgContext } from "@/lib/auth/server";
import type { loadBatchEmissionEntryFacts } from "@/data-access/emission-entry-facts";
import { listEmissionEntriesForBatches } from "@/data-access/emission-entries";
import { getTemplateObservationsByIds } from "@/data-access/removal-template-observations";
import { loadBatchesEmissionAutomaticFacts } from "@/data-access/batch-emission-automatic-figures";
import { loadCreditBatchRollups } from "@/data-access/credit-batch-accounting";
import { requireOrgFacility } from "@/data-access/utils";
import { registryMissingComponentFileRemovalIds } from "@/data-access/component-file-corrections";
import { deriveEmissionEntryFacts } from "@/lib/certification/emission-entry-facts";
import { competingEntryReservationLive } from "./removal-entry-snapshot";
import { SafeError } from "@/lib/errors";
import type { BatchEmissionLineFacts } from "@/lib/certification/emission-lines";
import type { RemovalTemplateObservation } from "@/db/schema/removal-template-observations";
import type { IsometricGhgEntryTemplate } from "@/lib/isometric";

/** Entry derivation uses persisted observations. When the registry template is supplied, blocker names follow its definition so they match the projected lines. */
export interface EntryTemplateContext {
  templatesById: Partial<Record<string, { observation: RemovalTemplateObservation | null; template?: IsometricGhgEntryTemplate }>>;
}

type BatchEntryFacts = Awaited<ReturnType<typeof loadBatchEmissionEntryFacts>>;
export type BatchEmissionContext = Record<string,
  Pick<BatchEmissionLineFacts, "unownedDeliveryCounts" | "deliveryComponentFigures" | "automaticFigures" | "omittedAutomaticSources" | "lineFiles" | "recordsFileLocked"> & Omit<BatchEntryFacts, "entries"> & {
    entries: (BatchEntryFacts["entries"][number] & { reservationLive: boolean | null })[];
    corrections?: EntryCorrectionState[];
    productionReservationSubmissionId?: string | null;
    contenders?: EntryContender[];
    entriesWithoutRemoval?: string[];
  }>;

export interface LoadedBatchEmissionContext {
  batchFacts: BatchEmissionContext;
  carryContext?: Awaited<ReturnType<typeof loadFacilityEmissionEntryCarry>>;
}

export interface BatchEmissionContextOptions {
  /** An attempt may include its own reservations in eligibility. */
  claimedAttempt?: { removalId: string; submissionId?: string };
  /** Optional advisory projection; omitted for comparison to prevent recursion. */
  loadCorrection?: (ctx: OrgContext, removalId: string, coveredContenders: CoveredContenders) => Promise<EntryCorrectionState>;
  /** Request-scoped facility carry discovery cache. */
  carryReads?: Map<string, ReturnType<typeof loadFacilityEmissionEntryCarry>>;
  /** Include persisted entries owned by this Removal. */
  ownedRemovalId?: string;
  /** Reuse the outer authorized correction window instead of refreshing it. */
  coveredContenders?: CoveredContenders;
}

/** Batch-wide facts, even when the Removal carries only some applications. */
export async function loadBatchEmissionContext(
  ctx: OrgContext, facilityId: string,
  batches: readonly { id: string; removalTemplateId: string | null; applicationIds?: string[] }[],
  facilityFacts: EntryTemplateContext,
  { claimedAttempt, loadCorrection, carryReads, ownedRemovalId, coveredContenders }: BatchEmissionContextOptions = {},
): Promise<LoadedBatchEmissionContext> {
  const result: BatchEmissionContext = {};
  const readableBatches = batches.flatMap((batch) => {
    const observation = batch.removalTemplateId
      ? facilityFacts.templatesById[batch.removalTemplateId]?.observation : null;
    return observation ? [{ ...batch, observation }] : [];
  });
  if (!readableBatches.length) return { batchFacts: result };
  const ids = readableBatches.map((batch) => batch.id);
  // The automatic bulk loader enforces organization scope, but not facility scope.
  // Read the batches together to retain the single-batch loader's facility guard.
  await requireOrgFacility(ctx, facilityId);
  const rollups = await loadCreditBatchRollups(ctx, ids);
  for (const id of ids) {
    if (rollups[id]?.batch.facilityId !== facilityId) throw new SafeError("Credit batch was not found.");
  }
  const claimedBatchIds = ids.filter(id => rollups[id].batch.productionEmissionsClaimedByRemovalId);
  // Send again: only a claimer whose sent version Isometric lost reads component files differently from entries.
  const missingClaimers = await registryMissingComponentFileRemovalIds(ctx,
    [...new Set(claimedBatchIds.map(id => rollups[id].batch.productionEmissionsClaimedByRemovalId!))]);
  const [storedEntries, automatic, contenders, availableApplications, lineFiles, fileReservations, fileContenders] = await Promise.all([
    listEmissionEntriesForBatches(ctx, ids),
    loadBatchesEmissionAutomaticFacts(ctx, ids, { removalId: ownedRemovalId ?? claimedAttempt?.removalId ?? null,
      applicationIdsByBatch: Object.fromEntries(readableBatches.map(batch => [batch.id, batch.applicationIds ?? []])),
      sourcesByBatch: Object.fromEntries(readableBatches.map(({ id, observation }) => [id, observation.lineSources])) }),
    coversBatches(coveredContenders, ids, claimedAttempt) ? coveredContenders.contenders : listEmissionEntryDraftContenders(ctx, ids, undefined, claimedAttempt),
    listEmissionEntryAvailableApplications(ctx, ids),
    listEmissionLineFilesForBatches(ctx, ids),
    loadComponentFileReservations(ctx, ids.flatMap(id => rollups[id].batch.productionEmissionsClaimReservedBySubmissionId ? [rollups[id].batch.productionEmissionsClaimReservedBySubmissionId!] : [])),
    missingClaimers.size ? listEmissionEntryDraftContenders(ctx, claimedBatchIds, undefined, claimedAttempt, { forComponentFiles: true }) : undefined,
  ]);
  const carryKey = JSON.stringify([ctx.organizationId, facilityId, claimedAttempt]);
  let carryRead = carryReads?.get(carryKey);
  if (!carryRead) {
    carryRead = loadFacilityEmissionEntryCarry(ctx, facilityId, undefined, claimedAttempt, carryReads ? {} : { ownedRemovalId });
    carryReads?.set(carryKey, carryRead);
  }
  const discovered = await carryRead;
  const owned = carryReads && ownedRemovalId
    ? await loadFacilityEmissionEntryCarry(ctx, facilityId, undefined, claimedAttempt, { ownedRemovalId }, true) : null;
  const carryContext = owned ? { ...discovered,
    entries: [...new Map([...owned.entries, ...discovered.entries].map(entry => [entry.id, entry])).values()],
    batches: [...new Map([...owned.batches, ...discovered.batches].map(batch => [batch.id, batch])).values()],
  } : discovered;
  const reservations = await loadEmissionEntryReservations(ctx, [...new Set(storedEntries.flatMap((entry) => entry.sendReservedBySubmissionId ? [entry.sendReservedBySubmissionId] : []))]);
  const nowMs = Date.now();
  const liveReservationIds = new Set(reservations.filter((row) => isLiveEntryReservation(row, nowMs)).map((row) => row.submissionId));
  const observationsById = new Map(readableBatches.map(({ observation }) => [observation.id, observation]));
  const previousIds = [...new Set(storedEntries.map((entry) => entry.observationId))]
    .filter((id) => !observationsById.has(id));
  const previous = await getTemplateObservationsByIds(ctx, previousIds);
  for (const observation of previous) observationsById.set(observation.id, observation);
  const entriesByBatch = new Map<string, typeof storedEntries>();
  for (const entry of storedEntries) {
    const stored = entriesByBatch.get(entry.creditBatchId) ?? [];
    stored.push(entry);
    entriesByBatch.set(entry.creditBatchId, stored);
  }
  for (const { id, observation } of readableBatches) {
    const stored = entriesByBatch.get(id) ?? [];
    const previousObservations = new Map(stored.map((entry) =>
      [entry.observationId, observationsById.get(entry.observationId) ?? null] as const,
    ));
    const entries = mergeEntryCarryFacts(deriveEmissionEntryFacts(stored, observation, previousObservations), carryContext.entries)
      .map(entry => ({ ...entry, reservationLive: competingEntryReservationLive(entry.sendReservedBySubmissionId, claimedAttempt?.submissionId, liveReservationIds) }));
    result[id] = { lineFiles: groupEmissionLineFiles(lineFiles.filter(row => row.anchor.creditBatchId === id)),
      recordsFileLocked: batchComponentFileLocked({ ...rollups[id].batch, id }, fileReservations, fileContenders ?? contenders), productionReservationSubmissionId: rollups[id].batch.productionEmissionsClaimReservedBySubmissionId, entries, previousObservations, unownedDeliveryCounts: automatic[id].unownedDeliveryCounts, deliveryComponentFigures: automatic[id].deliveryComponentFigures, automaticFigures: automatic[id].automaticFigures, contenders,
      entriesWithoutRemoval: entriesWithoutRemoval(entries, contenders, liveReservationIds, availableApplications) };
  }
  for (const contender of contenders.filter((item) => loadCorrection && item.contenderKind === "correction")) {
    const correction = await loadCorrection!(ctx, contender.removalId, { contenders, batchIds: ids, claimedAttempt });
    for (const id of correction.correction?.batches.map((batch) => batch.id) ?? correction.changedBatchIds ?? []) {
      if (result[id]) (result[id].corrections ??= []).push({ ...correction,
        correction: correction.correction ? { ...correction.correction,
          changed: correction.correction.changed.filter((change) => change.batchId === id),
        } : undefined,
      });
    }
  }
  return { batchFacts: result, carryContext };
}
