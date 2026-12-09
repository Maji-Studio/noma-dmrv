import { insertRemovalFixture } from "./helpers/removal-fixture";
import { lockBinStock } from "@/data-access/lock-bin-stocks";
import { updateStorageLocation } from "@/data-access/storage-locations";
import { withLineageFixture } from "./helpers/certification-lineage-fixture";
import { ensureTestOrg, makeTestOrgContext } from "./helpers/test-org";
import { createTestApplication } from "./helpers/application-writers";
import { masterDataVersion } from "./helpers/master-data-version";
/** PostgreSQL regressions. Written for the DB runner; never uses timing sleeps. */
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { db, type DbTransaction } from "@/db";
import { samples, biocharProducts, deliveries, outputStockAllocations, applicationOutputAllocations, certifierRemovals, creditBatchApplications, creditBatchProductionRuns, creditBatches, productionProcesses } from "@/db/schema";
import { deleteBiocharProduct, updateBiocharProduct } from "@/data-access/biochar-products";
import { createSample, updateSample, deleteSample } from "@/data-access/samples";
import { deleteDelivery } from "@/data-access/delivery-output-writes";
import { updateDelivery } from "@/lib/operations/deliveries";
import { updateCreditBatch } from "@/data-access/credit-batches";

import { getLockedCertifiedLineage } from "@/data-access/certification-lineage-guards";
import { archiveFacility, restoreFacility } from "@/data-access/facilities";
import { previewOutputStock } from "@/data-access/output-stock-operations";
import { withOutputStockPosting } from "@/data-access/output-stock-post";
import { insertOutputApplicationFixture } from "./helpers/output-contract-fixtures";
import { cleanupPostedStock, postedStockFixture, postDelivery, postProduct, STOCK_TIME } from "./helpers/posted-output-stock-fixture";

const BARRIER_TIMEOUT_MS = 5_000;
const TEST_TIMEOUT_MS = 15_000;
const LOSS_KG = 10;
const KG_PER_TON = 1000;
const STOCK_KG_PER_PRODUCT = 100;
const EXPECTED_FINAL_VERSION = 3;
const SAMPLE_CARBON_PERCENT = 80;
const SAMPLE_TIER_EVIDENCE = {
  randomReflectanceR0Percent: 2.1,
  sReflectanceFraction: 0.92,
  residualCarbonPercent: 65,
};
type Fixture = Awaited<ReturnType<typeof postedStockFixture>>;

function gate() {
  let release = () => {};
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}
function outcome<T>(promise: Promise<T>) {
  return promise.then(value => ({ ok: true as const, value }), (error: unknown) => ({ ok: false as const, error }));
}
async function backendPid(tx: DbTransaction) {
  const result = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
  return result.rows[0].pid;
}
async function blockedQuery(pid: number) {
  const result = await db.execute<{ query: string }>(sql`
    select query from pg_stat_activity where ${pid} = any(pg_blocking_pids(pid))
  `);
  return result.rows[0]?.query ?? "";
}
async function lossCommand(f: Fixture) {
  const input = { facilityId: f.facility.id, storageLocationId: f.bin.id, occurredAt: STOCK_TIME,
    kind: "loss" as const, wetMassKg: LOSS_KG, moisturePercent: 0 };
  const preview = await previewOutputStock(f.ctx, input);
  return { ...input, expectedProductVersions: preview.expectedProductVersions, basisFingerprint: preview.basisFingerprint,
    idempotencyKey: randomUUID(), reason: "E2E lock ordering" };
}
async function lockProduct(tx: DbTransaction, f: Fixture, id: string, noWait = false) {
  await tx.select({ id: biocharProducts.id }).from(biocharProducts)
    .where(and(eq(biocharProducts.organizationId, f.ctx.organizationId), eq(biocharProducts.id, id)))
    .for("update", noWait ? { noWait: true } : undefined);
}

/** A real unsubmitted lineage so both delete and loss request the same artifact lock. */
async function addRemoval(f: Fixture, deliveryKg = LOSS_KG) {
  const delivery = await postDelivery(f, deliveryKg);
  const organizationId = f.ctx.organizationId;
  const [application] = await insertOutputApplicationFixture(db, {
    organizationId, code: `E2E-LOCK-AP-${f.tag}`, deliveryId: delivery.id,
    applicationDate: new Date(STOCK_TIME), biocharAppliedTons: 0.01, biocharAppliedDryTons: 0.01,
    fieldSizeHa: 1, gpsLatitude: -3, gpsLongitude: 37,
  }, row => row, true);
  const [process] = await db.insert(productionProcesses).values({ organizationId, facilityId: f.facility.id, feedstockTypeId: f.ingredientType.id }).returning();
  const [batch] = await db.insert(creditBatches).values({ organizationId, code: `E2E-LOCK-CB-${f.tag}`,
    facilityId: f.facility.id, feedstockTypeId: f.ingredientType.id, productionProcessId: process.id,
    startDate: "2026-09-01", endDate: "2026-09-30", certifier: "isometric" }).returning();
  const [removal] = await insertRemovalFixture(db, { organizationId, facilityId: f.facility.id });
  await db.insert(creditBatchProductionRuns).values({ organizationId, creditBatchId: batch.id, productionRunId: f.runs[0].id });
  await db.insert(creditBatchApplications).values({ organizationId, creditBatchId: batch.id, applicationId: application.id,
    removalId: removal.id, allocatedWetMassKg: LOSS_KG, allocatedDryMassKg: LOSS_KG });
  return delivery;
}
async function cleanup(f: Fixture) {
  await db.delete(samples).where(eq(samples.organizationId, f.ctx.organizationId));
  await db.delete(creditBatchApplications).where(eq(creditBatchApplications.organizationId, f.ctx.organizationId));
  await db.delete(creditBatchProductionRuns).where(eq(creditBatchProductionRuns.organizationId, f.ctx.organizationId));
  await db.delete(creditBatches).where(eq(creditBatches.organizationId, f.ctx.organizationId));
  await db.delete(certifierRemovals).where(eq(certifierRemovals.organizationId, f.ctx.organizationId));
  await db.delete(productionProcesses).where(eq(productionProcesses.organizationId, f.ctx.organizationId));
  await cleanupPostedStock(f);
}

it("product deletion waits for stock's bin before taking the product row or artifact", async () => {
  const f = await postedStockFixture();
  const resume = gate();
  let posting: ReturnType<typeof outcome> | undefined;
  let deleting: ReturnType<typeof outcome> | undefined;
  let pid = 0;
  try {
    await addRemoval(f);
    const input = await lossCommand(f);
    posting = outcome(withOutputStockPosting(f.ctx, {
      input, locksTransportRoutes: true,
      replay: async () => { throw new Error("Unexpected replay"); },
      write: async (tx, post) => {
        const lineage = await getLockedCertifiedLineage(f.ctx, tx, { entityType: "biocharProduct", entityId: f.product!.id });
        expect(lineage.length).toBeGreaterThan(0);
        expect(lineage.every(row => row.recordLockRemoval.submissions.length === 0 && row.recordLockRemoval.statements.length === 0)).toBe(true);
        pid = await backendPid(tx);
        await resume.promise;
        // Old delete owns this row while waiting for our artifact: fail immediately.
        await lockProduct(tx, f, f.product!.id, true);
        return post();
      },
    }));
    await expect.poll(() => pid, { timeout: BARRIER_TIMEOUT_MS }).not.toBe(0);
    deleting = outcome(deleteBiocharProduct(f.ctx, f.product!.id, input.expectedProductVersions[f.product!.id]));
    await expect.poll(() => blockedQuery(pid), { timeout: BARRIER_TIMEOUT_MS }).toContain("pg_advisory_xact_lock");
    resume.release();
    expect(await posting).toMatchObject({ ok: true });
    // Posting wins; delete must observe its new version immediately after locking.
    expect(await deleting).toMatchObject({ ok: false, error: { code: "stale_version" } });
  } finally {
    resume.release();
    await Promise.all([posting, deleting]);
    await cleanup(f);
  }
}, TEST_TIMEOUT_MS);

it.each(["archive", "restore"] as const)("facility %s locks products in posting order before cascading", async operation => {
  const f = await postedStockFixture({ stockKg: STOCK_KG_PER_PRODUCT });
  const resume = gate();
  let writer: ReturnType<typeof outcome> | undefined;
  let cascade: ReturnType<typeof outcome> | undefined;
  let pid = 0;
  try {
    const second = await postProduct(f, { massKg: STOCK_KG_PER_PRODUCT });
    const ids = [f.product!.id, second.id].sort();
    const input = await lossCommand(f);
    const holdPrefix = async (tx: DbTransaction) => {
      await lockProduct(tx, f, ids[0]);
      pid = await backendPid(tx);
      await resume.promise;
      // The cascade must not have locked a later UUID before waiting for us.
      await lockProduct(tx, f, ids[1], true);
    };
    if (operation === "archive") {
      // A no-loss count reads and version-bumps both products.
      const count = { ...input, kind: "count" as const, wetMassKg: STOCK_KG_PER_PRODUCT * ids.length };
      const preview = await previewOutputStock(f.ctx, count);
      writer = outcome(withOutputStockPosting(f.ctx, {
        input: { ...count, basisFingerprint: preview.basisFingerprint, expectedProductVersions: preview.expectedProductVersions },
        locksTransportRoutes: true,
        replay: async () => { throw new Error("Unexpected replay"); },
        write: async (tx, post) => { await holdPrefix(tx); return post(); },
      }));
    } else {
      await archiveFacility(f.ctx, f.facility.id, await masterDataVersion(f.ctx, "facilities", f.facility.id));
      // Archived bins correctly reject posting; reproduce its row-lock prefix
      // directly to test restore's matching order without bypassing that guard.
      writer = outcome(db.transaction(holdPrefix));
    }
    await expect.poll(() => pid, { timeout: BARRIER_TIMEOUT_MS }).not.toBe(0);
    cascade = outcome(operation === "archive" ? archiveFacility(f.ctx, f.facility.id, await masterDataVersion(f.ctx, "facilities", f.facility.id)) : restoreFacility(f.ctx, f.facility.id, await masterDataVersion(f.ctx, "facilities", f.facility.id)));
    // This also fails on the old bulk UPDATE even if its scan happens to visit
    // the lower UUID first. The ordering must be guaranteed, never incidental.
    await expect.poll(() => blockedQuery(pid), { timeout: BARRIER_TIMEOUT_MS }).toMatch(/order by .*"biochar_products"\."id".*for no key update/i);
    resume.release();
    expect(await writer).toMatchObject({ ok: true });
    expect(await cascade).toMatchObject({ ok: true });
    const rows = await db.select().from(biocharProducts).where(eq(biocharProducts.organizationId, f.ctx.organizationId));
    expect(rows).toHaveLength(ids.length);
    for (const row of rows) {
      expect(row.archivedAt === null).toBe(operation === "restore");
      expect(row.version).toBe(EXPECTED_FINAL_VERSION); // posting + archive, or archive + restore
    }
  } finally {
    resume.release();
    await Promise.all([writer, cascade]);
    await cleanup(f);
  }
}, TEST_TIMEOUT_MS);

it.each(["archive", "restore"] as const)("delivery correction precedes facility %s product locks", async operation => {
  const f = await postedStockFixture();
  const resume = gate();
  let writer: ReturnType<typeof outcome> | undefined;
  let cascade: ReturnType<typeof outcome> | undefined;
  let pid = 0;
  try {
    const delivery = await postDelivery(f, LOSS_KG);
    const [allocation] = await db.select().from(outputStockAllocations).where(and(
      eq(outputStockAllocations.organizationId, f.ctx.organizationId),
      eq(outputStockAllocations.deliveryLineId, delivery.lines[0].id),
    ));
    const correction = { facilityId: f.facility.id, storageLocationId: f.bin.id,
      occurredAt: STOCK_TIME, kind: "delivery" as const, wetMassKg: LOSS_KG,
      moisturePercent: 0, correctsMovementId: allocation.movementId };
    const preview = await previewOutputStock(f.ctx, correction);
    const holdDelivery = async (tx: DbTransaction) => {
      await tx.select({ id: deliveries.id }).from(deliveries).where(and(
        eq(deliveries.organizationId, f.ctx.organizationId), eq(deliveries.id, delivery.id),
      )).for("update");
      pid = await backendPid(tx);
      await resume.promise;
      // Old cascade owns this product while waiting for our delivery.
      await lockProduct(tx, f, f.product!.id, true);
    };
    if (operation === "archive") {
      writer = outcome(withOutputStockPosting(f.ctx, {
        input: { ...correction, expectedProductVersions: preview.expectedProductVersions,
          basisFingerprint: preview.basisFingerprint, idempotencyKey: randomUUID(), reason: "E2E delivery correction lock order" },
        locksTransportRoutes: true,
        replay: async () => { throw new Error("Unexpected replay"); },
        write: async (tx, post) => { await holdDelivery(tx); return post(); },
      }));
    } else {
      await archiveFacility(f.ctx, f.facility.id, await masterDataVersion(f.ctx, "facilities", f.facility.id));
      // Archived bins reject posting; exercise its delivery/product prefix directly.
      writer = outcome(db.transaction(holdDelivery));
    }
    await expect.poll(() => pid, { timeout: BARRIER_TIMEOUT_MS }).not.toBe(0);
    const version = await masterDataVersion(f.ctx, "facilities", f.facility.id);
    cascade = outcome(operation === "archive"
      ? archiveFacility(f.ctx, f.facility.id, version)
      : restoreFacility(f.ctx, f.facility.id, version));
    // Wait for either implementation to block, then use NOWAIT to detect inversion.
    await expect.poll(() => blockedQuery(pid), { timeout: BARRIER_TIMEOUT_MS }).toContain('"deliveries"');
    resume.release();
    expect(await writer).toMatchObject({ ok: true });
    expect(await cascade).toMatchObject({ ok: true });
  } finally {
    resume.release();
    await Promise.all([writer, cascade]);
    await cleanup(f);
  }
}, TEST_TIMEOUT_MS);

it("application creation holds artifacts before product edits can lock the product", async () => {
  const f = await postedStockFixture({ stockKg: STOCK_KG_PER_PRODUCT });
  const resume = gate();
  let creating: ReturnType<typeof outcome> | undefined;
  let editing: ReturnType<typeof outcome> | undefined;
  let pid = 0;
  let transactionGate: ReturnType<typeof vi.spyOn> | undefined;
  try {
    // Leave capacity for a second application on a truck with a draft Removal.
    const delivery = await addRemoval(f, STOCK_KG_PER_PRODUCT);
    const input = await lossCommand(f);
    const originalTransaction = db.transaction.bind(db);
    transactionGate = vi.spyOn(db, "transaction").mockImplementationOnce((callback, config) =>
      originalTransaction(async tx => {
        // Pause the real create transaction after its artifact-lock prefix,
        // before allocation FKs acquire product KEY SHARE. No DB results are mocked.
        const lineage = await getLockedCertifiedLineage(f.ctx, tx, { entityType: "delivery", entityId: delivery.id });
        expect(lineage.length).toBeGreaterThan(0);
        expect(lineage.every(row => row.recordLockRemoval.submissions.length === 0 && row.recordLockRemoval.statements.length === 0)).toBe(true);
        pid = await backendPid(tx);
        await resume.promise;
        await tx.select({ id: biocharProducts.id }).from(biocharProducts).where(and(
          eq(biocharProducts.organizationId, f.ctx.organizationId), eq(biocharProducts.id, f.product!.id),
        )).for("key share", { noWait: true });
        return callback(tx);
      }, config));
    creating = outcome(createTestApplication(f.ctx, {
      code: `E2E-LOCK-SECOND-AP-${f.tag}`, deliveryLineId: delivery.lines[0].id, applicationDate: new Date(STOCK_TIME),
      appliedWetMassKg: (LOSS_KG / KG_PER_TON) * 1000, fieldSizeHa: 1, evidenceMethod: "location",
    }));
    await expect.poll(() => pid, { timeout: BARRIER_TIMEOUT_MS }).not.toBe(0);
    editing = outcome(updateBiocharProduct(f.ctx, f.product!.id, {
      expectedVersion: input.expectedProductVersions[f.product!.id], status: "testing",
    }));
    await expect.poll(() => blockedQuery(pid), { timeout: BARRIER_TIMEOUT_MS }).toContain("pg_advisory_xact_lock");
    resume.release();
    expect(await creating).toMatchObject({ ok: true });
    expect(await editing).toMatchObject({ ok: true });
    const shares = await db.select().from(applicationOutputAllocations).where(and(
      eq(applicationOutputAllocations.organizationId, f.ctx.organizationId),
      eq(applicationOutputAllocations.biocharProductId, f.product!.id),
    ));
    expect(shares).toHaveLength(2);
  } finally {
    resume.release();
    await Promise.all([creating, editing]);
    transactionGate?.mockRestore();
    await cleanup(f);
  }
}, TEST_TIMEOUT_MS);


it.each(["update", "delete"] as const)("sample %s waits for artifacts before locking its batch", async operation => {
  const f = await postedStockFixture();
  const resume = gate();
  let creating: ReturnType<typeof outcome> | undefined;
  let mutating: ReturnType<typeof outcome> | undefined;
  let pid = 0;
  let transactionGate: ReturnType<typeof vi.spyOn> | undefined;
  try {
    await addRemoval(f);
    const [batch] = await db.select().from(creditBatches).where(eq(creditBatches.organizationId, f.ctx.organizationId));
    const input = { creditBatchId: batch.id, samplingTime: new Date(STOCK_TIME),
      totalCarbonPercent: SAMPLE_CARBON_PERCENT, organicCarbonPercent: SAMPLE_CARBON_PERCENT,
      ...SAMPLE_TIER_EVIDENCE };
    const sample = await createSample(f.ctx, { ...input, sampleCode: `E2E-LOCK-SMP-${f.tag}` });
    const originalTransaction = db.transaction.bind(db);
    transactionGate = vi.spyOn(db, "transaction").mockImplementationOnce((callback, config) =>
      originalTransaction(async tx => {
        const lineage = await getLockedCertifiedLineage(f.ctx, tx, { entityType: "creditBatch", entityId: batch.id });
        expect(lineage.length).toBeGreaterThan(0);
        expect(lineage.every(row => row.recordLockRemoval.submissions.length === 0 && row.recordLockRemoval.statements.length === 0)).toBe(true);
        pid = await backendPid(tx);
        await resume.promise;
        // Creation's batch FK must remain available while the other writer waits.
        // This fails immediately with the old batch-before-artifact ordering.
        await tx.select({ id: creditBatches.id }).from(creditBatches).where(and(
          eq(creditBatches.organizationId, f.ctx.organizationId), eq(creditBatches.id, batch.id),
        )).for("key share", { noWait: true });
        return callback(tx);
      }, config));
    creating = outcome(createSample(f.ctx, { ...input, sampleCode: `E2E-LOCK-SMP-SECOND-${f.tag}` }));
    await expect.poll(() => pid, { timeout: BARRIER_TIMEOUT_MS }).not.toBe(0);
    mutating = outcome<unknown>(operation === "update"
      ? updateSample(f.ctx, sample.id, { expectedVersion: sample.version, labName: "E2E updated lab" })
      : deleteSample(f.ctx, sample.id, sample.version));
    await expect.poll(() => blockedQuery(pid), { timeout: BARRIER_TIMEOUT_MS }).toContain("pg_advisory_xact_lock");
    resume.release();
    expect(await creating).toMatchObject({ ok: true });
    expect(await mutating).toMatchObject({ ok: true });
    const rows = await db.select().from(samples).where(and(eq(samples.organizationId, f.ctx.organizationId), eq(samples.id, sample.id)));
    if (operation === "delete") expect(rows).toHaveLength(0);
    else expect(rows[0]).toMatchObject({ labName: "E2E updated lab", version: sample.version + 1 });
  } finally {
    resume.release();
    await Promise.all([creating, mutating]);
    transactionGate?.mockRestore();
    await cleanup(f);
  }
}, TEST_TIMEOUT_MS);

it.each(["update", "delete"] as const)("delivery %s waits for application creation's artifact before locking the delivery", async operation => {
  const f = await postedStockFixture({ stockKg: STOCK_KG_PER_PRODUCT });
  const resume = gate();
  let creating: ReturnType<typeof outcome> | undefined;
  let mutating: ReturnType<typeof outcome> | undefined;
  let pid = 0;
  let transactionGate: ReturnType<typeof vi.spyOn> | undefined;
  try {
    const delivery = await addRemoval(f, STOCK_KG_PER_PRODUCT);
    const originalTransaction = db.transaction.bind(db);
    transactionGate = vi.spyOn(db, "transaction").mockImplementationOnce((callback, config) =>
      originalTransaction(async tx => {
        const lineage = await getLockedCertifiedLineage(f.ctx, tx, { entityType: "delivery", entityId: delivery.id });
        expect(lineage.length).toBeGreaterThan(0);
        expect(lineage.every(row => row.recordLockRemoval.submissions.length === 0 && row.recordLockRemoval.statements.length === 0)).toBe(true);
        pid = await backendPid(tx);
        await resume.promise;
        // Probe the next real createApplication lock, without waiting out a deadlock.
        await tx.select({ id: deliveries.id }).from(deliveries).where(and(
          eq(deliveries.organizationId, f.ctx.organizationId), eq(deliveries.id, delivery.id),
        )).for("update", { noWait: true });
        return callback(tx);
      }, config));
    creating = outcome(createTestApplication(f.ctx, {
      code: `E2E-LOCK-SECOND-AP-${f.tag}`, deliveryLineId: delivery.lines[0].id, applicationDate: new Date(STOCK_TIME),
      appliedWetMassKg: (LOSS_KG / KG_PER_TON) * 1000, fieldSizeHa: 1, evidenceMethod: "location",
    }));
    await expect.poll(() => pid, { timeout: BARRIER_TIMEOUT_MS }).not.toBe(0);
    mutating = outcome<unknown>(operation === "update"
      ? updateDelivery(f.ctx, delivery.id, { vehicleId: f.vehicle.id, expectedVersion: delivery.version, distanceNote: "E2E edited route" })
      : deleteDelivery(f.ctx, delivery.id, delivery.version));
    await expect.poll(() => blockedQuery(pid), { timeout: BARRIER_TIMEOUT_MS }).toContain("pg_advisory_xact_lock");
    resume.release();
    expect(await creating).toMatchObject({ ok: true });
    expect(await mutating).toMatchObject(operation === "update"
      ? { ok: true, value: { version: delivery.version + 1, distanceNote: "E2E edited route" } }
      : { ok: false, error: { code: "certification_locked" } });
  } finally {
    resume.release();
    await Promise.all([creating, mutating]);
    transactionGate?.mockRestore();
    await cleanup(f);
  }
}, TEST_TIMEOUT_MS);


it.each(["update", "delete"] as const)("sample %s holds artifacts before a batch metadata update locks the batch", async operation => {
  const f = await postedStockFixture();
  const resume = gate();
  let sampleWriter: ReturnType<typeof outcome> | undefined;
  let batchWriter: ReturnType<typeof outcome> | undefined;
  let pid = 0;
  let transactionGate: ReturnType<typeof vi.spyOn> | undefined;
  try {
    await addRemoval(f);
    const [batch] = await db.select().from(creditBatches).where(eq(creditBatches.organizationId, f.ctx.organizationId));
    const sample = await createSample(f.ctx, {
      creditBatchId: batch.id, samplingTime: new Date(STOCK_TIME),
      sampleCode: `E2E-LOCK-SMP-${f.tag}`, totalCarbonPercent: SAMPLE_CARBON_PERCENT,
      organicCarbonPercent: SAMPLE_CARBON_PERCENT, ...SAMPLE_TIER_EVIDENCE,
    });
    const originalTransaction = db.transaction.bind(db);
    transactionGate = vi.spyOn(db, "transaction").mockImplementationOnce((callback, config) =>
      originalTransaction(async tx => {
        const lineage = await getLockedCertifiedLineage(f.ctx, tx, { entityType: "sample", entityId: sample.id });
        expect(lineage.length).toBeGreaterThan(0);
        expect(lineage.every(row => row.recordLockRemoval.submissions.length === 0 && row.recordLockRemoval.statements.length === 0)).toBe(true);
        pid = await backendPid(tx);
        await resume.promise;
        // The batch writer must wait for our artifact without owning the batch.
        await tx.select({ id: creditBatches.id }).from(creditBatches).where(and(
          eq(creditBatches.organizationId, f.ctx.organizationId), eq(creditBatches.id, batch.id),
        )).for("update", { noWait: true });
        return callback(tx);
      }, config));
    sampleWriter = outcome<unknown>(operation === "update"
      ? updateSample(f.ctx, sample.id, { expectedVersion: sample.version, labName: "E2E updated lab" })
      : deleteSample(f.ctx, sample.id, sample.version));
    await expect.poll(() => pid, { timeout: BARRIER_TIMEOUT_MS }).not.toBe(0);
    batchWriter = outcome(updateCreditBatch(f.ctx, batch.id, {
      expectedVersion: batch.version, siteManagementNotes: "E2E updated metadata",
    }));
    await expect.poll(() => blockedQuery(pid), { timeout: BARRIER_TIMEOUT_MS }).toContain("pg_advisory_xact_lock");
    resume.release();
    expect(await sampleWriter).toMatchObject({ ok: true });
    expect(await batchWriter).toMatchObject({ ok: true });
    const [savedBatch] = await db.select().from(creditBatches).where(and(
      eq(creditBatches.organizationId, f.ctx.organizationId), eq(creditBatches.id, batch.id),
    ));
    expect(savedBatch).toMatchObject({ version: batch.version + 1, siteManagementNotes: "E2E updated metadata" });
    const rows = await db.select().from(samples).where(and(eq(samples.organizationId, f.ctx.organizationId), eq(samples.id, sample.id)));
    if (operation === "delete") expect(rows).toHaveLength(0);
    else expect(rows[0]).toMatchObject({ version: sample.version + 1, labName: "E2E updated lab" });
  } finally {
    resume.release();
    await Promise.all([sampleWriter, batchWriter]);
    transactionGate?.mockRestore();
    await cleanup(f);
  }
}, TEST_TIMEOUT_MS);


it("bin metadata does not wait for feedstock artifacts while holding its stock lock", async () => {
  await ensureTestOrg();
  await withLineageFixture(async f => {
    const ctx = makeTestOrgContext();
    const resume = gate();
    let feedstockWriter: ReturnType<typeof outcome> | undefined;
    let binWriter: ReturnType<typeof outcome> | undefined;
    let binFinished = false;
    let pid = 0;
    try {
      const version = await masterDataVersion(ctx, "storageLocations", f.feedstockBinId);
      feedstockWriter = outcome(db.transaction(async tx => {
        // Reproduce the feedstock update/delete prefix with a real shared artifact.
        const lineage = await getLockedCertifiedLineage(ctx, tx, { entityType: "feedstock", entityId: f.feedstockId });
        expect(lineage.length).toBeGreaterThan(0);
        pid = await backendPid(tx);
        await resume.promise;
        await lockBinStock(ctx, tx, f.feedstockBinId);
      }));
      await expect.poll(() => pid, { timeout: BARRIER_TIMEOUT_MS }).not.toBe(0);
      binWriter = outcome(updateStorageLocation(ctx, f.feedstockBinId, {
        expectedVersion: version, name: "E2E renamed feedstock bin",
      }).finally(() => { binFinished = true; }));
      // Metadata can finish while the feedstock writer holds its artifact.
      // Taking an exclusive artifact lock here would stall behind the feedstock writer.
      await expect.poll(() => binFinished, { timeout: BARRIER_TIMEOUT_MS }).toBe(true);
      expect(await binWriter).toMatchObject({ ok: true, value: { version: version + 1 } });
      resume.release();
      expect(await feedstockWriter).toMatchObject({ ok: true });
    } finally {
      resume.release();
      await Promise.all([feedstockWriter, binWriter]);
    }
  }, "none");
}, TEST_TIMEOUT_MS);


it("a protected bin change answers a retryable conflict instead of waiting on a held artifact", async () => {
  await ensureTestOrg();
  await withLineageFixture(async f => {
    const ctx = makeTestOrgContext();
    const resume = gate();
    let feedstockWriter: ReturnType<typeof outcome> | undefined;
    let binWriter: ReturnType<typeof outcome> | undefined;
    let binFinished = false;
    let pid = 0;
    try {
      const version = await masterDataVersion(ctx, "storageLocations", f.feedstockBinId);
      feedstockWriter = outcome(db.transaction(async tx => {
        const lineage = await getLockedCertifiedLineage(ctx, tx, { entityType: "feedstock", entityId: f.feedstockId });
        expect(lineage.length).toBeGreaterThan(0);
        pid = await backendPid(tx);
        await resume.promise;
      }));
      await expect.poll(() => pid, { timeout: BARRIER_TIMEOUT_MS }).not.toBe(0);
      binWriter = outcome(updateStorageLocation(ctx, f.feedstockBinId, {
        expectedVersion: version, type: "biochar_bin",
      }).finally(() => { binFinished = true; }));
      // The try-lock refuses while the feedstock writer still holds its artifact.
      await expect.poll(() => binFinished, { timeout: BARRIER_TIMEOUT_MS }).toBe(true);
      expect(await binWriter).toMatchObject({ ok: false, error: { code: "concurrent_write_retry", retryable: true } });
      resume.release();
      expect(await feedstockWriter).toMatchObject({ ok: true });
      expect(await masterDataVersion(ctx, "storageLocations", f.feedstockBinId)).toBe(version);
    } finally {
      resume.release();
      await Promise.all([feedstockWriter, binWriter]);
    }
  }, "none");
}, TEST_TIMEOUT_MS);


it("a protected bin change takes the lineage locks and refuses a Sent lineage", async () => {
  await ensureTestOrg();
  await withLineageFixture(async f => {
    const ctx = makeTestOrgContext();
    const version = await masterDataVersion(ctx, "storageLocations", f.feedstockBinId);
    await expect(updateStorageLocation(ctx, f.feedstockBinId, { expectedVersion: version, type: "biochar_bin" }))
      .rejects.toMatchObject({ code: "certification_locked" });
    expect(await masterDataVersion(ctx, "storageLocations", f.feedstockBinId)).toBe(version);
  });
}, TEST_TIMEOUT_MS);


it("a free-field bin change saves on an unsent lineage", async () => {
  await ensureTestOrg();
  await withLineageFixture(async f => {
    const ctx = makeTestOrgContext();
    const version = await masterDataVersion(ctx, "storageLocations", f.feedstockBinId);
    await expect(updateStorageLocation(ctx, f.feedstockBinId, { expectedVersion: version, storageDescription: "Covered bay" }))
      .resolves.toMatchObject({ version: version + 1, storageDescription: "Covered bay" });
  }, "none");
}, TEST_TIMEOUT_MS);


it("bin metadata waits for output posting without holding its artifacts", async () => {
  const f = await postedStockFixture();
  const resume = gate();
  let posting: ReturnType<typeof outcome> | undefined;
  let editing: ReturnType<typeof outcome> | undefined;
  let pid = 0;
  try {
    await addRemoval(f);
    const input = await lossCommand(f);
    posting = outcome(withOutputStockPosting(f.ctx, {
      input, locksTransportRoutes: true,
      replay: async () => { throw new Error("Unexpected replay"); },
      write: async (tx, post) => {
        // Posting already owns the bin, but has not acquired its artifacts yet.
        pid = await backendPid(tx);
        await resume.promise;
        return post();
      },
    }));
    await expect.poll(() => pid, { timeout: BARRIER_TIMEOUT_MS }).not.toBe(0);
    editing = outcome(updateStorageLocation(f.ctx, f.bin.id, {
      expectedVersion: f.bin.version, name: "E2E renamed product bin",
    }));
    await expect.poll(() => blockedQuery(pid), { timeout: BARRIER_TIMEOUT_MS }).toContain("pg_advisory_xact_lock");
    resume.release();
    expect(await posting).toMatchObject({ ok: true });
    expect(await editing).toMatchObject({ ok: true });
  } finally {
    resume.release();
    await Promise.all([posting, editing]);
    await cleanup(f);
  }
}, TEST_TIMEOUT_MS);
