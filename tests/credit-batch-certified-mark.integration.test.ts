import { afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { activityEvents, certificationSubmissions, certifierRemovals, creditBatchApplications, creditBatchProductionRuns, creditBatches } from "@/db/schema";
import { createCreditBatch, deleteCreditBatch, updateCreditBatch } from "@/data-access/credit-batches";
import { createRemovalWithCreditBatches, listUngroupedCreditBatches } from "@/data-access/certifier-removals";
import { attachProductionRunToMatchingCreditBatch } from "@/data-access/credit-batch-membership";
import { updateSample } from "@/data-access/samples";
import { getRecordLocksForTargets } from "@/data-access/record-certification-lock";
import { cleanupLineageFixture, createLineageFixture, type LineageFixture } from "./helpers/certification-lineage-fixture";
import { ensureTestOrg, makeTestOrgContext } from "./helpers/test-org";

const ctx = makeTestOrgContext();
let fixture: LineageFixture;
beforeAll(async () => { await ensureTestOrg(); });
beforeEach(async () => {
  fixture = await createLineageFixture("removal");
  // Keep the completed production run and leave the local Removal in draft.
  await db.delete(certificationSubmissions).where(and(eq(certificationSubmissions.organizationId, ctx.organizationId),
    eq(certificationSubmissions.localEntityId, fixture.removalId)));
});
afterEach(async () => {
  await db.delete(activityEvents).where(and(eq(activityEvents.organizationId, ctx.organizationId), eq(activityEvents.creditBatchId, fixture.batchId)));
  await cleanupLineageFixture(fixture);
});

it("names the draft Removal that already holds a slice", async () => {
  const [removal] = await db.select().from(certifierRemovals).where(eq(certifierRemovals.id, fixture.removalId));
  const [batch] = await db.select().from(creditBatches).where(eq(creditBatches.id, fixture.batchId));
  await expect(updateCreditBatch(ctx, batch.id, { expectedVersion: batch.version, certified: true }))
    .rejects.toMatchObject({ code: "certification_locked", message: expect.stringContaining(removal.code) });
});

it("holds the batch outside every Removal until the operator removes the mark", async () => {
  const { batchId, facilityId, sampleId } = fixture;
  await db.update(creditBatchApplications).set({ removalId: null }).where(eq(creditBatchApplications.creditBatchId, batchId));
  const [batch] = await db.select().from(creditBatches).where(eq(creditBatches.id, batchId));
  const pickerIds = async () => (await listUngroupedCreditBatches(ctx, facilityId)).map(row => row.id);
  expect(await pickerIds()).toContain(batchId);
  const marked = await updateCreditBatch(ctx, batchId, { expectedVersion: batch.version, certified: true });
  expect(marked.certifiedAt).toBeInstanceOf(Date);
  expect(await pickerIds()).not.toContain(batchId);
  await expect(createRemovalWithCreditBatches(ctx, facilityId, [batchId])).rejects.toThrow(`${batch.code} is marked as already certified`);
  const locks = await getRecordLocksForTargets(ctx, [{ entityType: "creditBatch", entityId: batchId }, { entityType: "sample", entityId: sampleId }]);
  expect(locks.map(lock => lock.level)).toEqual(["sent", "sent"]);
  const refusal = { code: "certification_locked", message: expect.stringContaining("Remove the Already certified mark") };
  await expect(updateSample(ctx, sampleId, { expectedVersion: 1, labName: "Lab" })).rejects.toMatchObject(refusal);
  await expect(deleteCreditBatch(ctx, batchId, marked.version)).rejects.toMatchObject(refusal);
  const endDate = new Date("2026-06-29");
  await expect(updateCreditBatch(ctx, batchId, { expectedVersion: marked.version, endDate })).rejects.toMatchObject(refusal);
  const renamed = await updateCreditBatch(ctx, batchId, { expectedVersion: marked.version, name: "Recorded batch", certified: true });
  expect(renamed.certifiedAt).toEqual(marked.certifiedAt);
  const reopened = await updateCreditBatch(ctx, batchId, { expectedVersion: renamed.version, certified: false, endDate });
  expect(reopened).toMatchObject({ endDate: "2026-06-29", certifiedAt: null });
  expect(await pickerIds()).toContain(batchId);
  const events = await db.select().from(activityEvents).where(and(eq(activityEvents.organizationId, ctx.organizationId),
    eq(activityEvents.entityId, batchId))).orderBy(activityEvents.sequence);
  expect(events.flatMap(event => event.changes.certifiedAt ? [event.changes.certifiedAt] : [])).toEqual([
    { from: null, to: marked.certifiedAt!.toISOString() }, { from: marked.certifiedAt!.toISOString(), to: null },
  ]);
});

it("creates an already certified batch and refuses moving a sample onto it", async () => {
  const marked = await createCreditBatch(ctx, {
    facilityId: fixture.facilityId, feedstockTypeId: fixture.feedstockTypeId,
    code: `CB-CERT-${fixture.batchId}`, certified: true, productionRunIds: [],
    startDate: new Date("2026-07-01"), endDate: new Date("2026-07-31"),
  });
  try {
    expect(marked.certifiedAt).toBeInstanceOf(Date);
    await expect(updateSample(ctx, fixture.sampleId, { expectedVersion: 1, creditBatchId: marked.id }))
      .rejects.toMatchObject({ code: "certification_locked", message: expect.stringContaining(marked.code) });
    const [created] = await db.select().from(activityEvents).where(and(eq(activityEvents.entityId, marked.id), eq(activityEvents.action, "created")));
    expect(created.changes.certifiedAt).toEqual({ from: null, to: marked.certifiedAt!.toISOString() });
  } finally {
    await db.delete(activityEvents).where(eq(activityEvents.creditBatchId, marked.id));
    await db.delete(creditBatches).where(eq(creditBatches.id, marked.id));
  }
});

it("leaves a matching completed run unassigned while the batch is marked", async () => {
  const { batchId, productionRunId } = fixture;
  await db.delete(creditBatchProductionRuns).where(eq(creditBatchProductionRuns.creditBatchId, batchId));
  await db.delete(creditBatchApplications).where(eq(creditBatchApplications.creditBatchId, batchId));
  const [batch] = await db.select().from(creditBatches).where(eq(creditBatches.id, batchId));
  const marked = await updateCreditBatch(ctx, batchId, { expectedVersion: batch.version, certified: true });
  const attach = () => db.transaction(tx => attachProductionRunToMatchingCreditBatch(ctx, tx, productionRunId));
  expect(await attach()).toBeNull();
  await updateCreditBatch(ctx, batchId, { expectedVersion: marked.version, certified: false });
  expect(await attach()).toBe(batchId);
});
