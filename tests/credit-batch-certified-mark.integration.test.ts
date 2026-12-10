import { afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { activityEvents, certificationSubmissions, certifierRemovals, creditBatchApplications, creditBatchProductionRuns, creditBatches, productionRuns } from "@/db/schema";
import { createCreditBatch, deleteCreditBatch, updateCreditBatch } from "@/data-access/credit-batches";
import { createRemovalWithCreditBatches, listUngroupedCreditBatches } from "@/data-access/certifier-removals";
import { attachProductionRunToMatchingCreditBatch } from "@/data-access/credit-batch-membership";
import { requestDocumentUploadInTransaction } from "@/data-access/document-writes";
import { getProductionRunCreditBatchPreview } from "@/data-access/production-run-credit-batch-preview";
import { readCreditBatchMembershipSubmissionLock } from "@/data-access/credit-batch-certification-lock";
import { getEntities, getEntityById } from "@/data-access/entities";
import { getOutputBinStockView } from "@/data-access/output-stock";
import { updateProductionRun } from "@/data-access/production-runs/mutations";
import { loadRunEmissionContributors } from "@/data-access/credit-batch-emission-contributors";
import { updateSample } from "@/data-access/samples";
import { getRecordLocksForTargets } from "@/data-access/record-certification-lock";
import { cleanupLineageFixture, createLineageFixture, type LineageFixture } from "./helpers/certification-lineage-fixture";
import { FAILED_END, withFailedRunLineage } from "./helpers/failed-run-lineage-fixture";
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

it("names the draft Removal that holds a slice and says how to free the batch", async () => {
  const [removal] = await db.select().from(certifierRemovals).where(eq(certifierRemovals.id, fixture.removalId));
  const [batch] = await db.select().from(creditBatches).where(eq(creditBatches.id, fixture.batchId));
  await expect(updateCreditBatch(ctx, batch.id, { expectedVersion: batch.version, certified: true }))
    .rejects.toMatchObject({ code: "certification_locked",
      message: expect.stringContaining(`Held by Removal ${removal.code}. To change this, first correct or remove the record that uses it.`) });
});

it("holds the batch outside every Removal until the operator removes the mark", async () => {
  const { batchId, facilityId, sampleId } = fixture;
  await db.update(creditBatchApplications).set({ removalId: null }).where(eq(creditBatchApplications.creditBatchId, batchId));
  const [batch] = await db.select().from(creditBatches).where(eq(creditBatches.id, batchId));
  const pickerIds = async () => (await listUngroupedCreditBatches(ctx, facilityId)).map(row => row.id);
  const samplePicker = { entityType: "creditBatch", search: batch.code, filterBy: { facilityId, excludeCertified: "true" } } as const;
  expect(await pickerIds()).toContain(batchId);
  expect(await getEntities(ctx, samplePicker)).toContainEqual(expect.objectContaining({ id: batchId }));
  const marked = await updateCreditBatch(ctx, batchId, { expectedVersion: batch.version, certified: true });
  expect(marked.certifiedAt).toBeInstanceOf(Date);
  expect(await pickerIds()).not.toContain(batchId);
  expect(await getEntities(ctx, samplePicker)).not.toContainEqual(expect.objectContaining({ id: batchId }));
  expect(await getEntities(ctx, { ...samplePicker, filterBy: { facilityId } })).toContainEqual(expect.objectContaining({ id: batchId }));
  expect(await getEntityById(ctx, "creditBatch", batchId)).toMatchObject({ id: batchId });
  await expect(createRemovalWithCreditBatches(ctx, facilityId, [batchId])).rejects.toThrow(`${batch.code} is marked as already certified`);
  const locks = await getRecordLocksForTargets(ctx, [{ entityType: "creditBatch", entityId: batchId }, { entityType: "sample", entityId: sampleId }]);
  expect(locks.map(lock => lock.level)).toEqual(["sent", "sent"]);
  const refusal = { code: "certification_locked", message: expect.stringContaining("Untick Already certified") };
  await expect(updateSample(ctx, sampleId, { expectedVersion: 1, labName: "Lab" })).rejects.toMatchObject(refusal);
  await expect(deleteCreditBatch(ctx, batchId, marked.version)).rejects.toMatchObject(refusal);
  await expect(updateCreditBatch(ctx, batchId, { expectedVersion: marked.version, code: "CB-CHANGED" })).rejects.toMatchObject(refusal);
  const endDate = new Date("2026-06-29");
  await expect(updateCreditBatch(ctx, batchId, { expectedVersion: marked.version, endDate })).rejects.toMatchObject(refusal);
  const renamed = await updateCreditBatch(ctx, batchId, { expectedVersion: marked.version, name: "Recorded batch", certified: true });
  expect(renamed.certifiedAt).toEqual(marked.certifiedAt);
  const reopened = await updateCreditBatch(ctx, batchId, { expectedVersion: renamed.version, certified: false, endDate });
  expect(reopened).toMatchObject({ endDate: "2026-06-29", certifiedAt: null });
  expect(await pickerIds()).toContain(batchId);
  expect(await getEntities(ctx, samplePicker)).toContainEqual(expect.objectContaining({ id: batchId }));
  const events = await db.select().from(activityEvents).where(and(eq(activityEvents.organizationId, ctx.organizationId),
    eq(activityEvents.entityId, batchId))).orderBy(activityEvents.sequence);
  expect(events.flatMap(event => event.changes.certifiedAt ? [event.changes.certifiedAt] : [])).toEqual([
    { from: null, to: marked.certifiedAt!.toISOString() }, { from: marked.certifiedAt!.toISOString(), to: null },
  ]);
});

it("creates an already certified batch and refuses moving a sample onto it", async () => {
  await db.delete(creditBatchProductionRuns).where(eq(creditBatchProductionRuns.productionRunId, fixture.productionRunId));
  await db.delete(creditBatchApplications).where(eq(creditBatchApplications.creditBatchId, fixture.batchId));
  await db.update(productionRuns).set({ startTime: new Date("2026-07-02T08:00:00Z"), endTime: new Date("2026-07-02T12:00:00Z") })
    .where(eq(productionRuns.id, fixture.productionRunId));
  const marked = await createCreditBatch(ctx, {
    facilityId: fixture.facilityId, feedstockTypeId: fixture.feedstockTypeId,
    code: `CB-CERT-${fixture.batchId}`, certified: true, productionRunIds: [],
    startDate: new Date("2026-07-01"), endDate: new Date("2026-07-31"),
  });
  try {
    expect(marked.productionRunIds).toEqual([fixture.productionRunId]);
    expect(marked.certifiedAt).toBeInstanceOf(Date);
    await expect(updateSample(ctx, fixture.sampleId, { expectedVersion: 1, creditBatchId: marked.id }))
      .rejects.toMatchObject({ code: "certification_locked", message: expect.stringContaining(marked.code) });
    const [created] = await db.select().from(activityEvents).where(and(eq(activityEvents.entityId, marked.id), eq(activityEvents.action, "created")));
    expect(created.changes.certifiedAt).toEqual({ from: null, to: marked.certifiedAt!.toISOString() });
  } finally {
    await db.delete(activityEvents).where(eq(activityEvents.creditBatchId, marked.id));
    await db.delete(creditBatchApplications).where(eq(creditBatchApplications.creditBatchId, marked.id));
    await db.delete(creditBatchProductionRuns).where(eq(creditBatchProductionRuns.creditBatchId, marked.id));
    await db.delete(creditBatches).where(eq(creditBatches.id, marked.id));
  }
});

it("leaves a matching completed run unassigned while the batch is marked", async () => {
  const { batchId, productionRunId } = fixture;
  await db.delete(creditBatchProductionRuns).where(eq(creditBatchProductionRuns.creditBatchId, batchId));
  await db.delete(creditBatchApplications).where(eq(creditBatchApplications.creditBatchId, batchId));
  const [batch] = await db.select().from(creditBatches).where(eq(creditBatches.id, batchId));
  const [run] = await db.select().from(productionRuns).where(eq(productionRuns.id, productionRunId));
  await db.update(productionRuns).set({ status: "running", endTime: null }).where(eq(productionRuns.id, productionRunId));
  const marked = await updateCreditBatch(ctx, batchId, { expectedVersion: batch.version, certified: true });
  expect(await readCreditBatchMembershipSubmissionLock(ctx, db, batchId)).toBe(false);
  const preview = await getProductionRunCreditBatchPreview(ctx, { facilityId: fixture.facilityId, productionRunId,
    status: "complete", startTime: run.startTime.toISOString(), endTime: run.endTime?.toISOString() ?? null, feedstockStorageLocationIds: [fixture.feedstockBinId] });
  expect(preview).toMatchObject({ state: "certified", batch: { id: batchId },
    reason: "is marked as already certified, so the run stays unassigned" });
  await db.update(productionRuns).set({ status: "complete", endTime: run.endTime }).where(eq(productionRuns.id, productionRunId));
  const attach = () => db.transaction(tx => attachProductionRunToMatchingCreditBatch(ctx, tx, productionRunId));
  expect(await attach()).toBeNull();
  await updateCreditBatch(ctx, batchId, { expectedVersion: marked.version, certified: false });
  expect(await attach()).toBe(batchId);
});

it("attaches an already completed match on the edit that sets the mark", async () => {
  const { batchId, productionRunId } = fixture;
  await db.delete(creditBatchProductionRuns).where(eq(creditBatchProductionRuns.productionRunId, productionRunId));
  await db.update(creditBatchApplications).set({ removalId: null }).where(eq(creditBatchApplications.creditBatchId, batchId));
  const [batch] = await db.select().from(creditBatches).where(eq(creditBatches.id, batchId));
  const marked = await updateCreditBatch(ctx, batchId, { expectedVersion: batch.version, certified: true });
  expect(marked.productionRunIds).toEqual([productionRunId]);
});

it("locks a failed contributor and its document uploads under the same certified batch", async () => {
  const { batchId, productionRunId } = fixture;
  await db.update(creditBatchApplications).set({ removalId: null }).where(eq(creditBatchApplications.creditBatchId, batchId));
  await db.delete(creditBatchProductionRuns).where(eq(creditBatchProductionRuns.productionRunId, productionRunId));
  await db.update(productionRuns).set({ status: "failed" }).where(eq(productionRuns.id, productionRunId));
  const [batch] = await db.select().from(creditBatches).where(eq(creditBatches.id, batchId));
  await updateCreditBatch(ctx, batchId, { expectedVersion: batch.version, certified: true });
  const [lock] = await getRecordLocksForTargets(ctx, [{ entityType: "productionRun", entityId: productionRunId }]);
  expect(lock).toMatchObject({ level: "sent", heldBy: [{ kind: "creditBatch", id: batchId, label: batch.code }] });
  await expect(db.transaction(tx => requestDocumentUploadInTransaction(ctx, tx, {
    entityType: "production_run", entityId: productionRunId, documentType: "pdf", fileName: "report.pdf",
    contentType: "application/pdf", sizeBytes: 8, storageProvider: "local-fs", storageBucket: "local-fs",
  }))).rejects.toMatchObject({ code: "certification_locked", message: expect.stringContaining(batch.code) });
});

it("posts a matching Failed outcome after the mark and leaves its emissions unassigned", async () => {
  await withFailedRunLineage(async ({ batchId }, run) => {
    await db.update(productionRuns).set({ status: "running", endTime: null, outputPostedAt: null })
      .where(eq(productionRuns.id, run.id));
    await db.update(creditBatchApplications).set({ removalId: null }).where(eq(creditBatchApplications.creditBatchId, batchId));
    const [batch] = await db.select().from(creditBatches).where(eq(creditBatches.id, batchId));
    try {
      const marked = await updateCreditBatch(ctx, batchId, { expectedVersion: batch.version, certified: true });
      const saved = await updateProductionRun(ctx, run.id, { expectedVersion: run.version, status: "failed", endTime: FAILED_END });
      expect(saved).toMatchObject({ status: "failed", biocharStorageLocationUncarbonized: true });
      expect(await getOutputBinStockView(ctx, run.biocharStorageLocationId!)).toMatchObject({ dryMassKg: run.biocharDryMassKg });
      const contributors = () => loadRunEmissionContributors(ctx, [run.id]);
      expect(await contributors()).toMatchObject([{ kind: "failed", creditBatchId: null, unresolvedReason: "no-batch" }]);
      expect(await db.select().from(creditBatchProductionRuns).where(eq(creditBatchProductionRuns.productionRunId, run.id))).toEqual([]);
      await updateCreditBatch(ctx, batchId, { expectedVersion: marked.version, certified: false });
      expect(await contributors()).toMatchObject([{ kind: "failed", creditBatchId: batchId }]);
    } finally {
      await db.delete(activityEvents).where(eq(activityEvents.creditBatchId, batchId));
    }
  }, "none");
});
