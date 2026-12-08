import { tripTemplate } from "./helpers/delivery-transport-template-fixture";
import { EMISSION_ENTRIES_CHANGED } from "@/lib/certification/emission-entry-messages";
import { DomainError } from "@/lib/domain-errors";
import { claimSubmissionDraft, markSubmissionAttemptStarted } from "@/data-access/certification-submissions";
import { SUBMISSION_EXTERNAL_MUTATIONS, SUBMISSION_METADATA_KEYS } from "@/lib/certification/submission-metadata";
import { deleteCreditBatch } from "@/data-access/credit-batches";
import { syncCreditBatchEntryDates } from "@/data-access/credit-batch-entry-dates";
import { emissionCorrectionWindow } from "@/data-access/emission-entry-corrections";
import type { PoolClient } from "pg";
import { pgSchema, integer, text } from "drizzle-orm/pg-core";
import { listEmissionEntryDraftContenders } from "@/data-access/emission-entry-contenders";
import { removalEntryOwner } from "@/lib/certification/removal-emission-contributions";
import { withGhgVerifierSubmissionLock } from "@/data-access/ghg-verifier-submission-lock";
import { buildProductionBatchReference } from "@/lib/isometric/production-batches";
import { requestDocumentUploadInTransaction, confirmDocumentUploadInTransaction, uploadFactsFor } from "@/data-access/document-writes";
import { cleanupDocumentUploads } from "./helpers/document-upload-cleanup";
import { deliveries, documents } from "@/db/schema";
import { insertDocument, listDocumentsForEntity, listEmissionEntryDocumentsByIds } from "@/data-access/documents";
import { collectCandidateSourceDocumentsForRemoval } from "@/lib/certification/source-candidates";
import { planRemovalEvidence } from "@/lib/certification/removal-evidence-plan";
import { frozenEntriesForAttempt } from "@/lib/certification/removal-entry-context";
import { discardLocalRemovalDraft } from "@/data-access/certifier-removals";
import { deleteCreditBatchApplicationSlices } from "@/data-access/credit-batch-delete-slices";
/** Real PostgreSQL coverage. Deliberately not run by the offline implementation verification. */
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { and, eq, inArray, or } from "drizzle-orm";
import { db } from "@/db";
import { activityEvents, certificationSubmissions, creditBatchApplications, creditBatches, emissionEntries, emissionEntryValues,
  removalTemplateObservations, users, certifierRemovals, certifierGhgStatements, certifierProductionBatches, organizations, facilities, certifierProjects, samples } from "@/db/schema";
import { createEmissionEntry, createEmissionEntryInTransaction, deleteEmissionEntry, getEmissionEntry, updateEmissionEntry, replaceEmissionEntry } from "@/data-access/emission-entries";
import { assertEmissionEntryDocumentWritable, lockEmissionEntryBatch } from "@/data-access/emission-entry-lock";
import { isRemovalZeroEditable, recordEmissionZeros, undoEmissionZeros } from "@/data-access/emission-zeros";
import { reserveProductionEmissionsClaims, rejectSubmissionAndReleaseProductionClaims } from "@/data-access/production-claim-reservations";
import { markSubmissionSubmitted, retireStaleSubmissionDraft } from "@/data-access/submission-ledger-transitions";
import { claimRemovalDeletion, finalizeRemovalDeletion } from "@/data-access/certifier-removal-deletion";
import { loadBatchEmissionEntryFacts } from "@/data-access/emission-entry-facts";
import { deriveRemovalEntryContributions } from "@/lib/certification/removal-emission-contributions";
import { readRemovalEntrySnapshot, type ObservedEntryRevision } from "@/lib/certification/removal-entry-snapshot";
import { cleanupLineageFixture, createLineageFixture, type LineageFixture } from "./helpers/certification-lineage-fixture";
import { ensureTestOrg, makeTestOrgContext, TEST_ORG_ID, TEST_SITE_POSITION } from "./helpers/test-org";

const correctionRemote = vi.hoisted(() => ({ status: "AWAITING_VERIFICATION", submitted_at: "2099-01-01T00:00:00Z", ghg_entry_ids: ["correction-original"] }));
vi.mock("@/lib/isometric/ghg-statements", () => ({ getGhgStatement: async () => correctionRemote }));
vi.mock("@/data-access/certifier-credentials", () => ({ resolveIsometricClient: async () => ({}) }));
const userId = `entry-claims-${crypto.randomUUID()}`;
const ctx = { ...makeTestOrgContext(userId), orgRole: "admin" as const };
let fixture: LineageFixture;
let second: LineageFixture | undefined;
let observation: typeof removalTemplateObservations.$inferSelect;
const NEWER_DOCUMENT_COUNT = 201;
const CORRECTION_LOCK_WAIT_MS = 5_000;
const correctionActivity = pgSchema("pg_catalog").view("pg_stat_activity", {
  pid: integer("pid"), waitEventType: text("wait_event_type"),
}).existing();
const shape = [{ key: "electricity_use", type: "monitored" as const, quantityKind: "energy" as const }];
beforeAll(async () => { await ensureTestOrg(); });
beforeEach(async () => {
  await db.insert(users).values({ id: userId, email: `${userId}@example.test`, emailVerified: true }).onConflictDoNothing();
  correctionRemote.status = "AWAITING_VERIFICATION";
  correctionRemote.ghg_entry_ids = ["correction-original"];
  fixture = await createLineageFixture("none");
  [observation] = await db.insert(removalTemplateObservations).values({
    organizationId: TEST_ORG_ID, provider: "isometric", externalProjectId: "project", externalTemplateId: `claims-${crypto.randomUUID()}`,
    semanticFingerprint: "claims", fullFingerprint: "claims", definition: { groups: [{ id: "pyrolysis", key: "pyrolysis", displayName: "Group", description: "",
      components: ["line", "zero"].map(id => ({ id, displayName: id, description: null, blueprintKey: "grid_electricity_use", inputs: shape })),
    }, ...tripTemplate.definition.groups] }, enrichment: { transport: { mass_distance: { unit: "tonne * km" } }, line: { electricity_use: { unit: "kWh" } }, zero: { electricity_use: { unit: "kWh" } } },
    lineSources: { ...tripTemplate.lineSources, line: { scope: "operating", entryPolicy: "additive", origin: "reviewed" }, zero: { scope: "operating", entryPolicy: "additive", origin: "reviewed" } },
  }).returning();
  await db.update(creditBatches).set({ removalTemplateId: observation.externalTemplateId }).where(eq(creditBatches.id, fixture.batchId));
});
afterEach(async () => {
  const entries = await db.select({ id: emissionEntries.id }).from(emissionEntries).where(eq(emissionEntries.creditBatchId, fixture.batchId));
  if (entries.length) {
    await db.delete(emissionEntryValues).where(inArray(emissionEntryValues.entryId, entries.map(row => row.id)));
    await db.delete(emissionEntries).where(inArray(emissionEntries.id, entries.map(row => row.id)));
  }
  await db.update(creditBatches).set({ productionEmissionsClaimedByRemovalId: null, productionEmissionsClaimReservedBySubmissionId: null }).where(eq(creditBatches.id, fixture.batchId));
  await db.update(deliveries).set({ transportReservedBySubmissionId: null }).where(and(eq(deliveries.organizationId, ctx.organizationId), eq(deliveries.id, fixture.deliveryId)));
  if (second) {
    await db.update(creditBatchApplications).set({ creditBatchId: second.batchId }).where(eq(creditBatchApplications.removalId, second.removalId));
    await cleanupLineageFixture(second);
    second = undefined;
  }
  await db.delete(certifierProjects).where(eq(certifierProjects.facilityId, fixture.facilityId));
  await cleanupLineageFixture(fixture);
  await db.delete(removalTemplateObservations).where(eq(removalTemplateObservations.externalTemplateId, observation.externalTemplateId));
  await db.delete(activityEvents).where(eq(activityEvents.actorUserId, userId));
  await db.delete(users).where(eq(users.id, userId));
});
async function value(occurredOn = "2026-06-10") {
  return createEmissionEntry(ctx, { creditBatchId: fixture.batchId, componentId: "line", occurredOn,
    values: [{ inputKey: "electricity_use", quantityKind: "energy", magnitude: "2", unit: "kWh" }] });
}
async function draft(frozenEntrySet: { entryId: string; contentRevision: number }[], removalId = fixture.removalId, version = 1) {
  const [row] = await db.insert(certificationSubmissions).values({ organizationId: ctx.organizationId, provider: "isometric", submissionType: "removal",
    localEntityType: "removal", localEntityId: removalId, version, status: "draft", lockedAt: new Date(),
    payloadHash: crypto.randomUUID(), payloadSnapshot: { frozenEntrySet, templateObservationId: observation.id },
  }).returning();
  return row;
}
function observedEntry(
  { id, contentRevision, version, heldForRemovalId }: Awaited<ReturnType<typeof getEmissionEntry>>,
): ObservedEntryRevision {
  return { entryId: id, contentRevision, version, heldForRemovalId };
}
function reserve(row: Awaited<ReturnType<typeof draft>>, production = true, observedMemberEntries?: ObservedEntryRevision[]) {
  return reserveProductionEmissionsClaims(ctx, { removalId: row.localEntityId, submissionId: row.id,
    creditBatchIds: production ? [fixture.batchId] : [], entryClaim: { observedMemberEntries, memberBatchIds: [fixture.batchId], frozenEntrySet: readRemovalEntrySnapshot(row).frozenEntrySet } });
}
it("atomically races entry and production reservations for overlapping Removals", async () => {
  second = await createLineageFixture("none");
  await db.update(creditBatchApplications).set({ creditBatchId: fixture.batchId }).where(eq(creditBatchApplications.removalId, second.removalId));
  const entry = await value();
  const frozen = [{ entryId: entry.id, contentRevision: entry.contentRevision }];
  const a = await draft(frozen);
  const b = await draft(frozen, second.removalId);
  const outcomes = await Promise.allSettled([reserve(a), reserve(b)]);
  expect(outcomes.filter(row => row.status === "fulfilled")).toHaveLength(1);
  const [batch] = await db.select().from(creditBatches).where(eq(creditBatches.id, fixture.batchId));
  expect((await getEmissionEntry(ctx, entry.id)).sendReservedBySubmissionId).toBe(batch.productionEmissionsClaimReservedBySubmissionId);
});
it.each(["added", "edited", "deleted"] as const)("rejects when a member entry is %s before reserving entries, delivery or production", async change => {
  const reviewed = await value();
  const frozenEntrySet = [{ entryId: reviewed.id, contentRevision: reviewed.contentRevision }];
  const observedMemberEntries = [observedEntry(reviewed)];
  const row = await draft(frozenEntrySet);
  // Exercise a previously unselected entry so the frozen-entry guard cannot catch the change.
  if (change === "added") {
    await value();
  } else {
    const extra = await value();
    observedMemberEntries.push(observedEntry(extra));
    if (change === "deleted") await deleteEmissionEntry(ctx, extra.id, extra.version);
    else await updateEmissionEntry(ctx, { id: extra.id, expectedVersion: extra.version, occurredOn: "2026-06-20" });
  }
  await expectChangedBeforeReserving(row, observedMemberEntries);
});

async function expectChangedBeforeReserving(row: Awaited<ReturnType<typeof draft>>, observedMemberEntries: ObservedEntryRevision[]) {
  const reservation = reserveProductionEmissionsClaims(ctx, {
    removalId: row.localEntityId, submissionId: row.id, creditBatchIds: [fixture.batchId],
    countedDeliveryIds: [fixture.deliveryId],
    entryClaim: { memberBatchIds: [fixture.batchId], frozenEntrySet: readRemovalEntrySnapshot(row).frozenEntrySet, observedMemberEntries },
  });
  await expect(reservation).rejects.toBeInstanceOf(DomainError);
  await expect(reservation).rejects.toMatchObject({ code: "conflict", message: EMISSION_ENTRIES_CHANGED, retryable: true });
  expect(await db.select().from(emissionEntries).where(and(
    eq(emissionEntries.organizationId, ctx.organizationId), eq(emissionEntries.sendReservedBySubmissionId, row.id),
  ))).toEqual([]);
  expect(await db.select().from(deliveries).where(and(
    eq(deliveries.organizationId, ctx.organizationId), eq(deliveries.transportReservedBySubmissionId, row.id),
  ))).toEqual([]);
  expect(await readBatchReservation()).toBeNull();
}

async function readBatchReservation() {
  const [batch] = await db.select().from(creditBatches).where(eq(creditBatches.id, fixture.batchId));
  return batch.productionEmissionsClaimReservedBySubmissionId;
}

it("rejects when another Removal releases an in-window member entry after the freshness read", async () => {
  second = await createLineageFixture("none");
  await db.update(creditBatchApplications).set({ creditBatchId: fixture.batchId }).where(and(
    eq(creditBatchApplications.organizationId, ctx.organizationId), eq(creditBatchApplications.removalId, second.removalId),
  ));
  const inWindowDate = "2026-06-15";
  const reviewed = await value(inWindowDate);
  const extra = await value(inWindowDate);
  const other = await draft([{ entryId: extra.id, contentRevision: extra.contentRevision }], second.removalId);
  await reserve(other, false);

  const row = await draft([{ entryId: reviewed.id, contentRevision: reviewed.contentRevision }]);
  const reserved = await getEmissionEntry(ctx, extra.id);
  expect(reserved.sendReservedBySubmissionId).toBe(other.id);
  const observedMemberEntries = [observedEntry(reviewed), observedEntry(reserved)];

  await rejectSubmissionAndReleaseProductionClaims(ctx, {
    submissionId: other.id, expectedLockedAt: other.lockedAt!, errorMessage: "fixture failure",
  });
  expect(await getEmissionEntry(ctx, extra.id)).toMatchObject({
    sendReservedBySubmissionId: null, contentRevision: reserved.contentRevision, version: reserved.version + 1,
  });

  await expect(reserve(row, true, observedMemberEntries)).rejects.toMatchObject({
    code: "conflict", message: EMISSION_ENTRIES_CHANGED, retryable: true,
  });
  expect((await getEmissionEntry(ctx, reviewed.id)).sendReservedBySubmissionId).toBeNull();
  expect((await getEmissionEntry(ctx, extra.id)).sendReservedBySubmissionId).toBeNull();
  expect(await readBatchReservation()).toBeNull();
});

it("rejects a member entry added after the freshness read on a delivery-only retry", async () => {
  const row = await draft([]);
  const args = {
    removalId: fixture.removalId, submissionId: row.id, creditBatchIds: [], countedDeliveryIds: [fixture.deliveryId],
    entryClaim: { memberBatchIds: [fixture.batchId], frozenEntrySet: [], observedMemberEntries: [] },
  };
  await reserveProductionEmissionsClaims(ctx, args);
  try {
    const [delivery] = await db.select().from(deliveries).where(and(
      eq(deliveries.organizationId, ctx.organizationId), eq(deliveries.id, fixture.deliveryId),
    ));
    expect(delivery.transportReservedBySubmissionId).toBe(row.id);
    expect(await readBatchReservation()).toBeNull();

    const extra = await value();
    await expect(reserveProductionEmissionsClaims(ctx, args)).rejects.toMatchObject({
      code: "conflict", message: EMISSION_ENTRIES_CHANGED, retryable: true,
    });
    expect((await getEmissionEntry(ctx, extra.id)).sendReservedBySubmissionId).toBeNull();
  } finally {
    await rejectSubmissionAndReleaseProductionClaims(ctx, {
      submissionId: row.id, expectedLockedAt: row.lockedAt!, errorMessage: "fixture cleanup",
    });
  }
});

it.each(["deleted", "outside the window"])("reserves the reviewed set when the new entry is %s", async kind => {
  const reviewed = await value();
  const row = await draft([{ entryId: reviewed.id, contentRevision: reviewed.contentRevision }]);
  const extra = await value();
  if (kind === "deleted") await deleteEmissionEntry(ctx, extra.id, extra.version);
  else await updateEmissionEntry(ctx, { id: extra.id, expectedVersion: extra.version, occurredOn: "2026-06-20" });
  const observedMemberEntries = [observedEntry(reviewed)];
  if (kind !== "deleted") {
    observedMemberEntries.push(observedEntry(await getEmissionEntry(ctx, extra.id)));
  }
  await reserve(row, true, observedMemberEntries);
  expect((await getEmissionEntry(ctx, reviewed.id)).sendReservedBySubmissionId).toBe(row.id);
  const [unselected] = await db.select().from(emissionEntries).where(and(
    eq(emissionEntries.organizationId, ctx.organizationId), eq(emissionEntries.id, extra.id),
  ));
  expect(unselected.sendReservedBySubmissionId).toBeNull();
  expect(await readBatchReservation()).toBe(row.id);
});
it("resumes an entry-only reservation after another entry becomes eligible", async () => {
  const reviewed = await value();
  const row = await draft([{ entryId: reviewed.id, contentRevision: reviewed.contentRevision }]);
  await reserve(row, false, [observedEntry(reviewed)]);
  const extra = await value();
  await reserve(row, false, [observedEntry(await getEmissionEntry(ctx, reviewed.id))]);
  expect((await getEmissionEntry(ctx, reviewed.id)).sendReservedBySubmissionId).toBe(row.id);
  expect((await getEmissionEntry(ctx, extra.id)).sendReservedBySubmissionId).toBeNull();
});

it.each(["stale", "reviewed"])("checks new entries before taking a %s predecessor's reservation", async kind => {
  const reviewed = await value();
  const frozen = [{ entryId: reviewed.id, contentRevision: reviewed.contentRevision }];
  const previous = await draft(frozen);
  await reserve(previous);
  await db.update(certificationSubmissions).set(kind === "stale" ? { lockedAt: new Date(0) } : {
    metadata: { externalMutation: "none", lastAttemptOutcome: "interrupted", evidenceRefreshCandidates: [] },
  }).where(eq(certificationSubmissions.id, previous.id));
  const observedMemberEntries = [observedEntry(await getEmissionEntry(ctx, reviewed.id))];
  const next = await draft(frozen, fixture.removalId, 2);
  if (kind === "reviewed") await db.update(certificationSubmissions).set({
    metadata: { supersedePreviousId: previous.id },
  }).where(eq(certificationSubmissions.id, next.id));
  await value();
  await expect(reserve(next, true, observedMemberEntries)).rejects.toMatchObject({ code: "conflict", message: EMISSION_ENTRIES_CHANGED, retryable: true });
  expect(await readBatchReservation()).toBe(previous.id);
  expect((await getEmissionEntry(ctx, reviewed.id)).sendReservedBySubmissionId).toBe(previous.id);
});
it("rolls back production reservation on a frozen revision mismatch", async () => {
  const entry = await value();
  const row = await draft([{ entryId: entry.id, contentRevision: entry.contentRevision }]);
  await updateEmissionEntry(ctx, { id: entry.id, expectedVersion: entry.version, occurredOn: "2026-06-11" });
  await expect(reserve(row)).rejects.toThrow("Emissions entries changed");
  const [batch] = await db.select().from(creditBatches).where(eq(creditBatches.id, fixture.batchId));
  expect(batch.productionEmissionsClaimReservedBySubmissionId).toBeNull();
});
it.each([false, true])("release preserves zero ownership and keeps ambiguous reservations (%s)", async (ambiguous) => {
  const zeros = await recordEmissionZeros(ctx, { removalId: fixture.removalId, creditBatchId: fixture.batchId, componentIds: ["zero"] });
  const zero = await getEmissionEntry(ctx, zeros.entryIds[0]);
  const row = await draft([{ entryId: zero.id, contentRevision: zero.contentRevision }]);
  await reserve(row);
  if (ambiguous) await db.update(certificationSubmissions).set({ metadata: { externalMutation: "possible" } }).where(eq(certificationSubmissions.id, row.id));
  await rejectSubmissionAndReleaseProductionClaims(ctx, { submissionId: row.id, expectedLockedAt: row.lockedAt!, errorMessage: "fixture failure" });
  const saved = await getEmissionEntry(ctx, zero.id);
  expect(saved.sendReservedBySubmissionId).toBe(ambiguous ? row.id : null);
  expect(saved.confirmedForRemovalId).toBe(fixture.removalId);
  expect(saved.deletedAt).toBeNull();
});
it("refuses edits and evidence changes while reserved, while a new entry joins only the next contribution", async () => {
  const entry = await value();
  const row = await draft([{ entryId: entry.id, contentRevision: entry.contentRevision }]);
  await reserve(row);
  const locked = await getEmissionEntry(ctx, entry.id);
  await expect(updateEmissionEntry(ctx, { id: entry.id, expectedVersion: locked.version, note: "changed" })).rejects.toThrow("reserved or sent");
  await expect(assertEmissionEntryDocumentWritable(ctx, entry.id)).rejects.toThrow("reserved or sent");
  const next = await value();
  await reserve(row); // Exact frozen retry must not capture next.
  expect((await getEmissionEntry(ctx, next.id)).sendReservedBySubmissionId).toBeNull();
  await markSubmissionSubmitted(ctx, row.id, { externalId: "ghg-fixture", expectedLockedAt: row.lockedAt!,
    productionEmissionsClaim: { removalId: fixture.removalId, creditBatchIds: [fixture.batchId] } });
  expect((await getEmissionEntry(ctx, entry.id)).sentByRemovalId).toBe(fixture.removalId);
  expect((await getEmissionEntry(ctx, next.id)).sentByRemovalId).toBeNull();
});
it("rolls the submitted stamp back when an expected entry reservation is missing", async () => {
  const entry = await value();
  const row = await draft([{ entryId: entry.id, contentRevision: entry.contentRevision }]);
  await reserve(row);
  await db.update(emissionEntries).set({ sendReservedBySubmissionId: null }).where(eq(emissionEntries.id, entry.id));
  await expect(markSubmissionSubmitted(ctx, row.id, { externalId: "ghg-fixture", expectedLockedAt: row.lockedAt!,
    productionEmissionsClaim: { removalId: fixture.removalId, creditBatchIds: [fixture.batchId] } })).rejects.toThrow("reservation changed");
  const [saved] = await db.select().from(certificationSubmissions).where(eq(certificationSubmissions.id, row.id));
  expect(saved.status).toBe("draft");
});
it("never includes a tombstoned entry in the manifest or frozen set", async () => {
  const entry = await value();
  await deleteEmissionEntry(ctx, entry.id, entry.version);
  const { entries } = await loadBatchEmissionEntryFacts(ctx, fixture.batchId, observation);
  const result = deriveRemovalEntryContributions({ removalId: fixture.removalId, memberBatchIds: [fixture.batchId], window: { start: "2026-06-01", end: "2026-06-16" },
    contenders: [], entries, lineSources: observation.lineSources, monitoredInputs: [{ componentId: "line", inputKey: "electricity_use", unit: "kWh" }] });
  expect(result.manifest).toEqual([]);
  expect(result.entrySet).toEqual([]);
});
it("finalizes draft deletion with zero activity and no dangling owner FK", async () => {
  const zero = await recordEmissionZeros(ctx, { removalId: fixture.removalId, creditBatchId: fixture.batchId, componentIds: ["zero"] });
  const entry = await value();
  const zeroRow = await getEmissionEntry(ctx, zero.entryIds[0]);
  const attempt = await draft([{ entryId: entry.id, contentRevision: entry.contentRevision }, { entryId: zeroRow.id, contentRevision: zeroRow.contentRevision }]);
  await reserve(attempt);
  await db.update(certificationSubmissions).set({ lockedAt: new Date(0) }).where(eq(certificationSubmissions.id, attempt.id));
  const claim = await claimRemovalDeletion(ctx, fixture.facilityId, fixture.removalId);
  await finalizeRemovalDeletion(ctx, claim, { deletedGhgEntryIds: [], deletedBiocharApplicationIds: [], absentGhgEntryIds: [], absentBiocharApplicationIds: [], unresolvedBiocharApplicationReferences: [],
    productionBatches: (claim.productionBatches ?? []).map((batch) => ({ creditBatchId: batch.creditBatchId, externalId: batch.externalProductionBatchId, outcome: "absent" as const })) });
  expect(await db.select().from(emissionEntries).where(eq(emissionEntries.id, zero.entryIds[0]))).toEqual([]);
  expect(await db.select().from(certifierRemovals).where(eq(certifierRemovals.id, fixture.removalId))).toEqual([]);
  expect((await getEmissionEntry(ctx, entry.id)).sendReservedBySubmissionId).toBeNull();
  expect(await db.select().from(activityEvents).where(and(eq(activityEvents.entityId, zero.entryIds[0]), eq(activityEvents.action, "deleted")))).toHaveLength(1);
});
it("enforces composite organization FKs for claims and zero ownership", async () => {
  const entry = await value();
  const orgId = `foreign-claims-${crypto.randomUUID()}`;
  await db.insert(organizations).values({ id: orgId, name: "Foreign claims fixture", slug: orgId });
  const [facility] = await db.insert(facilities).values({ ...TEST_SITE_POSITION, organizationId: orgId, code: "FK-CLAIMS", name: "Foreign claims", timezone: "UTC" }).returning();
  const [removal] = await db.insert(certifierRemovals).values({ organizationId: orgId, facilityId: facility.id, code: "RM-FK-CLAIMS" }).returning();
  const [submission] = await db.insert(certificationSubmissions).values({ organizationId: orgId, provider: "isometric", submissionType: "removal", localEntityType: "removal", localEntityId: removal.id }).returning();
  try {
    for (const patch of [{ sentByRemovalId: removal.id }, { confirmedForRemovalId: removal.id, kind: "zero" as const }, { sendReservedBySubmissionId: submission.id }]) {
      await expect(db.update(emissionEntries).set(patch).where(eq(emissionEntries.id, entry.id))).rejects.toThrow();
    }
  } finally {
    await db.delete(certificationSubmissions).where(eq(certificationSubmissions.id, submission.id));
    await db.delete(certifierRemovals).where(eq(certifierRemovals.id, removal.id));
    await db.delete(facilities).where(eq(facilities.id, facility.id));
    await db.delete(organizations).where(eq(organizations.id, orgId));
  }
});
it("records activity when a new value tombstones an unsubmitted draft's zero", async () => {
  const zeros = await recordEmissionZeros(ctx, { removalId: fixture.removalId, creditBatchId: fixture.batchId, componentIds: ["line"] });
  await value();
  const [zero] = await db.select().from(emissionEntries).where(eq(emissionEntries.id, zeros.entryIds[0]));
  expect(zero.deletedAt).not.toBeNull();
  expect(zero.confirmedForRemovalId).toBe(fixture.removalId);
  expect(await db.select().from(activityEvents).where(and(eq(activityEvents.entityId, zero.id), eq(activityEvents.action, "deleted")))).toHaveLength(1);
});
it("reports whether recorded zeros can still change, by the check the writer applies", async () => {
  expect(await isRemovalZeroEditable(ctx, fixture.removalId)).toBe(true);
  expect(await isRemovalZeroEditable(ctx, crypto.randomUUID())).toBe(false);
  // Another organization never sees a Removal as editable.
  expect(await isRemovalZeroEditable({ ...ctx, organizationId: crypto.randomUUID() }, fixture.removalId)).toBe(false);

  // A live attempt (fresh lock) freezes the zeros, and so does the writer.
  const live = await draft([]);
  expect(await isRemovalZeroEditable(ctx, fixture.removalId)).toBe(false);
  await expect(recordEmissionZeros(ctx, { removalId: fixture.removalId, creditBatchId: fixture.batchId, componentIds: ["zero"] }))
    .rejects.toThrow("unsubmitted, idle Removal");

  // A released attempt that never submitted leaves them editable again.
  await db.update(certificationSubmissions).set({ status: "rejected" }).where(eq(certificationSubmissions.id, live.id));
  expect(await isRemovalZeroEditable(ctx, fixture.removalId)).toBe(true);

  // A submitted Removal is frozen for good.
  await db.update(certificationSubmissions).set({ status: "submitted", submittedAt: new Date() }).where(eq(certificationSubmissions.id, live.id));
  expect(await isRemovalZeroEditable(ctx, fixture.removalId)).toBe(false);
});

it.each([
  { name: "releases a retired attempt so its entry can be edited", resume: false },
  { name: "retains all reservations when a second worker resumes the same draft", resume: true },
])("$name", async ({ resume }) => {
  const entry = await value();
  const row = await draft([{ entryId: entry.id, contentRevision: entry.contentRevision }]);
  const firstLease = resume ? new Date(0) : row.lockedAt!;
  const submissionFilter = and(eq(certificationSubmissions.organizationId, ctx.organizationId), eq(certificationSubmissions.id, row.id));
  await db.update(certificationSubmissions).set({ lockedAt: firstLease,
    metadata: { [SUBMISSION_METADATA_KEYS.externalMutation]: SUBMISSION_EXTERNAL_MUTATIONS.none },
  }).where(submissionFilter);
  await reserveProductionEmissionsClaims(ctx, { removalId: row.localEntityId, submissionId: row.id,
    creditBatchIds: [fixture.batchId], countedDeliveryIds: [fixture.deliveryId], now: firstLease,
    entryClaim: { memberBatchIds: [fixture.batchId], frozenEntrySet: readRemovalEntrySnapshot(row).frozenEntrySet } });
  const deliveryReservation = async () => (await db.select().from(deliveries).where(and(
    eq(deliveries.organizationId, ctx.organizationId), eq(deliveries.id, fixture.deliveryId),
  )))[0].transportReservedBySubmissionId;
  const batchReservation = async () => (await db.select().from(creditBatches).where(and(eq(creditBatches.organizationId, ctx.organizationId), eq(creditBatches.id, fixture.batchId))))[0].productionEmissionsClaimReservedBySubmissionId;
  const readSubmission = async () => (await db.select().from(certificationSubmissions).where(submissionFilter))[0];
  const retire = (expectedLockedAt: Date) => retireStaleSubmissionDraft(ctx, row.id, { expectedLockedAt, reason: "fixture drift" });
  expect(await deliveryReservation()).toBe(row.id);
  if (resume) {
    const resumed = await claimFixtureRemoval({ payloadHash: row.payloadHash! });
    expect(resumed).toMatchObject({ kind: "claimed", resumed: true, row: { id: row.id } });
    if (resumed.kind !== "claimed" || !resumed.row.lockedAt) throw new Error("Expected a renewed draft lease");
    const secondLease = resumed.row.lockedAt;
    expect(await retire(firstLease)).toBe(false);
    expect(await readSubmission()).toMatchObject({ status: "draft", lockedAt: secondLease });
    expect(await markSubmissionAttemptStarted(ctx, row.id, secondLease)).toBe(true);
    expect(await retire(firstLease)).toBe(false);
    expect(await retire(secondLease)).toBe(false);
    expect(await readSubmission()).toMatchObject({ status: "draft", lockedAt: secondLease,
      metadata: { [SUBMISSION_METADATA_KEYS.externalMutation]: SUBMISSION_EXTERNAL_MUTATIONS.possible } });
    expect((await getEmissionEntry(ctx, entry.id)).sendReservedBySubmissionId).toBe(row.id);
    expect(await deliveryReservation()).toBe(row.id);
    expect(await batchReservation()).toBe(row.id);
    return;
  }
  expect(await retire(firstLease)).toBe(true);
  expect(await readSubmission()).toMatchObject({ status: "superseded", lockedAt: null });
  expect(await deliveryReservation()).toBeNull();
  const released = await getEmissionEntry(ctx, entry.id);
  expect(released.sendReservedBySubmissionId).toBeNull();
  await updateEmissionEntry(ctx, { id: entry.id, expectedVersion: released.version, note: "editable again" });
  expect((await getEmissionEntry(ctx, entry.id)).note).toBe("editable again");
  expect(await batchReservation()).toBeNull();
});
it.each(["discard", "orphan GC"])("deletes ledger-less zeros through %s with activity history", async (path) => {
  const zero = await recordEmissionZeros(ctx, { removalId: fixture.removalId, creditBatchId: fixture.batchId, componentIds: ["zero"] });
  if (path === "discard") await discardLocalRemovalDraft(ctx, fixture.facilityId, fixture.removalId);
  else await db.transaction(async (tx) => {
    await tx.select().from(creditBatches).where(eq(creditBatches.id, fixture.batchId)).for("update");
    await deleteCreditBatchApplicationSlices(ctx, tx, fixture.batchId);
  });
  expect(await db.select().from(emissionEntries).where(eq(emissionEntries.id, zero.entryIds[0]))).toEqual([]);
  expect(await db.select().from(certifierRemovals).where(eq(certifierRemovals.id, fixture.removalId))).toEqual([]);
  expect(await db.select().from(activityEvents).where(and(eq(activityEvents.entityId, zero.entryIds[0]), eq(activityEvents.action, "deleted")))).toHaveLength(1);
});

it("retries an empty frozen set after production reservation and a new entry", async () => {
  const row = await draft([]);
  await reserve(row, true, []);
  await value();
  const [batch] = await db.select().from(creditBatches).where(eq(creditBatches.id, fixture.batchId));
  const entryFacts = await loadBatchEmissionEntryFacts(ctx, fixture.batchId, observation);
  const frozen = frozenEntriesForAttempt(row, { batchFacts: { [fixture.batchId]: { ...entryFacts, automaticFigures: {},
    productionReservationSubmissionId: batch.productionEmissionsClaimReservedBySubmissionId } } });
  expect(frozen).toEqual([]);
  await reserve(row, true, []);
  await markSubmissionSubmitted(ctx, row.id, { externalId: "empty-fixture", expectedLockedAt: row.lockedAt!,
    productionEmissionsClaim: { removalId: fixture.removalId, creditBatchIds: [fixture.batchId] } });
  const entries = await db.select().from(emissionEntries).where(eq(emissionEntries.creditBatchId, fixture.batchId));
  expect(entries).toHaveLength(1);
  expect(entries[0].sentByRemovalId).toBeNull();
});

it("plans the exact file of an entry on the submitted contribution path", async () => {
  const entry = await value();
  const document = await insertDocument(ctx, { entityType: "emission_entry", entityId: entry.id,
    documentType: "pdf", fileName: "Entry evidence.pdf", fileUrl: "https://example.test/evidence.pdf" });
  try {
    const { entries } = await loadBatchEmissionEntryFacts(ctx, fixture.batchId, observation);
    const contributions = deriveRemovalEntryContributions({ removalId: fixture.removalId,
      memberBatchIds: [fixture.batchId], window: { start: "2026-06-01", end: "2026-06-16" },
      contenders: [{ contenderKind: "draft", removalId: fixture.removalId, createdAt: "2026-06-16",
        creditBatchIds: [fixture.batchId], window: { start: "2026-06-01", end: "2026-06-16" } }],
      entries, lineSources: observation.lineSources,
      monitoredInputs: [{ componentId: "line", inputKey: "electricity_use", unit: "kWh" }],
    });
    const candidates = await collectCandidateSourceDocumentsForRemoval(ctx, {
      removalId: fixture.removalId, lineages: [], entryContributions: contributions,
    });
    const evidence = await planRemovalEvidence({ orgCtx: ctx, removalId: fixture.removalId,
      ctx: { lineages: [], memberBatchClaims: [], batchesWithSamples: [],
        removalEntryContext: { contributions } } as never,
      template: { groups: [{ key: "pyrolysis", components: [{ id: "line", blueprint_key: "grid_electricity_use",
        inputs: [{ input_key: "electricity_use", type: "monitored" }] }] }] } as never,
      compiledBiocharApplicationIntents: [], supplied: { candidateSourceDocuments: candidates,
        sourceBindingCandidates: candidates.map((candidate) => ({ ...candidate, sourceId: "source-entry-file" })) },
    });
    expect(evidence.sourceBindingPlan).toMatchObject([{ documentId: document.id, nomaRole: "emission_entry",
      lineage: { entityId: entry.id }, intendedTarget: { componentId: "line", inputKey: "electricity_use" } }]);
    expect(evidence.sourceBindingPlan).toHaveLength(1);
  } finally {
    await db.delete(documents).where(and(eq(documents.organizationId, ctx.organizationId), eq(documents.id, document.id)));
  }
});

it("finds an uploaded manifest file behind more than the listing cap of pending documents", async () => {
  const entry = await value();
  const document = await insertDocument(ctx, { entityType: "emission_entry", entityId: entry.id,
    documentType: "pdf", fileName: "Manifest evidence.pdf", fileUrl: "https://example.test/evidence.pdf" });
  // The operator listing caps at 200, regardless of upload status.
  try {
    await db.insert(documents).values(Array.from({ length: NEWER_DOCUMENT_COUNT }, (_, index) => ({
      organizationId: ctx.organizationId, entityType: "emission_entry" as const, entityId: entry.id,
      documentType: "pdf" as const, fileName: "Pending.pdf", fileUrl: "", uploadStatus: "pending" as const,
      storageProvider: "local-fs", storageBucket: "test",
      storageKey: `pending/${entry.id}/${index}`, uploadStorageKey: `uploads/${entry.id}/${index}`,
      createdAt: new Date("2099-01-01"),
    })));
    expect((await listDocumentsForEntity(ctx, "emission_entry", entry.id)).some((row) => row.id === document.id)).toBe(false);
    const { entries } = await loadBatchEmissionEntryFacts(ctx, fixture.batchId, observation);
    const contributions = deriveRemovalEntryContributions({ removalId: fixture.removalId,
      memberBatchIds: [fixture.batchId], window: { start: "2026-06-01", end: "2026-06-16" },
      contenders: [{ contenderKind: "draft", removalId: fixture.removalId, createdAt: "2026-06-16",
        creditBatchIds: [fixture.batchId], window: { start: "2026-06-01", end: "2026-06-16" } }],
      entries, lineSources: observation.lineSources,
      monitoredInputs: [{ componentId: "line", inputKey: "electricity_use", unit: "kWh" }],
    });
    expect(contributions.manifest[0].entries[0].evidenceDocumentIds).toEqual([document.id]);
    expect(await collectCandidateSourceDocumentsForRemoval(ctx, {
      removalId: fixture.removalId, lineages: [], entryContributions: contributions,
    })).toMatchObject([{ documentId: document.id }]);
    expect(await listEmissionEntryDocumentsByIds({ ...ctx, organizationId: "other-organization" }, [entry.id], [document.id])).toEqual([]);
    expect(await listEmissionEntryDocumentsByIds(ctx, [crypto.randomUUID()], [document.id])).toEqual([]);
    await db.update(documents).set({ entityType: "credit_batch", entityId: fixture.batchId })
      .where(and(eq(documents.organizationId, ctx.organizationId), eq(documents.id, document.id)));
    expect(await listEmissionEntryDocumentsByIds(ctx, [fixture.batchId], [document.id])).toEqual([]);
  } finally {
    await db.delete(documents).where(and(eq(documents.organizationId, ctx.organizationId),
      or(eq(documents.id, document.id), and(eq(documents.entityType, "emission_entry"), eq(documents.entityId, entry.id)))));
  }
});

it.each(["writable", "reserved", "sent"] as const)("upload confirmation preserves the frozen evidence contract for a %s entry", async (state) => {
  const entry = await value();
  const fileBytes = Buffer.from("%PDF-1.7");
  const document = await db.transaction((tx) => requestDocumentUploadInTransaction(ctx, tx, {
    entityType: "emission_entry", entityId: entry.id, documentType: "pdf", fileName: "Evidence.pdf",
    contentType: "application/pdf", sizeBytes: fileBytes.length, storageProvider: "local-fs", storageBucket: "test",
  }));
  try {
    const before = await getEmissionEntry(ctx, entry.id);
    expect(before.contentRevision).toBe(entry.contentRevision);
    expect((await loadBatchEmissionEntryFacts(ctx, fixture.batchId, observation)).entries[0].evidenceDocumentIds).toEqual([]);
    if (state !== "writable") {
      const attempt = await draft([{ entryId: entry.id, contentRevision: before.contentRevision }]);
      await reserve(attempt);
      if (state === "sent") await markSubmissionSubmitted(ctx, attempt.id, { externalId: "upload-confirm-fixture", expectedLockedAt: attempt.lockedAt!,
        productionEmissionsClaim: { removalId: fixture.removalId, creditBatchIds: [fixture.batchId] } });
    }
    // Simulate the inspected storage boundary; this test exercises the locked DB transition.
    const facts = { ...uploadFactsFor(document), finalKey: `objects/${document.id}/confirmed.pdf`,
      inspectedSizeBytes: fileBytes.length, inspectedSha256: "fixture-checksum", inspectedContentType: "application/pdf" };
    const result = await db.transaction((tx) => confirmDocumentUploadInTransaction(ctx, tx, facts));
    const after = await getEmissionEntry(ctx, entry.id);
    const evidence = (await loadBatchEmissionEntryFacts(ctx, fixture.batchId, observation)).entries[0].evidenceDocumentIds;
    if (state === "writable") {
      expect(result).toMatchObject({ kind: "uploaded", transitioned: true });
      expect(after.contentRevision).toBe(before.contentRevision + 1);
      expect(evidence).toEqual([document.id]);
      expect(await db.transaction((tx) => confirmDocumentUploadInTransaction(ctx, tx, facts))).toMatchObject({ kind: "uploaded", transitioned: false });
      expect((await getEmissionEntry(ctx, entry.id)).contentRevision).toBe(after.contentRevision);
    } else {
      expect(result).toMatchObject({ kind: "refused", reason: "certification_locked", document: { uploadStatus: "failed" } });
      expect(after.contentRevision).toBe(before.contentRevision);
      expect(evidence).toEqual([]);
    }
  } finally {
    await cleanupDocumentUploads(ctx, [document.id]);
  }
});

async function sentCorrectionEntry(withZero = false) {
  const entry = await value();
  const zeroIds = withZero ? (await recordEmissionZeros(ctx, { removalId: fixture.removalId, creditBatchId: fixture.batchId, componentIds: ["zero"] })).entryIds : [];
  const zeros = zeroIds.length ? await db.select().from(emissionEntries).where(inArray(emissionEntries.id, zeroIds)) : [];
  const original = await draft([entry, ...zeros].map((row) => ({ entryId: row.id, contentRevision: row.contentRevision })));
  await reserve(original);
  await markSubmissionSubmitted(ctx, original.id, { externalId: "correction-original", expectedLockedAt: original.lockedAt!,
    productionEmissionsClaim: { removalId: fixture.removalId, creditBatchIds: [fixture.batchId] } });
  const [statement] = await db.insert(certifierGhgStatements).values({ organizationId: ctx.organizationId,
    facilityId: fixture.facilityId, reportingPeriodEndOn: "2026-06-30" }).returning();
  fixture.ghgStatementId = statement.id;
  await db.update(certifierRemovals).set({ ghgStatementId: statement.id }).where(eq(certifierRemovals.id, fixture.removalId));
  await db.insert(certificationSubmissions).values({ organizationId: ctx.organizationId, provider: "isometric",
    submissionType: "ghg_statement", localEntityType: "ghgStatement", localEntityId: statement.id,
    externalId: "correction-statement", version: 1, status: "submitted", submittedAt: new Date(),
    metadata: { remoteStatus: "DRAFT", removalIds: ["correction-original"] } });
  return { entry: await getEmissionEntry(ctx, entry.id), original, statement, zeroIds };
}

it("refuses a sent entry before the return and edits it after a fresh FAILED_VERIFICATION read", async () => {
  const { entry } = await sentCorrectionEntry();
  const input = { id: entry.id, expectedVersion: entry.version, occurredOn: "2026-06-11" };
  await expect(updateEmissionEntry(ctx, input)).rejects.toThrow("reserved or sent");
  correctionRemote.status = "FAILED_VERIFICATION";
  expect((await updateEmissionEntry(ctx, input)).occurredOn).toBe("2026-06-11");
});

it("assigns a new eligible entry to the returned Removal ahead of a draft", async () => {
  await sentCorrectionEntry();
  correctionRemote.status = "FAILED_VERIFICATION";
  second = await createLineageFixture("none");
  await db.update(creditBatchApplications).set({ creditBatchId: fixture.batchId }).where(eq(creditBatchApplications.removalId, second.removalId));
  const entry = await value();
  const { entries } = await loadBatchEmissionEntryFacts(ctx, fixture.batchId, observation);
  const contenders = await listEmissionEntryDraftContenders(ctx, [fixture.batchId]);
  expect(contenders.find((row) => row.removalId === fixture.removalId)?.contenderKind).toBe("correction");
  expect(removalEntryOwner(entries.find((row) => row.id === entry.id)!, contenders)).toBe(fixture.removalId);
});

it("supersedes the old attempt and stamps the current set without releasing tombstoned claims", async () => {
  const { entry, original } = await sentCorrectionEntry();
  correctionRemote.status = "FAILED_VERIFICATION";
  await deleteEmissionEntry(ctx, entry.id, entry.version);
  const added = await value();
  const next = await draft([{ entryId: added.id, contentRevision: added.contentRevision }], fixture.removalId, 2);
  await reserve(next);
  await markSubmissionSubmitted(ctx, next.id, { externalId: "correction-next", supersedePreviousId: original.id,
    expectedLockedAt: next.lockedAt!, productionEmissionsClaim: { removalId: fixture.removalId, creditBatchIds: [fixture.batchId] } });
  const rows = await db.select().from(emissionEntries).where(eq(emissionEntries.creditBatchId, fixture.batchId));
  expect(rows.every((row) => row.sentByRemovalId === fixture.removalId && !row.sendReservedBySubmissionId)).toBe(true);
  expect(rows.find((row) => row.id === entry.id)?.deletedAt).not.toBeNull();
  const [prior] = await db.select().from(certificationSubmissions).where(eq(certificationSubmissions.id, original.id));
  expect(prior.status).toBe("superseded");
});

it("rejects a member entry whose writer commits while the reservation waits for the batch lock", async () => {
  const reviewed = await value();
  const frozenEntrySet = [{ entryId: reviewed.id, contentRevision: reviewed.contentRevision }];
  const row = await draft(frozenEntrySet);
  let release!: () => void;
  let acquired!: () => void;
  const ready = new Promise<void>((resolve) => { acquired = resolve; });
  const hold = new Promise<void>((resolve) => { release = resolve; });
  const writer = db.transaction(async (tx) => {
    await createEmissionEntryInTransaction(ctx, tx, { creditBatchId: fixture.batchId, componentId: "line", occurredOn: "2026-06-10",
      values: [{ inputKey: "electricity_use", quantityKind: "energy", magnitude: "2", unit: "kWh" }] });
    acquired();
    await hold;
  });
  await ready;
  let reservationPid: number | undefined;
  const reservationAcquired = (client: PoolClient) => { reservationPid = (client as PoolClient & { processID: number }).processID; };
  db.$client.once("acquire", reservationAcquired);
  const reservation = reserve(row, true, [observedEntry(reviewed)]);
  const refused = expect(reservation).rejects.toMatchObject({ code: "conflict", message: EMISSION_ENTRIES_CHANGED, retryable: true });
  try {
    await vi.waitFor(async () => {
      expect(reservationPid).toBeDefined();
      const [activity] = await db.select().from(correctionActivity).where(eq(correctionActivity.pid, reservationPid!));
      expect(activity?.waitEventType).toBe("Lock");
    }, { timeout: CORRECTION_LOCK_WAIT_MS });
  } finally {
    db.$client.off("acquire", reservationAcquired);
    release();
    await writer;
    await refused;
  }
  expect(await db.select().from(emissionEntries).where(eq(emissionEntries.sendReservedBySubmissionId, row.id))).toEqual([]);
});

it("serializes a sent-entry write behind statement submission's lineage lock", async () => {
  const { entry, statement } = await sentCorrectionEntry();
  correctionRemote.status = "FAILED_VERIFICATION";
  let release!: () => void;
  let acquired!: () => void;
  const ready = new Promise<void>((resolve) => { acquired = resolve; });
  const hold = new Promise<void>((resolve) => { release = resolve; });
  const submission = withGhgVerifierSubmissionLock(ctx, statement.id, async () => {
    acquired();
    await hold;
    correctionRemote.status = "AWAITING_VERIFICATION";
  });
  await ready;
  let writerPid: number | undefined;
  const writerAcquired = (client: PoolClient) => { writerPid = (client as PoolClient & { processID: number }).processID; };
  db.$client.once("acquire", writerAcquired);
  const edit = updateEmissionEntry(ctx, { id: entry.id, expectedVersion: entry.version, occurredOn: "2026-06-11" });
  const refused = expect(edit).rejects.toThrow("reserved or sent");
  try {
    await vi.waitFor(async () => {
      expect(writerPid).toBeDefined();
      const [activity] = await db.select().from(correctionActivity).where(eq(correctionActivity.pid, writerPid!));
      expect(activity?.waitEventType).toBe("Lock");
    }, { timeout: CORRECTION_LOCK_WAIT_MS });
  } finally {
    db.$client.off("acquire", writerAcquired);
    release();
    await submission;
    await refused;
  }
});

it("finalizes a ledger-less Removal with registered and unregistered member batches", async () => {
  second = await createLineageFixture("none");
  await db.update(creditBatchApplications).set({ removalId: fixture.removalId }).where(eq(creditBatchApplications.removalId, second.removalId));
  await db.insert(certifierProductionBatches).values({ organizationId: ctx.organizationId, creditBatchId: fixture.batchId,
    externalProductionBatchId: "registered-deletion", supplierReference: buildProductionBatchReference({ creditBatchId: fixture.batchId }),
    massKg: 1, startedOn: "2026-06-01", endedOn: "2026-06-30", payloadHash: "registered-deletion" });
  const claim = await claimRemovalDeletion(ctx, fixture.facilityId, fixture.removalId);
  expect(claim.submissionIds).toEqual([]);
  await finalizeRemovalDeletion(ctx, claim, { deletedGhgEntryIds: [], deletedBiocharApplicationIds: [], absentGhgEntryIds: [], absentBiocharApplicationIds: [], unresolvedBiocharApplicationReferences: [],
    productionBatches: (claim.productionBatches ?? []).map((batch) => ({ creditBatchId: batch.creditBatchId, externalId: batch.externalProductionBatchId, outcome: "absent" as const })) });
  expect(await db.select().from(creditBatchApplications).where(eq(creditBatchApplications.removalId, fixture.removalId))).toEqual([]);
});

async function claimFixtureRemoval({ allowEvidenceRefresh = false, payloadHash = "corrected" } = {}) {
  const projectId = `correction-project-${fixture.facilityId}`;
  await db.insert(certifierProjects).values({ organizationId: ctx.organizationId, provider: "isometric", facilityId: fixture.facilityId,
    externalProjectId: projectId, externalFacilityId: `facility-${fixture.facilityId}` }).onConflictDoNothing();
  return claimSubmissionDraft(ctx, {
    key: { provider: "isometric", localEntityType: "removal", submissionType: "removal", localEntityId: fixture.removalId },
    guard: { facilityId: fixture.facilityId, provider: "isometric", expectedExternalProjectId: projectId },
    policy: { onSubmittedHashChanged: "supersede", allowEvidenceRefresh }, tentativeInputs: payloadHash, hashOf: (input) => input,
    buildSnapshot: ({ supersedePreviousId }) => ({ payloadSnapshot: { frozenEntrySet: [], templateObservationId: observation.id }, metadata: { supersedePreviousId } }),
  });
}

it("gates createDraft on the real correction window before claiming a new version", async () => {
  await sentCorrectionEntry();
  await expect(claimFixtureRemoval()).rejects.toThrow("This Removal is sent");
  correctionRemote.status = "FAILED_VERIFICATION";
  expect(await claimFixtureRemoval()).toMatchObject({ kind: "claimed", resumed: false, row: { version: 2 } });
});

it("rechecks the window for a mutation-free resume and excludes only the resumed attempt", async () => {
  await sentCorrectionEntry();
  correctionRemote.status = "FAILED_VERIFICATION";
  const claimed = await claimFixtureRemoval();
  expect(claimed.kind).toBe("claimed");
  if (claimed.kind !== "claimed") throw new Error("Expected a correction draft");
  await db.update(certificationSubmissions).set({ lockedAt: new Date(0) }).where(eq(certificationSubmissions.id, claimed.row.id));
  correctionRemote.status = "AWAITING_VERIFICATION";
  await expect(claimFixtureRemoval()).rejects.toThrow("This Removal is sent");
  correctionRemote.status = "FAILED_VERIFICATION";
  expect(await claimFixtureRemoval()).toMatchObject({ kind: "claimed", resumed: true, row: { id: claimed.row.id } });
});

it("refuses a corrected entry date outside its owner's window without changing it", async () => {
  const { entry } = await sentCorrectionEntry();
  correctionRemote.status = "FAILED_VERIFICATION";
  await expect(updateEmissionEntry(ctx, { id: entry.id, expectedVersion: entry.version, occurredOn: "2026-06-20" }))
    .rejects.toThrow("Keep the entry date within this Removal's period.");
  expect(await getEmissionEntry(ctx, entry.id)).toMatchObject({ occurredOn: entry.occurredOn, version: entry.version });
});

async function replaceSentEntry(entry: Awaited<ReturnType<typeof getEmissionEntry>>) {
  correctionRemote.status = "FAILED_VERIFICATION";
  const [current] = await db.insert(removalTemplateObservations).values({ ...observation, id: undefined,
    semanticFingerprint: "replacement", fullFingerprint: "replacement", lastObservedAt: new Date("2099-01-01"),
    enrichment: { ...observation.enrichment, line: { electricity_use: { unit: "Wh" } } },
  }).returning();
  const replacement = await replaceEmissionEntry(ctx, { id: entry.id, expectedVersion: entry.version,
    occurredOn: entry.occurredOn, values: [{ inputKey: "electricity_use", quantityKind: "energy", magnitude: "2000", unit: "Wh" }] });
  return { current, replacement };
}

it("keeps a replaced sent entry claimed by its original Removal even after the window closes", async () => {
  const { entry } = await sentCorrectionEntry();
  const { replacement } = await replaceSentEntry(entry);
  expect(replacement).toMatchObject({ sentByRemovalId: null, replacesEntryId: entry.id, heldForRemovalId: fixture.removalId });
  expect(replacement.version).toBe(1);
  const activity = await db.select().from(activityEvents).where(and(eq(activityEvents.organizationId, ctx.organizationId),
    eq(activityEvents.entityId, replacement.id), eq(activityEvents.action, "updated")));
  expect(activity).toHaveLength(0);
  const [original] = await db.select().from(emissionEntries).where(eq(emissionEntries.id, entry.id));
  expect(original.deletedAt).not.toBeNull();
  expect(original.sentByRemovalId).toBe(fixture.removalId);
  correctionRemote.status = "AWAITING_VERIFICATION";
  expect(removalEntryOwner({ ...await getEmissionEntry(ctx, replacement.id), counts: true, evidenceDocumentIds: [] }, [])).toBe(fixture.removalId);
  await expect(updateEmissionEntry(ctx, { id: replacement.id, expectedVersion: replacement.version, note: "closed" })).rejects.toThrow("reserved or sent");
  await expect(deleteEmissionEntry(ctx, replacement.id, replacement.version)).rejects.toThrow("reserved or sent");
  await expect(assertEmissionEntryDocumentWritable(ctx, replacement.id)).rejects.toThrow("reserved or sent");
});

it("reserves and stamps a held replacement only when its corrected Removal is submitted", async () => {
  const { entry, original } = await sentCorrectionEntry();
  const { current, replacement } = await replaceSentEntry(entry);
  const { entries } = await loadBatchEmissionEntryFacts(ctx, fixture.batchId, current);
  const contributions = deriveRemovalEntryContributions({ removalId: fixture.removalId,
    memberBatchIds: [fixture.batchId], window: { start: "2026-06-01", end: "2026-06-16" },
    contenders: [], entries, lineSources: current.lineSources,
    monitoredInputs: [{ componentId: "line", inputKey: "electricity_use", unit: "Wh" }],
  });
  expect(contributions.entrySet).toEqual([{ entryId: replacement.id, contentRevision: replacement.contentRevision }]);
  const next = await draft(contributions.entrySet, fixture.removalId, 2);
  await reserve(next);
  expect(await getEmissionEntry(ctx, replacement.id)).toMatchObject({ sentByRemovalId: null,
    replacesEntryId: entry.id, heldForRemovalId: fixture.removalId, sendReservedBySubmissionId: next.id });
  await markSubmissionSubmitted(ctx, next.id, { externalId: "held-correction-next", supersedePreviousId: original.id,
    expectedLockedAt: next.lockedAt!, productionEmissionsClaim: { removalId: fixture.removalId, creditBatchIds: [fixture.batchId] } });
  expect(await getEmissionEntry(ctx, replacement.id)).toMatchObject({ sentByRemovalId: fixture.removalId,
    replacesEntryId: entry.id, heldForRemovalId: null, sendReservedBySubmissionId: null });
  const [prior] = await db.select().from(certificationSubmissions).where(and(
    eq(certificationSubmissions.organizationId, ctx.organizationId), eq(certificationSubmissions.id, original.id)));
  expect(prior.status).toBe("superseded");
});

it("rejects when deleting another Removal releases a hold through a tombstoned original", async () => {
  const { entry, original } = await sentCorrectionEntry();
  const { current, replacement } = await replaceSentEntry(entry);
  // Put the holding Removal in a deletable state while keeping its entry ownership.
  await db.update(certificationSubmissions).set({ status: "rejected", lockedAt: null }).where(and(
    eq(certificationSubmissions.organizationId, ctx.organizationId), eq(certificationSubmissions.id, original.id),
  ));
  await db.update(certifierRemovals).set({ ghgStatementId: null }).where(and(
    eq(certifierRemovals.organizationId, ctx.organizationId), eq(certifierRemovals.id, fixture.removalId),
  ));
  second = await createLineageFixture("none");
  await db.update(creditBatchApplications).set({ creditBatchId: fixture.batchId }).where(and(
    eq(creditBatchApplications.organizationId, ctx.organizationId), eq(creditBatchApplications.removalId, second.removalId),
  ));
  const row = await draft([], second.removalId);
  const { entries } = await loadBatchEmissionEntryFacts(ctx, fixture.batchId, current);
  const observedMemberEntries = entries.map(entry => observedEntry(entry));
  expect(observedMemberEntries).toEqual([observedEntry(replacement)]);
  expect(observedMemberEntries[0].heldForRemovalId).toBe(fixture.removalId);

  const claim = await claimRemovalDeletion(ctx, fixture.facilityId, fixture.removalId);
  await finalizeRemovalDeletion(ctx, claim, { deletedGhgEntryIds: claim.externalRemovalIds, deletedBiocharApplicationIds: [],
    absentGhgEntryIds: [], absentBiocharApplicationIds: [], unresolvedBiocharApplicationReferences: [],
    productionBatches: (claim.productionBatches ?? []).map(batch => ({
      creditBatchId: batch.creditBatchId, externalId: batch.externalProductionBatchId, outcome: "retained",
    })),
  });

  await expectChangedBeforeReserving(row, observedMemberEntries);
  expect(await getEmissionEntry(ctx, replacement.id)).toEqual({ ...replacement, heldForRemovalId: null });
});

it("carries a second replacement's hold to the same sent original and refuses another draft's claim", async () => {
  const { entry } = await sentCorrectionEntry();
  correctionRemote.status = "FAILED_VERIFICATION";
  let replacement = entry;
  for (const [unit, observedAt] of [["Wh", "2099-01-01"], ["MJ", "2099-01-02"]]) {
    await db.insert(removalTemplateObservations).values({ ...observation, id: undefined,
      semanticFingerprint: unit, fullFingerprint: unit, lastObservedAt: new Date(observedAt),
      enrichment: { ...observation.enrichment, line: { electricity_use: { unit } } },
    });
    replacement = await replaceEmissionEntry(ctx, { id: replacement.id, expectedVersion: replacement.version,
      occurredOn: replacement.occurredOn, values: [{ inputKey: "electricity_use", quantityKind: "energy", magnitude: "2", unit }] });
    expect(replacement).toMatchObject({ sentByRemovalId: null, replacesEntryId: entry.id, heldForRemovalId: fixture.removalId });
  }
  await expect(updateEmissionEntry(ctx, { id: replacement.id, expectedVersion: replacement.version, occurredOn: "2026-06-20" }))
    .rejects.toThrow("Keep the entry date within this Removal's period.");
  second = await createLineageFixture("none");
  await db.update(creditBatchApplications).set({ creditBatchId: fixture.batchId }).where(and(
    eq(creditBatchApplications.organizationId, ctx.organizationId), eq(creditBatchApplications.removalId, second.removalId)));
  const other = await draft([{ entryId: replacement.id, contentRevision: replacement.contentRevision }], second.removalId);
  await expect(reserve(other, false)).rejects.toThrow("Emissions entries changed");
});

it.each([false, true])("records and undoes zeros inside an open window, already sent=%s", async (sent) => {
  const { zeroIds } = await sentCorrectionEntry(sent);
  // The empty-lines read applies the writer's correction window.
  expect(await isRemovalZeroEditable(ctx, fixture.removalId)).toBe(false);
  correctionRemote.status = "FAILED_VERIFICATION";
  expect(await isRemovalZeroEditable(ctx, fixture.removalId)).toBe(true);
  const ids = sent ? zeroIds : (await recordEmissionZeros(ctx, { removalId: fixture.removalId, creditBatchId: fixture.batchId, componentIds: ["zero"] })).entryIds;
  await undoEmissionZeros(ctx, { removalId: fixture.removalId, creditBatchId: fixture.batchId });
  const [zero] = await db.select().from(emissionEntries).where(eq(emissionEntries.id, ids[0]));
  expect(zero.deletedAt).not.toBeNull();
  expect(zero.sentByRemovalId).toBe(sent ? fixture.removalId : null);
});

it.each([false, true])("tombstones a correction zero when an in-window value replaces it, sent=%s", async (sent) => {
  const { zeroIds: sentZeroIds } = await sentCorrectionEntry(sent);
  correctionRemote.status = "FAILED_VERIFICATION";
  const zeroIds = sent ? sentZeroIds : (await recordEmissionZeros(ctx, { removalId: fixture.removalId, creditBatchId: fixture.batchId, componentIds: ["zero"] })).entryIds;
  await createEmissionEntry(ctx, { creditBatchId: fixture.batchId, componentId: "zero", occurredOn: "2026-06-10",
    values: [{ inputKey: "electricity_use", quantityKind: "energy", magnitude: "1", unit: "kWh" }] });
  const [after] = await db.select().from(emissionEntries).where(eq(emissionEntries.id, zeroIds[0]));
  expect(after.deletedAt).not.toBeNull();
  expect(after.sentByRemovalId).toBe(sent ? fixture.removalId : null);
});

it("redate under a held correction scope keeps another Removal's correctable zero", async () => {
  const { zeroIds, statement } = await sentCorrectionEntry(true);
  second = await createLineageFixture("none");
  const holdingRemovalId = second.removalId;
  // A now owns the companion batch; its zero on this batch is carried.
  // B owns this batch, whose initial start precedes A's correction window.
  await db.update(creditBatches).set({ startDate: "2026-06-02" }).where(and(
    eq(creditBatches.organizationId, ctx.organizationId), eq(creditBatches.id, second.batchId)));
  await db.update(creditBatchApplications).set({ creditBatchId: second.batchId }).where(and(
    eq(creditBatchApplications.organizationId, ctx.organizationId), eq(creditBatchApplications.removalId, fixture.removalId)));
  await db.update(creditBatchApplications).set({ creditBatchId: fixture.batchId }).where(and(
    eq(creditBatchApplications.organizationId, ctx.organizationId), eq(creditBatchApplications.removalId, holdingRemovalId)));
  await db.update(emissionEntries).set({ occurredOn: "2026-06-02" }).where(and(
    eq(emissionEntries.organizationId, ctx.organizationId), eq(emissionEntries.id, zeroIds[0])));
  await db.update(certifierRemovals).set({ ghgStatementId: statement.id }).where(and(
    eq(certifierRemovals.organizationId, ctx.organizationId), eq(certifierRemovals.id, holdingRemovalId)));
  const attempt = await draft([], holdingRemovalId);
  await db.update(certificationSubmissions).set({ status: "submitted", submittedAt: new Date(), externalId: "correction-holder" }).where(and(
    eq(certificationSubmissions.organizationId, ctx.organizationId), eq(certificationSubmissions.id, attempt.id)));
  correctionRemote.ghg_entry_ids.push("correction-holder");
  correctionRemote.status = "FAILED_VERIFICATION";

  // A sent an additive zero under the old observation. B's current component
  // uses a meter pair, so its replacement follows the batch start date.
  const meterShape = ["initial_readout", "final_readout"].map(key => ({
    key, type: "monitored" as const, quantityKind: "energy" as const,
  }));
  const [current] = await db.insert(removalTemplateObservations).values({ ...observation, id: undefined,
    semanticFingerprint: "redate-meter", fullFingerprint: "redate-meter", lastObservedAt: new Date("2099-01-01"),
    definition: { groups: observation.definition.groups.map(group => ({ ...group,
      components: group.components.map(component => component.id === "zero" ? { ...component, inputs: meterShape } : component),
    })) },
    enrichment: { ...observation.enrichment, zero: { initial_readout: { unit: "kWh" }, final_readout: { unit: "kWh" } } },
    lineSources: { ...observation.lineSources, zero: { scope: "operating", entryPolicy: "single", origin: "reviewed" } },
  }).returning();
  // Seed B's stopped sent original and its unsent single-value replacement.
  // The real hold loader must follow replacesEntryId to B, including the tombstone.
  const entryFields = { organizationId: ctx.organizationId, creditBatchId: fixture.batchId,
    removalTemplateId: observation.externalTemplateId, observationId: current.id,
    componentId: "zero", inputShape: meterShape, lineRule: "single" as const, kind: "value" as const,
    occurredOn: "2026-06-01", createdBy: ctx.userId };
  const [original] = await db.insert(emissionEntries).values({ ...entryFields,
    sentByRemovalId: holdingRemovalId, deletedAt: new Date() }).returning();
  const [replacement] = await db.insert(emissionEntries).values({ ...entryFields, replacesEntryId: original.id }).returning();
  await db.insert(emissionEntryValues).values([original, replacement].flatMap(entry => meterShape.map(input => ({
    organizationId: ctx.organizationId, entryId: entry.id, inputKey: input.key, magnitude: "1", unit: "kWh",
  }))));
  expect(await getEmissionEntry(ctx, replacement.id)).toMatchObject({ heldForRemovalId: holdingRemovalId, deletedAt: null });

  // Contract test for syncCreditBatchEntryDates: updateCreditBatch takes no
  // correction scope today, so there no sent zero is correctable at all.
  await db.transaction(async (tx) => {
    const { batch } = await lockEmissionEntryBatch(ctx, tx, fixture.batchId);
    const window = emissionCorrectionWindow(ctx, tx, fixture.batchId, fixture.removalId);
    expect(window).toEqual({ start: "2026-06-02", end: "2026-06-16" });
    expect(replacement.occurredOn < window!.start).toBe(true);
    const startDate = "2026-06-03";
    expect(startDate >= window!.start && startDate <= window!.end).toBe(true);
    await syncCreditBatchEntryDates(ctx, tx, batch, startDate, batch.endDate);
    await tx.update(creditBatches).set({ startDate }).where(and(
      eq(creditBatches.organizationId, ctx.organizationId), eq(creditBatches.id, batch.id)));
  });

  expect(await getEmissionEntry(ctx, replacement.id)).toMatchObject({
    occurredOn: "2026-06-03", heldForRemovalId: holdingRemovalId,
    version: replacement.version + 1, contentRevision: replacement.contentRevision + 1,
  });
  const [zero] = await db.select().from(emissionEntries).where(and(
    eq(emissionEntries.organizationId, ctx.organizationId), eq(emissionEntries.id, zeroIds[0])));
  expect(zero.sentByRemovalId).toBe(fixture.removalId);
  expect(zero.occurredOn).toBe("2026-06-02");
  expect(zero.deletedAt).toBeNull();
});

it("reports contention, not a missing Removal, when the zero writer skips its row lock", async () => {
  let acquired!: () => void;
  let release!: () => void;
  const ready = new Promise<void>((resolve) => { acquired = resolve; });
  const hold = new Promise<void>((resolve) => { release = resolve; });
  const blocker = db.transaction(async (tx) => {
    await tx.select().from(certifierRemovals).where(eq(certifierRemovals.id, fixture.removalId)).for("no key update");
    acquired();
    await hold;
  });
  await ready;
  try {
    await expect(recordEmissionZeros(ctx, { removalId: fixture.removalId, creditBatchId: fixture.batchId, componentIds: ["zero"] }))
      .rejects.toMatchObject({ code: "conflict", retryable: true, message: "This Removal is being updated. Refresh and retry." });
  } finally { release(); await blocker; }
});

it.each([false, true])("deletes a batch with never-sent zeros, undone=%s, preserving one tombstone", async (undone) => {
  const zeros = await recordEmissionZeros(ctx, { removalId: fixture.removalId, creditBatchId: fixture.batchId, componentIds: ["zero"] });
  if (undone) await undoEmissionZeros(ctx, { removalId: fixture.removalId, creditBatchId: fixture.batchId });
  await db.delete(samples).where(eq(samples.id, fixture.sampleId));
  const [batch] = await db.select().from(creditBatches).where(eq(creditBatches.id, fixture.batchId));
  await deleteCreditBatch(ctx, batch.id, batch.version);
  expect(await db.select().from(emissionEntries).where(eq(emissionEntries.id, zeros.entryIds[0]))).toEqual([]);
  expect(await db.select().from(activityEvents).where(and(eq(activityEvents.entityId, zeros.entryIds[0]), eq(activityEvents.action, "deleted")))).toHaveLength(1);
});


it("allows validated evidence-refresh recovery after a returned submission and interrupted correction", async () => {
  await sentCorrectionEntry();
  correctionRemote.status = "FAILED_VERIFICATION";
  const claimed = await claimFixtureRemoval();
  if (claimed.kind !== "claimed") throw new Error("Expected a correction draft");
  await db.update(certificationSubmissions).set({ lockedAt: new Date(0),
    metadata: { lastAttemptOutcome: "interrupted", externalMutation: "none" } })
    .where(and(eq(certificationSubmissions.organizationId, ctx.organizationId), eq(certificationSubmissions.id, claimed.row.id)));
  const { requestRemovalEvidenceRefresh } = await import("@/data-access/removal-evidence-refresh");
  await requestRemovalEvidenceRefresh(ctx, { removalId: fixture.removalId, submissionId: claimed.row.id }, async () => []);
  const refreshed = await claimFixtureRemoval({ allowEvidenceRefresh: true });
  expect(refreshed).toMatchObject({ kind: "claimed", reason: "evidence-refresh", row: { version: 3 }, supersedePreviousId: claimed.row.id });
  if (refreshed.kind !== "claimed") throw new Error("Expected an evidence-refresh draft");
  expect(await listEmissionEntryDraftContenders(ctx, [fixture.batchId], db,
    { removalId: fixture.removalId, submissionId: refreshed.row.id })).toContainEqual(expect.objectContaining({ removalId: fixture.removalId, contenderKind: "correction" }));
  expect(await listEmissionEntryDraftContenders(ctx, [fixture.batchId])).toEqual([]);
});


it.each(["possible", "confirmed", "externalId"] as const)("reconciles a correction with %s remote effects after the window closes", async (effect) => {
  await sentCorrectionEntry();
  correctionRemote.status = "FAILED_VERIFICATION";
  const claimed = await claimFixtureRemoval();
  if (claimed.kind !== "claimed") throw new Error("Expected a correction draft");
  await db.update(certificationSubmissions).set({ lockedAt: new Date(0),
    ...(effect === "externalId" ? { externalId: "remote-correction" } : { metadata: { externalMutation: effect } }),
  }).where(and(eq(certificationSubmissions.organizationId, ctx.organizationId), eq(certificationSubmissions.id, claimed.row.id)));
  correctionRemote.status = "AWAITING_VERIFICATION";
  expect(await claimFixtureRemoval()).toMatchObject({ kind: "claimed", resumed: true, row: { id: claimed.row.id, version: 2 } });
});
