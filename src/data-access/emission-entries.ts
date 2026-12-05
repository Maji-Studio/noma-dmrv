import { loadEmissionEntryHolds } from "./emission-entry-holds";
import { isCarryCompatibleLine } from "@/lib/certification/emission-entry-carry";
import { entryHoldingRemovalId, inWindow } from "@/lib/certification/removal-emission-contributions";
import { assertSentEntryInCorrectionWindow, emissionCorrectionWindow, isCarriedEmissionCorrection, loadEmissionCorrectionReceiverObservation } from "./emission-entry-corrections";
import { entryLine, resolveEmissionEntryDate } from "@/lib/certification/emission-entry-rules";
import { toObservedEntryRevision } from "@/lib/certification/removal-entry-snapshot";
import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { db, type DbTransaction } from "@/db";
import {
  emissionEntries,
  emissionEntryValues,
  documents,
  certificationSubmissions,
} from "@/db/schema";
import type { OrgContext } from "@/lib/auth/server";
import { resolveBatchPin } from "@/lib/certification/resolve-batch-pin";
import { REMOVAL_TEMPLATE_BLOCKERS } from "@/lib/certification/removal-template-blockers";
import { getLatestTemplateObservation, getTemplateObservationById } from "./removal-template-observations";
import { SafeError } from "@/lib/errors";
import {
  emissionEntryCounts,
  normalizedEntryValues,
  validateEmissionEntry,
  type EntryValueInput,
} from "@/lib/certification/emission-entry-rules";
import {
  createEmissionEntrySchema,
  updateEmissionEntrySchema,
  replaceEmissionEntrySchema,
  emissionEntryVersionSchema,
  type CreateEmissionEntryInput,
  type UpdateEmissionEntryInput,
  type ReplaceEmissionEntryInput,
  type RestoreEmissionEntryInput,
} from "@/schemas/emission-entries";
import { requireOrgScope, type Executor } from "./utils";
import { assertRowVersion, nextVersion } from "./row-version";
import { lockWritableEmissionEntry, lockEmissionEntryBatch, emissionEntryParentChanged } from "./emission-entry-lock";
import { recordEmissionEntryActivity } from "./emission-entry-activity";

export async function getEmissionEntry(ctx: OrgContext, id: string, executor: Executor = db) {
  requireOrgScope(ctx);
  const [entry] = await executor
    .select()
    .from(emissionEntries)
    .where(
      and(
        eq(emissionEntries.organizationId, ctx.organizationId),
        eq(emissionEntries.id, id),
        isNull(emissionEntries.deletedAt),
      ),
    );
  if (!entry) throw new SafeError("Emissions entry was not found.");
  const values = await executor
    .select()
    .from(emissionEntryValues)
    .where(
      and(eq(emissionEntryValues.organizationId, ctx.organizationId), eq(emissionEntryValues.entryId, id)),
    )
    .orderBy(asc(emissionEntryValues.inputKey));
  const [{ count }] = await executor
    .select({ count: sql<number>`count(*)::int` })
    .from(documents)
    .where(
      and(
        eq(documents.organizationId, ctx.organizationId),
        eq(documents.entityType, "emission_entry"),
        eq(documents.entityId, id),
        eq(documents.uploadStatus, "uploaded"),
      ),
    );
  const holds = await loadEmissionEntryHolds(ctx, [entry], executor);
  return { ...entry, heldForRemovalId: holds.get(entry.id) ?? null, values, documentCount: count };
}
export async function listEmissionEntries(ctx: OrgContext, creditBatchId: string, executor: Executor = db) {
  requireOrgScope(ctx);
  return listEmissionEntriesForBatches(ctx, [creditBatchId], executor);
}

function liveBatchEntriesWhere(organizationId: string, creditBatchIds: readonly string[]) {
  return and(
    eq(emissionEntries.organizationId, organizationId),
    inArray(emissionEntries.creditBatchId, creditBatchIds),
    isNull(emissionEntries.deletedAt),
  );
}

/** Set-based reads, including one hold lookup only when replacements exist. */
export async function listEmissionEntriesForBatches(
  ctx: OrgContext, creditBatchIds: string[], executor: Executor = db,
) {
  requireOrgScope(ctx);
  if (!creditBatchIds.length) return [];
  const entries = await executor
    .select()
    .from(emissionEntries)
    .where(liveBatchEntriesWhere(ctx.organizationId, creditBatchIds))
    .orderBy(asc(emissionEntries.occurredOn), asc(emissionEntries.id));
  return hydrateEmissionEntries(ctx, entries, executor);
}

export async function loadMemberEntryFingerprints(
  ctx: OrgContext, creditBatchIds: readonly string[], executor: Executor,
) {
  requireOrgScope(ctx);
  if (!creditBatchIds.length) return [];
  const entries = await executor
    .select({
      id: emissionEntries.id,
      contentRevision: emissionEntries.contentRevision,
      version: emissionEntries.version,
      replacesEntryId: emissionEntries.replacesEntryId,
    })
    .from(emissionEntries)
    .where(liveBatchEntriesWhere(ctx.organizationId, creditBatchIds));
  const holds = await loadEmissionEntryHolds(ctx, entries, executor);
  return entries.map(entry => toObservedEntryRevision({
    ...entry, heldForRemovalId: holds.get(entry.id) ?? null,
  }));
}

/** Hydrate an already organization-scoped entry selection without widening it to whole batches. */
export async function hydrateEmissionEntries(ctx: OrgContext, entries: (typeof emissionEntries.$inferSelect)[], executor: Executor = db) {
  requireOrgScope(ctx);
  if (!entries.length) return [];
  const ids = entries.map((entry) => entry.id);
  const values = await executor
    .select()
    .from(emissionEntryValues)
    .where(
      and(
        eq(emissionEntryValues.organizationId, ctx.organizationId),
        inArray(emissionEntryValues.entryId, ids),
      ),
    )
    .orderBy(asc(emissionEntryValues.inputKey));
  const counts = await executor
    .select({ entryId: documents.entityId, count: sql<number>`count(*)::int`, evidenceDocumentIds: sql<string[]>`array_agg(${documents.id} order by ${documents.id})` })
    .from(documents)
    .where(
      and(
        eq(documents.organizationId, ctx.organizationId),
        eq(documents.entityType, "emission_entry"),
        inArray(documents.entityId, ids),
        eq(documents.uploadStatus, "uploaded"),
      ),
    )
    .groupBy(documents.entityId);
  const valuesByEntry = new Map<string, typeof values>();
  for (const value of values) {
    const group = valuesByEntry.get(value.entryId) ?? [];
    group.push(value);
    valuesByEntry.set(value.entryId, group);
  }
  const holds = await loadEmissionEntryHolds(ctx, entries, executor);
  const countsByEntry = new Map(counts.map((row) => [row.entryId, row]));
  return entries.map((entry) => ({
    ...entry,
    heldForRemovalId: holds.get(entry.id) ?? null,
    values: valuesByEntry.get(entry.id) ?? [],
    documentCount: countsByEntry.get(entry.id)?.count ?? 0,
    evidenceDocumentIds: countsByEntry.get(entry.id)?.evidenceDocumentIds ?? [],
  }));
}
export async function lockedBatch(
  ctx: OrgContext,
  tx: DbTransaction,
  creditBatchId: string,
  fallbackObservationId?: string,
) {
  requireOrgScope(ctx);
  const { batch, facility } = await lockEmissionEntryBatch(ctx, tx, creditBatchId);
  if (batch.archivedAt) throw new SafeError("Credit batch was not found.");
  if (facility.archivedAt) throw new SafeError("Facility was not found.");
  const pin = resolveBatchPin([batch]);
  if ("code" in pin) throw new SafeError(REMOVAL_TEMPLATE_BLOCKERS[pin.code]);
  const observation = await getLatestTemplateObservation(ctx, "isometric", pin.pin, tx);
  const fallback = !observation && fallbackObservationId
    ? await getTemplateObservationById(ctx, fallbackObservationId, tx)
    : null;
  const resolvedObservation = observation ?? fallback;
  if (!resolvedObservation)
    throw new SafeError("Read the credit batch's Removal template before adding entries.");
  return { batch, facility, observation: resolvedObservation };
}
async function writeValues(ctx: OrgContext, tx: DbTransaction, id: string, values: EntryValueInput[]) {
  requireOrgScope(ctx);
  await tx
    .delete(emissionEntryValues)
    .where(
      and(eq(emissionEntryValues.organizationId, ctx.organizationId), eq(emissionEntryValues.entryId, id)),
    );
  return tx
    .insert(emissionEntryValues)
    .values(
      normalizedEntryValues(values).map(({ inputKey, magnitude, unit, massDistanceDetail }) => ({
        organizationId: ctx.organizationId,
        entryId: id,
        inputKey,
        magnitude,
        unit,
        massDistanceDetail,
      })),
    )
    .returning();
}
/** A value invalidates every unsubmitted draft's confirmation for this line. */
export async function tombstoneEmissionZeros(
  ctx: OrgContext,
  tx: DbTransaction,
  entry: { creditBatchId: string; removalTemplateId: string; componentId: string; occurredOn: string; holdingRemovalId: string | null },
) {
  requireOrgScope(ctx);
  const before = await tx.select().from(emissionEntries).where(and(
    eq(emissionEntries.organizationId, ctx.organizationId), eq(emissionEntries.creditBatchId, entry.creditBatchId),
    eq(emissionEntries.componentId, entry.componentId), eq(emissionEntries.kind, "zero"), isNull(emissionEntries.deletedAt),
  )).orderBy(emissionEntries.id).for("update");
  if (!before.length) return;
  const correctableIds = before.filter((zero) => {
    const removalId = zero.sentByRemovalId ?? zero.confirmedForRemovalId;
    const window = removalId && (!entry.holdingRemovalId || removalId === entry.holdingRemovalId) && !zero.sendReservedBySubmissionId
      ? emissionCorrectionWindow(ctx, tx, zero.creditBatchId, removalId) : undefined;
    return window && inWindow(entry, window);
  }).map((zero) => zero.id);
  const saved = await tx
    .update(emissionEntries)
    .set({
      deletedAt: new Date(),
      updatedAt: new Date(),
      version: nextVersion(emissionEntries.version),
      contentRevision: nextVersion(emissionEntries.contentRevision),
    })
    .where(
      and(
        eq(emissionEntries.organizationId, ctx.organizationId),
        eq(emissionEntries.creditBatchId, entry.creditBatchId),
        eq(emissionEntries.removalTemplateId, entry.removalTemplateId),
        eq(emissionEntries.componentId, entry.componentId),
        eq(emissionEntries.kind, "zero"),
        sql`${emissionEntries.confirmedForRemovalId} is not null`,
        isNull(emissionEntries.deletedAt),
        isNull(emissionEntries.sendReservedBySubmissionId),
        or(correctableIds.length ? inArray(emissionEntries.id, correctableIds) : undefined, and(
        isNull(emissionEntries.sentByRemovalId),
        sql`not exists (
          select 1 from ${certificationSubmissions}
          where ${certificationSubmissions.organizationId} = ${ctx.organizationId}
            and ${certificationSubmissions.localEntityId} = ${emissionEntries.confirmedForRemovalId}
            and ${certificationSubmissions.localEntityType} = 'removal'
            and (${certificationSubmissions.submittedAt} is not null
              or ${certificationSubmissions.status} in ('submitted', 'accepted'))
        )`)),
      ),
    ).returning();
  for (const row of saved) await recordEmissionEntryActivity(ctx, tx, "deleted", { ...before.find((item) => item.id === row.id)!, values: [] }, { ...row, values: [] });
}
export async function createEmissionEntry(ctx: OrgContext, input: CreateEmissionEntryInput) {
  requireOrgScope(ctx);
  return db.transaction((tx) => createEmissionEntryInTransaction(ctx, tx, input));
}

export async function createEmissionEntryInTransaction(
  ctx: OrgContext, tx: DbTransaction, input: CreateEmissionEntryInput,
) {
  requireOrgScope(ctx);
  const data = createEmissionEntrySchema.parse(input);
  const context = await lockedBatch(ctx, tx, data.creditBatchId);
  return writeEmissionEntryUnderLocks(ctx, tx, data, context);
}
/** Caller holds the facility and batch locks; replacement also holds its old entry. */
async function writeEmissionEntryUnderLocks(
  ctx: OrgContext,
  tx: DbTransaction,
  data: CreateEmissionEntryInput,
  { batch, facility, observation }: Awaited<ReturnType<typeof lockedBatch>>,
  replacementHold?: { replacesEntryId: string; removalId: string },
) {
  requireOrgScope(ctx);
  const active = await tx
    .select({ id: emissionEntries.id })
    .from(emissionEntries)
    .where(
      and(
        eq(emissionEntries.organizationId, ctx.organizationId),
        eq(emissionEntries.creditBatchId, batch.id),
        eq(emissionEntries.removalTemplateId, observation.externalTemplateId),
        eq(emissionEntries.componentId, data.componentId),
        eq(emissionEntries.kind, "value"),
        isNull(emissionEntries.deletedAt),
      ),
    );
  const entryPolicy = entryLine(observation, data.componentId)?.entryPolicy ?? "none";
  const occurredOn = resolveEmissionEntryDate({
    entryPolicy,
    occurredOn: data.occurredOn, batchStartDate: batch.startDate,
    batchEndDate: batch.endDate, timezone: facility.timezone,
  });
  const binding = validateEmissionEntry({
    ...data,
    occurredOn,
    dateDefaulted: entryPolicy === "single" || data.occurredOn === undefined,
    observation,
    batchStartDate: batch.startDate,
    timezone: facility.timezone,
    activeValueCount: active.length,
  });
  if (replacementHold) assertSentEntryInCorrectionWindow(ctx, tx, batch.id, replacementHold.removalId, occurredOn);
  const [entry] = await tx
    .insert(emissionEntries)
    .values({
      organizationId: ctx.organizationId,
      creditBatchId: batch.id,
      removalTemplateId: observation.externalTemplateId,
      observationId: observation.id,
      componentId: data.componentId,
      ...binding,
      kind: "value",
      occurredOn,
      note: data.note,
      createdBy: ctx.userId,
      replacesEntryId: replacementHold?.replacesEntryId ?? null,
    })
    .returning();
  const values = await writeValues(ctx, tx, entry.id, data.values);
  await tombstoneEmissionZeros(ctx, tx, { ...entry, holdingRemovalId: replacementHold?.removalId ?? null });
  await recordEmissionEntryActivity(ctx, tx, "created", null, { ...entry, values });
  return getEmissionEntry(ctx, entry.id, tx);
}

/** Retire a stopped value and carry its evidence to a fresh current-template entry. */
export async function replaceEmissionEntry(ctx: OrgContext, input: ReplaceEmissionEntryInput) {
  requireOrgScope(ctx);
  const data = replaceEmissionEntrySchema.parse(input);
  return mutateEntry(ctx, data.id, data.expectedVersion, async (tx, entry, context) => {
    if (entry.kind !== "value") throw new SafeError("Only value entries can be entered again.");
    const previous = await getTemplateObservationById(ctx, entry.observationId, tx);
    if (!previous) throw new SafeError("The entry's template observation was not found.");
    if (emissionEntryCounts(previous, context.observation, entry.componentId).counts)
      throw new SafeError("This entry still counts. Edit that entry instead.");
    const holdingRemovalId = entryHoldingRemovalId(entry);
    if (holdingRemovalId && isCarriedEmissionCorrection(ctx, tx, entry.creditBatchId, holdingRemovalId)) {
      const receiverObservation = await loadEmissionCorrectionReceiverObservation(
        ctx, tx, entry.creditBatchId, holdingRemovalId, context.batch.facilityId,
      );
      if (!receiverObservation || !isCarryCompatibleLine(entryLine(receiverObservation, entry.componentId)) ||
        !emissionEntryCounts(context.observation, receiverObservation, entry.componentId).counts)
        throw new SafeError("The receiving Removal's template cannot count this carried entry. Review the component in Removal templates before entering it again. Nothing changed.");
    }
    const [deleted] = await tx.update(emissionEntries).set({
      deletedAt: new Date(), updatedAt: new Date(),
      version: nextVersion(emissionEntries.version),
      contentRevision: nextVersion(emissionEntries.contentRevision),
    }).where(and(eq(emissionEntries.organizationId, ctx.organizationId), eq(emissionEntries.id, entry.id))).returning();
    await recordEmissionEntryActivity(ctx, tx, "deleted", entry, { ...deleted, values: entry.values });
    // The sent original names the receiving Removal, including for carried entries.
    // Replacing an unsent replacement preserves that same original and hold.
    const replacement = await writeEmissionEntryUnderLocks(ctx, tx, {
      creditBatchId: entry.creditBatchId, componentId: entry.componentId,
      occurredOn: data.occurredOn, note: data.note, values: data.values,
    }, context, entry.sentByRemovalId || entry.heldForRemovalId ? {
      replacesEntryId: entry.sentByRemovalId ? entry.id : entry.replacesEntryId!,
      removalId: entryHoldingRemovalId(entry)!,
    } : undefined);
    // Documents have polymorphic owners, not an entry-document join table.
    // Keep retained evidence and live uploads; failed uploads remain on the old row.
    // Owner locks precede these document row locks, matching the upload writers.
    await tx.update(documents).set({
      entityId: replacement.id, version: nextVersion(documents.version), updatedAt: new Date(),
    }).where(and(
      eq(documents.organizationId, ctx.organizationId),
      eq(documents.entityType, "emission_entry"), eq(documents.entityId, entry.id),
      inArray(documents.uploadStatus, ["uploaded", "pending"]),
    ));
    return getEmissionEntry(ctx, replacement.id, tx);
  });
}

export async function updateEmissionEntry(ctx: OrgContext, input: UpdateEmissionEntryInput) {
  requireOrgScope(ctx);
  const data = updateEmissionEntrySchema.parse(input);
  return mutateEntry(ctx, data.id, data.expectedVersion, async (tx, entry, context) => {
    // A single-line date is fixed, including when a client still sends its date field.
    if (entry.lineRule === "single") data.occurredOn = undefined;
    if (entry.kind === "value" && (data.values || data.occurredOn)) {
      const values =
        data.values ??
        entry.values.map((value) => ({
          ...value,
          quantityKind: entry.inputShape.find((input) => input.key === value.inputKey)!.quantityKind,
        }));
      const previous = await getTemplateObservationById(ctx, entry.observationId, tx);
      if (!previous || !emissionEntryCounts(previous, context.observation, entry.componentId).counts)
        throw new SafeError("Review the template change before editing this entry's values or date.");
      validateEmissionEntry({
        observation: context.observation,
        componentId: entry.componentId,
        values,
        occurredOn: data.occurredOn ?? entry.occurredOn,
        batchStartDate: context.batch.startDate,
        timezone: context.facility.timezone,
        activeValueCount: 0,
        dateDefaulted: data.occurredOn === undefined,
      });
    }
    const holdingRemovalId = entryHoldingRemovalId(entry);
    if (holdingRemovalId && data.occurredOn) {
      assertSentEntryInCorrectionWindow(ctx, tx, entry.creditBatchId, holdingRemovalId, data.occurredOn);
    }
    const contentChanged =
      (data.occurredOn !== undefined && data.occurredOn !== entry.occurredOn) ||
      (data.values !== undefined &&
        JSON.stringify(normalizedEntryValues(data.values)) !==
          JSON.stringify(normalizedEntryValues(entry.values)));
    const values = data.values ? await writeValues(ctx, tx, entry.id, data.values) : entry.values;
    const [saved] = await tx
      .update(emissionEntries)
      .set({
        ...(data.occurredOn !== undefined ? { occurredOn: data.occurredOn } : {}),
        ...(data.note !== undefined ? { note: data.note } : {}),
        version: nextVersion(emissionEntries.version),
        ...(contentChanged ? { contentRevision: nextVersion(emissionEntries.contentRevision) } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(emissionEntries.organizationId, ctx.organizationId), eq(emissionEntries.id, entry.id)))
      .returning();
    if (entry.kind === "value" && contentChanged) await tombstoneEmissionZeros(ctx, tx, { ...saved, holdingRemovalId: entryHoldingRemovalId(entry) });
    await recordEmissionEntryActivity(ctx, tx, "updated", entry, { ...saved, values });
    return getEmissionEntry(ctx, entry.id, tx);
  });
}
async function mutateEntry<T>(
  ctx: OrgContext,
  id: string,
  expectedVersion: number,
  write: (
    tx: DbTransaction,
    entry: Omit<Awaited<ReturnType<typeof getEmissionEntry>>, "documentCount">,
    context: Awaited<ReturnType<typeof lockedBatch>>,
  ) => Promise<T>,
  deleting = false,
) {
  requireOrgScope(ctx);
  return db.transaction(async (tx) => {
    const initial = await getEmissionEntry(ctx, id, tx);
    // Lineage artifacts, facility, batch, then entry, including confirmation and deletion.
    const context = await lockedBatch(
      ctx,
      tx,
      initial.creditBatchId,
      deleting ? initial.observationId : undefined,
    );
    const locked = await lockWritableEmissionEntry(ctx, tx, id);
    if (locked.creditBatchId !== initial.creditBatchId) throw emissionEntryParentChanged();
    assertRowVersion({ entity: "emission_entry", id, expectedVersion, actualVersion: locked.version });
    if (locked.kind === "zero" && locked.confirmedForRemovalId !== null)
      throw new SafeError("Recorded zeros can only be changed through their Removal.");
    const { values } = await getEmissionEntry(ctx, id, tx);
    return write(tx, { ...locked, values }, context);
  });
}
export async function confirmEmissionEntry(ctx: OrgContext, id: string, expectedVersion: number) {
  requireOrgScope(ctx);
  return mutateEntry(ctx, id, expectedVersion, async (tx, entry, { observation }) => {
    const previous = await getTemplateObservationById(ctx, entry.observationId, tx);
    if (!previous || !emissionEntryCounts(previous, observation, entry.componentId).canConfirm)
      throw new SafeError("This entry no longer matches the template. Enter the values again.");
    const [saved] = await tx
      .update(emissionEntries)
      .set({
        observationId: observation.id,
        version: nextVersion(emissionEntries.version),
        contentRevision: nextVersion(emissionEntries.contentRevision),
        updatedAt: new Date(),
      })
      .where(and(eq(emissionEntries.organizationId, ctx.organizationId), eq(emissionEntries.id, id)))
      .returning();
    if (entry.kind === "value" && !emissionEntryCounts(previous, observation, entry.componentId).counts) await tombstoneEmissionZeros(ctx, tx, { ...saved, holdingRemovalId: entryHoldingRemovalId(entry) });
    await recordEmissionEntryActivity(ctx, tx, "updated", entry, { ...saved, values: entry.values });
    return getEmissionEntry(ctx, id, tx);
  });
}
export async function deleteEmissionEntry(ctx: OrgContext, id: string, expectedVersion: number) {
  requireOrgScope(ctx);
  return mutateEntry(
    ctx,
    id,
    expectedVersion,
    async (tx, entry) => {
      const [saved] = await tx
        .update(emissionEntries)
        .set({
          deletedAt: new Date(),
          updatedAt: new Date(),
          version: nextVersion(emissionEntries.version),
          contentRevision: nextVersion(emissionEntries.contentRevision),
        })
        .where(and(eq(emissionEntries.organizationId, ctx.organizationId), eq(emissionEntries.id, id)))
        .returning();
      await recordEmissionEntryActivity(ctx, tx, "deleted", entry, { ...saved, values: entry.values });
      // Undo restores against this version.
      return { id, version: saved.version };
    },
    true,
  );
}

/** Undo keeps the original values and files. Batch deletion alone retires their documents. */
export async function restoreEmissionEntry(ctx: OrgContext, input: RestoreEmissionEntryInput) {
  requireOrgScope(ctx);
  const data = emissionEntryVersionSchema.parse(input);
  const [initial] = await db.select().from(emissionEntries).where(and(
    eq(emissionEntries.organizationId, ctx.organizationId), eq(emissionEntries.id, data.id),
  ));
  if (!initial) throw new SafeError("The manual entry was not found.");
  return db.transaction(async (tx) => {
    const { batch, facility, observation } = await lockedBatch(ctx, tx, initial.creditBatchId);
    const entry = await lockWritableEmissionEntry(ctx, tx, data.id, { includeDeleted: true });
    if (entry.creditBatchId !== initial.creditBatchId || entry.kind !== initial.kind) throw emissionEntryParentChanged();
    assertRowVersion({ entity: "emission_entry", id: entry.id, expectedVersion: data.expectedVersion, actualVersion: entry.version });
    if (!entry.deletedAt) throw new SafeError("This manual entry was already restored. Refresh the page.");
    if (entry.confirmedForRemovalId !== null)
      throw new SafeError("Recorded zeros can only be changed through their Removal.");
    const previous = await getTemplateObservationById(ctx, entry.observationId, tx);
    if (!previous || !emissionEntryCounts(previous, observation, entry.componentId).counts)
      throw new SafeError("This entry no longer matches the template. Enter the values again.");
    const values = await tx.select().from(emissionEntryValues).where(and(
      eq(emissionEntryValues.organizationId, ctx.organizationId), eq(emissionEntryValues.entryId, entry.id),
    ));
    const siblings = await tx.select().from(emissionEntries).where(and(
      eq(emissionEntries.organizationId, ctx.organizationId), eq(emissionEntries.creditBatchId, batch.id),
      eq(emissionEntries.componentId, entry.componentId), isNull(emissionEntries.deletedAt),
    ));
    const common = { observation, componentId: entry.componentId, occurredOn: entry.occurredOn,
      batchStartDate: batch.startDate, timezone: facility.timezone, dateDefaulted: true,
      activeValueCount: siblings.filter((sibling) => sibling.kind === "value").length };
    validateEmissionEntry({ ...common, values: values.map((value) => ({ ...value,
      quantityKind: entry.inputShape.find((shape) => shape.key === value.inputKey)!.quantityKind,
    })) });
    await tombstoneEmissionZeros(ctx, tx, { ...entry, holdingRemovalId: entryHoldingRemovalId(entry) });
    const [saved] = await tx.update(emissionEntries).set({
      deletedAt: null, updatedAt: new Date(), version: nextVersion(emissionEntries.version),
      contentRevision: nextVersion(emissionEntries.contentRevision),
    }).where(and(eq(emissionEntries.organizationId, ctx.organizationId), eq(emissionEntries.id, entry.id))).returning();
    await recordEmissionEntryActivity(ctx, tx, "updated", { ...entry, values }, { ...saved, values });
    return getEmissionEntry(ctx, entry.id, tx);
  });
}
