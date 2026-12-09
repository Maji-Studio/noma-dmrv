import { savedLineInput } from "./helpers/delivery-line-input";
import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { db } from "@/db";
import { binMovements, productionRuns } from "@/db/schema";
import { eq } from "drizzle-orm";
import { getRecordLock } from "@/data-access/certification-lineage-guards";
import { getOutputStockHistory } from "@/data-access/output-stock-history";
import { previewOutputStock } from "@/data-access/output-stock-operations";
import { correctOutputStockEntry } from "@/lib/operations/output-stock-form-edits";
import { createDelivery } from "./helpers/create-delivery";
import { updateDelivery } from "@/lib/operations/deliveries";
import * as ownedTransaction from "@/data-access/owned-transaction";
import { cleanupPostedStock, postedStockFixture, postMeasurement, postDelivery, postProduct, deliveryInput, STOCK_TIME } from "./helpers/posted-output-stock-fixture";

const fixtures: Awaited<ReturnType<typeof postedStockFixture>>[] = [];
afterEach(async () => { vi.restoreAllMocks(); for (const f of fixtures.splice(0)) await cleanupPostedStock(f); });
async function fixture() { const f = await postedStockFixture(); fixtures.push(f); return f; }

it.each(["40P01", "40001", "55P03"])("retries a Lost mass correction after %s without duplicate ledger effects", async (code) => {
  const f = await fixture();
  const original = await postMeasurement(f, { kind: "loss", wetMassKg: 100 });
  const input = { facilityId: f.facility.id, storageLocationId: f.bin.id, occurredAt: STOCK_TIME, kind: "loss" as const,
    wetMassKg: 40, moisturePercent: 0, correctsMovementId: original.movementId };
  const preview = await previewOutputStock(f.ctx, input);
  const runOwned = ownedTransaction.runOwnedTransaction;
  const attempt = vi.spyOn(ownedTransaction, "runOwnedTransaction").mockImplementationOnce((ctx, deadline, callback, pool) =>
    runOwned(ctx, deadline, async tx => { await callback(tx); throw Object.assign(new Error("Retry test"), { code }); }, pool));
  const saved = await correctOutputStockEntry(f.ctx, { ...input, reason: "Wrong scale reading", idempotencyKey: randomUUID(),
    basisFingerprint: preview.basisFingerprint, expectedProductVersions: preview.expectedProductVersions });
  expect(attempt).toHaveBeenCalledTimes(2);
  expect(saved.preview.afterDryKg).toBe(960);
  const history = await getOutputStockHistory(f.ctx, f.bin.id);
  expect(history.filter(entry => entry.kind === "replacement")).toHaveLength(1);
  expect(history.filter(entry => entry.kind === "reversal")).toHaveLength(1);
});

it.each(["40P01", "40001", "55P03"])("retries the whole delivery correction after %s with the row and ledger together", async (code) => {
  const f = await fixture();
  const delivery = await postDelivery(f, 100);
  const runOwned = ownedTransaction.runOwnedTransaction;
  const attempt = vi.spyOn(ownedTransaction, "runOwnedTransaction").mockImplementationOnce((ctx, deadline, callback, pool) =>
    runOwned(ctx, deadline, async tx => { await callback(tx); throw Object.assign(new Error("Retry test"), { code }); }, pool));
  const saved = await updateDelivery(f.ctx, delivery.id, { vehicleId: f.vehicle.id, expectedVersion: delivery.version, lines: [{ ...savedLineInput(delivery.lines[0]), deliveredWetMassKg: 40 }] });
  expect(attempt).toHaveBeenCalledTimes(2);
  expect(saved).toMatchObject({ version: delivery.version + 1, lines: [{ deliveredWetMassKg: 40, massDryKg: 40 }] });
  const history = await getOutputStockHistory(f.ctx, f.bin.id);
  expect(history.filter(entry => entry.kind === "replacement")).toMatchObject([{ wetMassKg: 40, afterDryKg: 960 }]);
  expect(history.filter(entry => entry.kind === "reversal")).toHaveLength(1);
});

it("edits the latest Lost mass with a reversal and replacement and changes the balance", async () => {
  const f = await fixture();
  const original = await postMeasurement(f, { kind: "loss", wetMassKg: 100 });
  const input = { facilityId: f.facility.id, storageLocationId: f.bin.id, occurredAt: STOCK_TIME, kind: "loss" as const,
    wetMassKg: 40, moisturePercent: 0, correctsMovementId: original.movementId };
  const preview = await previewOutputStock(f.ctx, input);
  const saved = await correctOutputStockEntry(f.ctx, { ...input, reason: "Wrong scale reading", idempotencyKey: randomUUID(),
    basisFingerprint: preview.basisFingerprint, expectedProductVersions: preview.expectedProductVersions });
  expect(saved.preview.afterDryKg).toBe(960);
  const [movement] = await db.select().from(binMovements).where(eq(binMovements.id, saved.movementId));
  expect(movement.inputSnapshot).not.toHaveProperty("receiptIds");
  expect(movement.inputSnapshot?.receiptMarker).toMatchObject({ count: 1, identityHash: expect.stringMatching(/^[a-f0-9]{64}$/) });
  expect(await getOutputStockHistory(f.ctx, f.bin.id)).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: "reversal", correctsMovementId: original.movementId }),
    expect.objectContaining({ id: saved.movementId, kind: "replacement", wetMassKg: 40, editLockedReason: null }),
  ]));
});

it("refuses delivery corrections through the Lost mass form boundary", async () => {
  const f = await fixture();
  const delivery = await postDelivery(f, 100);
  const movement = (await getOutputStockHistory(f.ctx, f.bin.id)).find(entry => entry.deliveryId === delivery.id)!;
  const input = { facilityId: f.facility.id, storageLocationId: f.bin.id, occurredAt: "2026-09-13T12:00:00.000Z", kind: "delivery" as const,
    wetMassKg: 40, moisturePercent: 0, correctsMovementId: movement.id };
  const preview = await previewOutputStock(f.ctx, input);
  await expect(correctOutputStockEntry(f.ctx, { ...input, reason: "Wrong reading", idempotencyKey: randomUUID(),
    basisFingerprint: preview.basisFingerprint, expectedProductVersions: preview.expectedProductVersions })).rejects.toThrow("Choose a Lost mass entry to edit.");
  expect(await getOutputStockHistory(f.ctx, f.bin.id)).not.toEqual(expect.arrayContaining([expect.objectContaining({ kind: "replacement" })]));
  expect(await updateDelivery(f.ctx, delivery.id, { vehicleId: f.vehicle.id, expectedVersion: delivery.version, lines: [{ ...savedLineInput(delivery.lines[0]), deliveredWetMassKg: 40 }] }))
    .toMatchObject({ deliveryDate: delivery.deliveryDate, lines: [{ deliveredWetMassKg: 40 }] });
});

it("allows a Lost mass edit after a newer draw from an unrelated sub-bin", async () => {
  const f = await fixture();
  const other = await postProduct(f, { massKg: 100 });
  const original = await postMeasurement(f, { kind: "loss", wetMassKg: 100, sources: [{ layerId: other.id, moisturePercent: 0 }] });
  const input = { facilityId: f.facility.id, storageLocationId: f.bin.id, occurredAt: STOCK_TIME, kind: "loss" as const,
    wetMassKg: 40, sources: [{ layerId: other.id, moisturePercent: 0 }], correctsMovementId: original.movementId };
  await postMeasurement(f, { kind: "loss", wetMassKg: 10, sources: [{ layerId: f.product!.id, moisturePercent: 0 }], occurredAt: "2026-09-13T12:00:00.000Z" });
  const refreshed = await previewOutputStock(f.ctx, input);
  expect(refreshed.blockingMessage).toBeNull();
  await expect(correctOutputStockEntry(f.ctx, { ...input, reason: "Wrong reading", idempotencyKey: randomUUID(),
    basisFingerprint: refreshed.basisFingerprint, expectedProductVersions: refreshed.expectedProductVersions })).resolves.toBeDefined();
});

it("corrects a latest delivery wet mass and keeps its row and stock movement in agreement", async () => {
  const f = await fixture();
  const delivery = await postDelivery(f, 100);
  const saved = await updateDelivery(f.ctx, delivery.id, { vehicleId: f.vehicle.id, expectedVersion: delivery.version, lines: [{ ...savedLineInput(delivery.lines[0]), deliveredWetMassKg: 40 }] });
  expect(saved).toMatchObject({ lines: [{ deliveredWetMassKg: 40, massDryKg: 40 }], deliveryDate: delivery.deliveryDate,
    savedProducts: [expect.objectContaining({ id: f.product!.id })] });
  const history = await getOutputStockHistory(f.ctx, f.bin.id);
  expect(history.filter(e => e.deliveryId === delivery.id)).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: "reversal" }),
    expect.objectContaining({ kind: "replacement", wetMassKg: 40, afterDryKg: 960, editLockedReason: null }),
  ]));
});

it("refuses delivery mass changes after a newer movement but allows transport edits", async () => {
  const f = await fixture();
  const delivery = await postDelivery(f, 100);
  await postMeasurement(f, { kind: "loss", wetMassKg: 10 });
  await expect(updateDelivery(f.ctx, delivery.id, { vehicleId: f.vehicle.id, expectedVersion: delivery.version, lines: [{ ...savedLineInput(delivery.lines[0]), deliveredWetMassKg: 40 }] })).rejects.toMatchObject({
    code: "certification_locked", conflict: { entity: "storageLocation", id: f.bin.id },
  });
  expect(await updateDelivery(f.ctx, delivery.id, { vehicleId: f.vehicle.id, expectedVersion: delivery.version, distanceNote: "Route note" })).toMatchObject({ lines: [{ deliveredWetMassKg: 100 }] });
});

it("corrects the delivery's split-bin draw and per-sub-bin moisture and can edit the latest replacement again", async () => {
  const f = await fixture();
  const other = await postProduct(f, { massKg: 100 });
  const delivery = await createDelivery(f.ctx, { ...await deliveryInput(f, 100), lines: [{ ...(await deliveryInput(f, 100)).lines[0], sources: [{ layerId: f.product!.id, moisturePercent: 20 }] }] });
  const saved = await updateDelivery(f.ctx, delivery.id, { vehicleId: f.vehicle.id, expectedVersion: delivery.version, lines: [{ ...savedLineInput(delivery.lines[0]), deliveredWetMassKg: 50, sources: [{ layerId: other.id, moisturePercent: 40 }] }] });
  expect(saved).toMatchObject({ lines: [{ deliveredWetMassKg: 50, moistureContentPercent: 40, massDryKg: 30 }] });
  const current = (await getOutputStockHistory(f.ctx, f.bin.id)).find(e => e.kind === "replacement")!;
  expect(current).toMatchObject({ afterDryKg: 1070, sources: [{ layerId: other.id, moisturePercent: 40 }] });
  expect(current.allocations).toMatchObject([{ layerId: other.id, dryMassKg: 30 }]);
  const again = await updateDelivery(f.ctx, saved.id, { vehicleId: f.vehicle.id, expectedVersion: saved.version, lines: [{ ...savedLineInput(saved.lines[0]), correctsMovementId: current.id, deliveredWetMassKg: 25, sources: [{ layerId: other.id, moisturePercent: 20 }] }] });
  expect(again).toMatchObject({ lines: [{ deliveredWetMassKg: 25, moistureContentPercent: 20, massDryKg: 20 }] });
});

it("keeps a loss editable after a newer intake, including a backdated placement", async () => {
  const f = await fixture();
  const original = await postMeasurement(f, { kind: "loss", wetMassKg: 100 });
  const input = { facilityId: f.facility.id, storageLocationId: f.bin.id, occurredAt: STOCK_TIME, kind: "loss" as const,
    wetMassKg: 40, moisturePercent: 0, correctsMovementId: original.movementId };
  await postProduct(f, { massKg: 100, placedAt: "2026-09-11T12:00:00.000Z" });
  expect((await getOutputStockHistory(f.ctx, f.bin.id)).find(e => e.id === original.movementId)?.editLockedReason).toBeNull();
  const preview = await previewOutputStock(f.ctx, input);
  await expect(correctOutputStockEntry(f.ctx, { ...input, reason: "Wrong reading", idempotencyKey: randomUUID(),
    basisFingerprint: preview.basisFingerprint, expectedProductVersions: preview.expectedProductVersions })).resolves.toBeDefined();
});

it('locks a loss after a product draws from the same source bin', async () => {
  const f = await fixture();
  const loss = await postMeasurement(f, { storageLocationId: f.source.id, kind: 'loss', wetMassKg: 10, occurredAt: '2026-09-13T12:00:00.000Z' });
  await postProduct(f, { massKg: 100, placedAt: STOCK_TIME });
  const history = await getOutputStockHistory(f.ctx, f.source.id);
  expect(history.find(entry => entry.id === loss.movementId)?.editLockedReason).toContain('later');
});
it('keeps history readable when an archived intake cannot be projected', async () => {
  const f = await fixture();
  const loss = await postMeasurement(f, { storageLocationId: f.source.id, kind: 'loss', wetMassKg: 10 });
  await db.update(productionRuns).set({ biocharDryMassKg: null, archivedAt: new Date() }).where(eq(productionRuns.biocharStorageLocationId, f.source.id));
  const history = await getOutputStockHistory(f.ctx, f.source.id);
  expect(history.find(entry => entry.id === loss.movementId)?.editLockedReason).toContain('cannot be verified');
});

it.each(['loss', 'count'] as const)('reports a run In use when only a stock %s consumes it', async kind => {
  const f = await postedStockFixture({ stockKg: 0 }); fixtures.push(f);
  expect((await db.transaction(tx => getRecordLock(f.ctx, tx, { entityType: 'productionRun', entityId: f.runs[0].id }))).level).toBe('open');
  await postMeasurement(f, { storageLocationId: f.source.id, kind, wetMassKg: kind === 'loss' ? 10 : 1400 });
  const lock = await db.transaction(tx => getRecordLock(f.ctx, tx, { entityType: 'productionRun', entityId: f.runs[0].id }));
  expect(lock.level).toBe('inUse');
  expect(lock.heldBy).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'stockEntry' })]));
});
