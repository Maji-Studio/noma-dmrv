import { updateApplication } from "@/lib/operations/applications";
import { listCreditBatchActivity } from "@/data-access/credit-batch-activity";
import { getCreditBatchChainGeoData } from "@/data-access/chain-of-custody-batch";
import { getChainOfCustodyGeoData } from "@/data-access/chain-of-custody-geo";
import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { afterEach, beforeEach, expect, it } from "vitest";
import { db } from "@/db";
import { activityEvents, applicationOutputAllocations, binMovements, creditBatches, creditBatchProductionRuns, feedstocks, productionProcesses, customerLocations, deliveries, deliveryLines, documents, transportLegs, orders, outputStockAllocations, storageLocations } from "@/db/schema";
import { getStorageBinLockViews } from "@/data-access/record-lock-views";
import { getDeliveryStats } from "@/data-access/delivery-stats";
import { findApiDeliveryApplicationBalance } from "@/data-access/api-delivery-application-balance";
import { createDeliveryInTransaction } from "@/data-access/delivery-output-writes";
import { getRecordUsedByChain } from "@/data-access/record-used-by-chain";
import { certifyOutputLineage, cleanupCertifiedOutputLineage } from "./helpers/certified-output-lineage";
import { deleteDelivery } from "@/data-access/delivery-delete";
import { deriveDeliveryOrderAvailableKg } from "@/data-access/delivery-order-balance";
import { listApiOutputStockMovements } from "@/data-access/api-output-stock-movements";
import { getOutputSubBins } from "@/data-access/output-sub-bins";
import { getOutputStockHistory } from "@/data-access/output-stock-history";
import { previewOutputStock } from "@/data-access/output-stock-operations";
import { getOrdersForSelect } from "@/data-access/orders";
import { getOutputBinAllLayersDryKg } from "@/data-access/output-stock";
import { recordDeliveryForUi, updateDelivery } from "@/lib/operations/deliveries";
import { runOperationInProcess } from "@/lib/operations/runner";
import { recordDeliveryInput } from "@/schemas/delivery-input";
import { createTestApplication } from "./helpers/application-writers";
import { cleanupPostedStock, postedStockFixture, postProduct, STOCK_TIME } from "./helpers/posted-output-stock-fixture";

let f: Awaited<ReturnType<typeof postedStockFixture>>;
beforeEach(async () => { f = await postedStockFixture({ stockKg: 100 }); });
afterEach(async () => { await cleanupPostedStock(f); });

async function anotherOrder(customerLocationId = f.location.id) {
  const [order] = await db.insert(orders).values({ ...f.order, id: randomUUID(), code: `E2E-OR-${randomUUID()}`, customerLocationId }).returning();
  return order;
}

async function batchForRun(runId: string) {
  const organizationId = f.ctx.organizationId;
  const [intake] = await db.select({ feedstockTypeId: feedstocks.feedstockTypeId }).from(feedstocks)
    .where(eq(feedstocks.organizationId, organizationId));
  const processFacts = { organizationId, facilityId: f.facility.id, feedstockTypeId: intake.feedstockTypeId };
  const [process] = await db.insert(productionProcesses).values(processFacts).returning();
  const [batch] = await db.insert(creditBatches).values({ ...processFacts, productionProcessId: process.id,
    code: `E2E-CB-${randomUUID()}`, startDate: "2026-09-01", endDate: "2026-09-30", certifier: "isometric" }).returning();
  await db.insert(creditBatchProductionRuns).values({ organizationId, creditBatchId: batch.id, productionRunId: runId });
  return batch;
}

async function anotherBin(runId?: string) {
  const [bin] = await db.insert(storageLocations).values({ organizationId: f.ctx.organizationId, facilityId: f.facility.id,
    code: `E2E-BIN-${randomUUID()}`, name: "Second trip bin", type: "product_bin", formulationId: f.pure.id }).returning();
  await postProduct(f, { massKg: 70, storageLocationId: bin.id, ...(runId ? { sources: [{ layerId: runId, moisturePercent: 0 }] } : {}) });
  return bin;
}

function line(orderId: string, storageLocationId: string, deliveredWetMassKg: number) {
  return { orderId, storageLocationId, deliveredWetMassKg, moisturePercent: 0 };
}

function input(lines: ReturnType<typeof line>[]) {
  return { vehicleId: f.vehicle.id, customerLocationId: f.location.id, deliveredAt: STOCK_TIME, lines };
}

async function post(lines: ReturnType<typeof line>[]) {
  return (await runOperationInProcess(recordDeliveryForUi, f.ctx, input(lines))).delivery;
}

const remaining = (order: typeof f.order) => deriveDeliveryOrderAvailableKg(f.ctx, db, { orderId: order.id, orderQuantityKg: order.quantityKg });
const stock = (binId: string) => getOutputBinAllLayersDryKg(f.ctx, binId);
const journal = () => db.select().from(binMovements).where(eq(binMovements.organizationId, f.ctx.organizationId)).orderBy(binMovements.postingSequence);

it("posts each order from its own bin and reverses both withdrawals on deletion", async () => {
  const second = await anotherOrder();
  const bin = await anotherBin();
  const trip = await post([line(f.order.id, f.bin.id, 20), line(second.id, bin.id, 30)]);
  expect(trip.lines).toMatchObject([
    { position: 0, orderId: f.order.id, storageLocationId: f.bin.id, massDryKg: 20 },
    { position: 1, orderId: second.id, storageLocationId: bin.id, massDryKg: 30 },
  ]);
  const draws = await db.select().from(outputStockAllocations).where(inArray(outputStockAllocations.deliveryLineId, trip.lines.map(l => l.id)));
  expect(new Set(draws.map(d => d.movementId)).size).toBe(2);
  expect(await Promise.all([remaining(f.order), remaining(second)])).toEqual([980, 970]);
  expect(await Promise.all([stock(f.bin.id), stock(bin.id)])).toEqual([80, 40]);
  await deleteDelivery(f.ctx, trip.id, trip.version);
  expect(await Promise.all([stock(f.bin.id), stock(bin.id)])).toEqual([100, 70]);
  const reversals = (await journal()).filter(m => m.outputKind === "reversal").map(m => m.correctsMovementId);
  for (const draw of draws) expect(reversals).toContain(draw.movementId);
  expect(await db.select().from(deliveryLines).where(eq(deliveryLines.deliveryId, trip.id))).toEqual([]);
});

it("refuses the second draw when both lines together exhaust a shared bin and rolls back the first", async () => {
  const second = await anotherOrder();
  const before = await journal();
  await expect(post([line(f.order.id, f.bin.id, 60), line(second.id, f.bin.id, 41)])).rejects.toMatchObject({
    issues: [{ path: ["lines", 1, "deliveredWetMassKg"] }],
  });
  expect(await journal()).toEqual(before);
  expect(await stock(f.bin.id)).toBe(100);
  expect(await remaining(f.order)).toBe(1000);
});

it("enforces one destination and distinct orders at the write boundary and in the database", async () => {
  const [site] = await db.insert(customerLocations).values({ ...f.location, id: randomUUID(), name: "Other destination" }).returning();
  const other = await anotherOrder(site.id);
  const first = line(f.order.id, f.bin.id, 10);
  const duplicate = recordDeliveryInput.safeParse(input([first, first]));
  expect(duplicate.success).toBe(false);
  if (!duplicate.success) expect(duplicate.error.issues).toContainEqual(expect.objectContaining({ path: ["lines"], message: "Choose each order once." }));
  await expect(post([first, line(other.id, f.bin.id, 10)])).rejects.toMatchObject({
    issues: [{ path: ["lines", 1, "orderId"], message: `${other.code} goes to another customer location.` }],
  });
  const trip = await post([first]);
  const extra = { ...trip.lines[0], id: randomUUID(), position: 1 };
  await expect(db.insert(deliveryLines).values({ ...extra, orderId: other.id })).rejects.toMatchObject({
    cause: { code: "23503", constraint: "delivery_lines_order_location_org_fk" },
  });
  await expect(db.insert(deliveryLines).values(extra)).rejects.toMatchObject({
    cause: { code: "23505", constraint: "delivery_lines_delivery_order_unique" },
  });
  await expect(updateDelivery(f.ctx, trip.id, { expectedVersion: trip.version, customerLocationId: site.id })).rejects.toMatchObject({
    issues: [{ path: ["customerLocationId"] }],
  });
});

it("sums an order across active delivered trips and excludes archived deliveries", async () => {
  const first = await post([line(f.order.id, f.bin.id, 20)]);
  await post([line(f.order.id, f.bin.id, 30)]);
  expect(await remaining(f.order)).toBe(950);
  await db.update(deliveries).set({ archivedAt: new Date() }).where(eq(deliveries.id, first.id));
  expect(await remaining(f.order)).toBe(970);
});

it.each([false, true])("accepts an isolated correction preview with another bin present: %s", async otherBin => {
  const draws = [line(f.order.id, f.bin.id, 20)];
  if (otherBin) draws.push(line((await anotherOrder()).id, (await anotherBin()).id, 30));
  const trip = await post(draws);
  const saved = draws.map((draw, i) => ({ ...draw, id: trip.lines[i].id }));
  const movement = (await getOutputStockHistory(f.ctx, f.bin.id)).find(row => row.deliveryLineId === saved[0].id)!;
  const correction = { ...saved[0], deliveredWetMassKg: 25, correctsMovementId: movement.id };
  const preview = await previewOutputStock(f.ctx, { ...correction, kind: "delivery", wetMassKg: 25,
    facilityId: f.facility.id, occurredAt: STOCK_TIME }, [correction], 0);
  expect(preview.blockingMessage).toBeNull();
  const edited = await updateDelivery(f.ctx, trip.id, { expectedVersion: trip.version,
    lines: [{ ...correction, basisFingerprint: preview.basisFingerprint }, ...saved.slice(1)] });
  expect(edited.lines.map(row => row.deliveredWetMassKg)).toEqual(otherBin ? [25, 30] : [25]);
});

it("adds, reorders, corrects and removes lines without rewriting the other withdrawal", async () => {
  const second = await anotherOrder();
  const bin = await anotherBin();
  const first = line(f.order.id, f.bin.id, 20);
  const added = line(second.id, bin.id, 30);
  const trip = await post([first]);
  const keep = { ...first, id: trip.lines[0].id };
  const both = await updateDelivery(f.ctx, trip.id, { expectedVersion: trip.version, lines: [keep, added] });
  const keepSecond = { ...added, id: both.lines[1].id };
  const before = await journal();
  const reordered = await updateDelivery(f.ctx, trip.id, { expectedVersion: both.version, lines: [keepSecond, keep] });
  expect(reordered.lines.map(l => [l.id, l.position])).toEqual([[keepSecond.id, 0], [keep.id, 1]]);
  expect(await journal()).toEqual(before);
  const edited = await updateDelivery(f.ctx, trip.id, { expectedVersion: reordered.version, lines: [keepSecond, { ...keep, deliveredWetMassKg: 25 }] });
  expect(edited.lines.map(l => l.massDryKg)).toEqual([30, 25]);
  const corrections = (await journal()).slice(before.length);
  expect(corrections.length).toBeGreaterThan(0);
  expect(corrections.every(m => m.storageLocationId === f.bin.id)).toBe(true);
  const reduced = await updateDelivery(f.ctx, trip.id, { expectedVersion: edited.version, lines: [{ ...keep, deliveredWetMassKg: 25 }] });
  const history = await listApiOutputStockMovements(f.ctx, { storageLocationId: bin.id }, 10);
  expect(history.filter(row => row.deliveryLineId === keepSecond.id).map(row => [row.kind, row.deliveryId]))
    .toEqual([["reversal", trip.id], ["delivery", trip.id]]);
  expect(reduced.lines.map(l => l.id)).toEqual([keep.id]);
  expect(await Promise.all([stock(bin.id), stock(f.bin.id)])).toEqual([70, 75]);
  await expect(updateDelivery(f.ctx, trip.id, { expectedVersion: reduced.version, lines: [] })).rejects.toThrow();
  expect(await stock(f.bin.id)).toBe(75);
});

it("charges an application only to its selected line and preserves every withdrawal on an in-use refusal", async () => {
  const second = await anotherOrder();
  const first = line(f.order.id, f.bin.id, 20);
  const trip = await post([first, line(second.id, f.bin.id, 30)]);
  await createTestApplication(f.ctx, { deliveryLineId: trip.lines[1].id, code: `E2E-AP-${f.tag}`, applicationDate: new Date("2026-09-15"),
    appliedWetMassKg: 7, fieldSizeHa: 1 });
  const balance = await findApiDeliveryApplicationBalance(f.ctx, { id: trip.id });
  expect(balance.lines).toMatchObject([
    { deliveryLineId: trip.lines[0].id, remainingWetMassKg: 20, remainingDryMassKg: 20, appliedWetMassKg: 0 },
    { deliveryLineId: trip.lines[1].id, remainingWetMassKg: 23, remainingDryMassKg: 23, appliedWetMassKg: 7 },
  ]);
  const before = await journal();
  await expect(updateDelivery(f.ctx, trip.id, { expectedVersion: trip.version, lines: [{ ...first, id: trip.lines[0].id }] })).rejects.toMatchObject({
    message: expect.stringContaining(`E2E-AP-${f.tag} uses ${second.code} on this delivery.`),
    issues: [{ path: ["lines", 1], meta: { reason: "in_use" } }],
  });
  expect(await journal()).toEqual(before);
  expect(await findApiDeliveryApplicationBalance(f.ctx, { id: trip.id })).toEqual(balance);
});

it("releases stock before adding an earlier displayed line from the same bin", async () => {
  const second = await anotherOrder();
  const original = line(f.order.id, f.bin.id, 60);
  const trip = await post([original]);
  const edited = await updateDelivery(f.ctx, trip.id, { expectedVersion: trip.version, lines: [
    line(second.id, f.bin.id, 50), { ...original, id: trip.lines[0].id, deliveredWetMassKg: 50 },
  ] });
  expect(edited.lines).toMatchObject([
    { position: 0, orderId: second.id, deliveredWetMassKg: 50 },
    { position: 1, id: trip.lines[0].id, deliveredWetMassKg: 50 },
  ]);
  expect(await stock(f.bin.id)).toBe(0);
});

it("restores both wet mass and solids from sibling draws in the sub-bin picker", async () => {
  await db.update(storageLocations).set({ stockMode: "split" }).where(and(
    eq(storageLocations.organizationId, f.ctx.organizationId), eq(storageLocations.id, f.bin.id)));
  const picker = { facilityId: f.facility.id, storageLocationId: f.bin.id, occurredAt: STOCK_TIME };
  const before = await getOutputSubBins(f.ctx, picker);
  const trip = await post([line(f.order.id, f.bin.id, 20), line((await anotherOrder()).id, f.bin.id, 30)]);
  const movement = (await getOutputStockHistory(f.ctx, f.bin.id)).find(row => row.deliveryLineId === trip.lines[0].id)!;
  const restored = await getOutputSubBins(f.ctx, { ...picker, kind: "delivery", correctsMovementId: movement.id });
  const amounts = (view: typeof before) => view.subBins.map(({ solidsKg, wetEstimateKg, moisturePercent }) =>
    ({ solidsKg, wetEstimateKg, moisturePercent }));
  expect(amounts(restored)).toEqual(amounts(before));
  const preview = await previewOutputStock(f.ctx, { ...picker, kind: "delivery", correctsMovementId: movement.id,
    wetMassKg: 25, moisturePercent: 0 });
  expect(preview.blockingMessage).toBeNull();
  expect(restored.subBins[0]).toMatchObject({ wetEstimateKg: preview.beforeEstimatedWetKg, solidsKg: preview.beforeSolidsKg });
});

it("opens a shared-bin delivery and reposts its two draws in list order with new FIFO shares", async () => {
  const nextProduct = await postProduct(f, { massKg: 50, placedAt: "2026-09-13T12:00:00Z" });
  const second = await anotherOrder();
  const first = line(f.order.id, f.bin.id, 40);
  const sibling = line(second.id, f.bin.id, 40);
  const trip = await post([first, sibling]);
  const ids = trip.lines.map(saved => saved.id);
  const history = await getOutputStockHistory(f.ctx, f.bin.id);
  const draws = ids.map(id => history.find(entry => entry.kind === "delivery" && entry.deliveryLineId === id)!);
  expect(draws.map(entry => entry.editLockedReason)).toEqual([null, null]);
  const preview = await previewOutputStock(f.ctx, { ...first, wetMassKg: 80, occurredAt: STOCK_TIME, facilityId: f.facility.id,
    kind: "delivery", correctsMovementId: draws[0].id });
  expect(preview.blockingMessage).toBeNull();
  const before = await journal();
  const key = randomUUID();
  const edited = await updateDelivery(f.ctx, trip.id, { expectedVersion: trip.version, idempotencyKey: key, lines: [
    { ...first, id: ids[0], deliveredWetMassKg: 80, correctsMovementId: draws[0].id, basisFingerprint: preview.basisFingerprint },
    { ...sibling, id: ids[1] },
  ] });
  expect(edited.lines.map(saved => [saved.id, saved.massDryKg])).toEqual([[ids[0], 80], [ids[1], 40]]);
  const changes = (await journal()).slice(before.length);
  expect(changes.map(m => [m.outputKind, m.correctsMovementId])).toEqual([
    ["reversal", draws[1].id], ["reversal", draws[0].id], ["delivery", null], ["delivery", null],
  ]);
  expect(changes.slice(2).map(m => m.idempotencyKey)).toEqual(ids.map(id => key + ":line:" + id));
  const allocations = await db.select().from(outputStockAllocations).where(and(
    eq(outputStockAllocations.organizationId, f.ctx.organizationId), inArray(outputStockAllocations.movementId, changes.slice(2).map(m => m.id))));
  expect(preview.allocations.map(a => [a.layerId, a.dryMassKg, a.wetMassKg]).sort()).toEqual(
    allocations.filter(a => a.deliveryLineId === ids[0]).map(a => [a.biocharProductId, Number(a.dryMassKg), Number(a.wetMassKg)]).sort());
  expect(allocations.map(a => [a.deliveryLineId, a.biocharProductId, Number(a.dryMassKg)]).sort()).toEqual([
    [ids[0], f.product!.id, 80], [ids[1], f.product!.id, 20], [ids[1], nextProduct.id, 20],
  ].sort());
  expect(await stock(f.bin.id)).toBe(30);
});

it("keeps a later delivery as the shared bin's blocker on open and save", async () => {
  const second = await anotherOrder();
  const inputs = [line(f.order.id, f.bin.id, 20), line(second.id, f.bin.id, 30)];
  const trip = await post(inputs);
  const later = await post([line(f.order.id, f.bin.id, 5)]);
  const before = await journal();
  const history = await getOutputStockHistory(f.ctx, f.bin.id);
  const reason = "Correction blocked by a later delivery: Delivery " + later.code;
  expect(history.find(e => e.deliveryLineId === trip.lines[0].id && e.kind === "delivery")?.editLockedReason).toContain(reason);
  await expect(updateDelivery(f.ctx, trip.id, { expectedVersion: trip.version, lines: inputs.map((input, i) => ({
    ...input, id: trip.lines[i].id, deliveredWetMassKg: i === 0 ? 25 : input.deliveredWetMassKg,
  })) })).rejects.toMatchObject({ code: "certification_locked", message: expect.stringContaining(reason) });
  expect(await journal()).toEqual(before);
});

it("protects a sibling's applied draw and leaves the trip's other bin editable", async () => {
  const second = await anotherOrder();
  const third = await anotherOrder();
  const bin = await anotherBin();
  const inputs = [line(f.order.id, f.bin.id, 20), line(second.id, f.bin.id, 30), line(third.id, bin.id, 10)];
  const trip = await post(inputs);
  const saved = inputs.map((input, i) => ({ ...input, id: trip.lines[i].id }));
  await createTestApplication(f.ctx, { deliveryLineId: saved[1].id, code: "E2E-AP-" + f.tag,
    applicationDate: new Date("2026-09-15"), appliedWetMassKg: 7, fieldSizeHa: 1 });
  const frozenAllocations = () => db.select().from(applicationOutputAllocations).where(and(
    eq(applicationOutputAllocations.organizationId, f.ctx.organizationId), eq(applicationOutputAllocations.deliveryLineId, saved[1].id)));
  const frozen = await frozenAllocations();
  expect(frozen.length).toBeGreaterThan(0);
  const before = await journal();
  await expect(updateDelivery(f.ctx, trip.id, { expectedVersion: trip.version, lines: [
    { ...saved[0], deliveredWetMassKg: 25 }, saved[1], saved[2],
  ] })).rejects.toMatchObject({ code: "certification_locked",
    message: `Changing ${f.order.code} re-draws bin ${f.bin.code} in order. This bin also supplies ${second.code}. E2E-AP-${f.tag} uses ${second.code}. Delete it first or leave ${f.order.code} unchanged.`,
    issues: [{ path: ["lines", 1], meta: { reason: "in_use" } }] });
  expect(await journal()).toEqual(before);
  const edited = await updateDelivery(f.ctx, trip.id, { expectedVersion: trip.version, lines: [
    saved[0], saved[1], { ...saved[2], deliveredWetMassKg: 15 },
  ] });
  expect(edited.lines.map(l => l.massDryKg)).toEqual([20, 30, 15]);
  expect(await frozenAllocations()).toEqual(frozen);
  expect((await journal()).filter(m => m.storageLocationId === f.bin.id)).toEqual(before.filter(m => m.storageLocationId === f.bin.id));
  expect(await Promise.all([stock(f.bin.id), stock(bin.id)])).toEqual([50, 55]);
});

it("allows trip metadata edits after bin archive and refuses to restore its removed draw", async () => {
  const second = await anotherOrder();
  const bin = await anotherBin();
  const retained = line(second.id, bin.id, 10);
  const trip = await post([line(f.order.id, f.bin.id, 100), retained]);
  await db.update(storageLocations).set({ archivedAt: new Date() }).where(eq(storageLocations.id, f.bin.id));
  const before = await journal();
  const edited = await updateDelivery(f.ctx, trip.id, { expectedVersion: trip.version, distanceNote: "Verified distance" });
  await expect(updateDelivery(f.ctx, trip.id, { expectedVersion: edited.version, lines: [{ ...retained, id: trip.lines[1].id }] }))
    .rejects.toMatchObject({ code: "not_found", issues: [{ path: ["lines", 0, "storageLocationId"] }] });
  expect(await journal()).toEqual(before);
  expect(await db.select().from(deliveryLines).where(eq(deliveryLines.deliveryId, trip.id)).orderBy(deliveryLines.position)).toEqual(trip.lines);
});

it("appends a withdrawal from remaining stock while preserving an applied sibling's shares", async () => {
  const second = await anotherOrder();
  const first = line(f.order.id, f.bin.id, 20);
  const trip = await post([first]);
  const saved = trip.lines[0];
  await createTestApplication(f.ctx, { deliveryLineId: saved.id, code: "E2E-AP-" + f.tag,
    applicationDate: new Date("2026-09-15"), appliedWetMassKg: 7, fieldSizeHa: 1 });
  const shares = () => db.select().from(applicationOutputAllocations).where(eq(applicationOutputAllocations.deliveryLineId, saved.id));
  const frozen = await shares();
  expect(frozen.length).toBeGreaterThan(0);
  const before = await journal();
  const updated = await updateDelivery(f.ctx, trip.id, { expectedVersion: trip.version,
    lines: [{ ...first, id: saved.id }, line(second.id, f.bin.id, 30)] });
  expect(updated.lines[0]).toEqual(saved);
  expect(await shares()).toEqual(frozen);
  expect((await journal()).slice(before.length).map(row => row.outputKind)).toEqual(["delivery"]);
  expect(await stock(f.bin.id)).toBe(50);
});

it("reports the Sent refusal before the removed line's application dependency", async () => {
  const second = await anotherOrder();
  try {
    await certifyOutputLineage(f, { submitted: true, runId: f.runs[0].id, productId: f.product!.id,
      additionalLines: [{ orderId: second.id, storageLocationId: f.bin.id, deliveredWetMassKg: 10, massDryKg: 10 }] });
    const [trip] = await db.select().from(deliveries).where(eq(deliveries.organizationId, f.ctx.organizationId));
    const [retained] = await db.select().from(deliveryLines).where(eq(deliveryLines.orderId, second.id));
    const before = await journal();
    const update = updateDelivery(f.ctx, trip.id, { expectedVersion: trip.version, lines: [
      { ...line(second.id, f.bin.id, 10), id: retained.id },
    ] });
    await expect(update).rejects.toMatchObject({ code: "certification_locked", message: expect.stringContaining("certification submission") });
    await expect(update.catch(error => error.issues)).resolves.not.toContainEqual(expect.objectContaining({ meta: { reason: "in_use" } }));
    expect(await journal()).toEqual(before);
  } finally {
    await cleanupCertifiedOutputLineage(f.ctx.organizationId);
  }
});

it.each([1, 2])("replays the original %i-line create after lines and trip metadata change", async count => {
  const second = await anotherOrder();
  const third = await anotherOrder();
  const bin = await anotherBin();
  const first = line(f.order.id, f.bin.id, 20);
  const original = [first, line(second.id, bin.id, 30)].slice(0, count);
  const request = { ...input(original), idempotencyKey: randomUUID() };
  const create = () => db.transaction(tx => createDeliveryInTransaction(f.ctx, tx, request));
  const result = await create();
  await updateDelivery(f.ctx, result.delivery.id, { expectedVersion: result.delivery.version, distanceNote: "Edited trip",
    lines: [{ ...first, deliveredWetMassKg: 15, id: result.delivery.lines[0].id }, line(third.id, bin.id, 10)] });
  const before = await journal();
  expect(await create()).toEqual({ ...result, delivery: { ...result.delivery, savedProducts: [] } });
  await expect(db.transaction(tx => createDeliveryInTransaction(f.ctx, tx, { ...request, distanceNote: "Different request" })))
    .rejects.toMatchObject({ code: "conflict" });
  expect(await journal()).toEqual(before);
});

it("expands only reached material lines and expands both lines from the trip root", async () => {
  const second = await anotherOrder();
  const bin = await anotherBin();
  const trip = await post([line(f.order.id, f.bin.id, 20), line(second.id, bin.id, 30)]);
  const applied = await createTestApplication(f.ctx, { deliveryLineId: trip.lines[1].id, code: "E2E-AP-" + f.tag,
    applicationDate: new Date("2026-09-15"), appliedWetMassKg: 7, fieldSizeHa: 1 });
  const productChain = await getRecordUsedByChain(f.ctx, "biocharProduct", f.product!.id);
  expect(productChain!.downstream.map(node => node.id)).toContain(trip.id);
  expect(productChain!.downstream.map(node => node.id)).not.toContain(applied.id);
  const tripChain = await getRecordUsedByChain(f.ctx, "delivery", trip.id);
  expect(tripChain!.downstream.map(node => node.id)).toContain(applied.id);
});

it("points an isolated correction's balance refusal at its requested position", async () => {
  const second = await anotherOrder();
  const bin = await anotherBin();
  const first = line(f.order.id, f.bin.id, 20);
  const other = line(second.id, bin.id, 10);
  await db.update(orders).set({ quantityKg: 25 }).where(eq(orders.id, f.order.id));
  const trip = await post([first, other]);
  const before = await journal();
  await expect(updateDelivery(f.ctx, trip.id, { expectedVersion: trip.version, lines: [
    { ...other, id: trip.lines[1].id }, { ...first, id: trip.lines[0].id, deliveredWetMassKg: 30 },
  ] })).rejects.toMatchObject({ code: "conflict", issues: [{ path: ["lines", 1, "deliveredWetMassKg"],
    meta: { measure: "order_remaining_wet", availableWetKg: 25, requestedWetKg: 30 } }] });
  expect(await journal()).toEqual(before);
});

it("preserves the derived product leg and its evidence across a same-bin mass correction", async () => {
  const second = await anotherOrder();
  const inputs = [line(f.order.id, f.bin.id, 20), line(second.id, f.bin.id, 30)];
  const { delivery } = await runOperationInProcess(recordDeliveryForUi, f.ctx, {
    ...input(inputs), distanceKmOverride: 25, distanceSource: "manual",
  });
  const legFilter = and(eq(transportLegs.organizationId, f.ctx.organizationId),
    eq(transportLegs.entityId, f.product!.id), eq(transportLegs.isDerived, true));
  const [leg] = await db.select().from(transportLegs).where(legFilter);
  const [document] = await db.insert(documents).values({ organizationId: f.ctx.organizationId,
    entityType: "transport_leg", entityId: leg.id, documentType: "pdf", fileName: "journey.pdf",
    fileUrl: "https://example.test/journey.pdf" }).returning();
  const evidence = and(eq(documents.organizationId, f.ctx.organizationId), eq(documents.id, document.id));
  try {
    await updateDelivery(f.ctx, delivery.id, { expectedVersion: delivery.version,
      lines: inputs.map((draw, i) => ({ ...draw, id: delivery.lines[i].id, deliveredWetMassKg: i === 0 ? 25 : draw.deliveredWetMassKg })) });
    expect(await db.select().from(transportLegs).where(legFilter)).toMatchObject([{ id: leg.id, loadMassKg: 55 }]);
    expect(await db.select().from(documents).where(evidence)).toEqual([document]);
    const [activity] = await db.select().from(activityEvents).where(and(eq(activityEvents.organizationId, f.ctx.organizationId),
      eq(activityEvents.entityType, "delivery"), eq(activityEvents.entityId, delivery.id), eq(activityEvents.action, "updated")));
    expect(activity.changes).toEqual({ [`line.${f.order.code}.deliveredWetMassKg`]: { from: 20, to: 25 } });
  } finally {
    await db.delete(documents).where(evidence);
  }
});

it("validates two appended draws against the initial stock basis of their shared bin", async () => {
  const first = line(f.order.id, f.bin.id, 10);
  const trip = await post([first]);
  const second = await anotherOrder();
  const third = await anotherOrder();
  const { basisFingerprint } = await previewOutputStock(f.ctx, { storageLocationId: f.bin.id, facilityId: f.facility.id,
    kind: "delivery", occurredAt: STOCK_TIME, wetMassKg: 20, moisturePercent: 0 });
  const saved = await updateDelivery(f.ctx, trip.id, { expectedVersion: trip.version,
    lines: [{ ...first, id: trip.lines[0].id }, ...[second, third].map(order => ({ ...line(order.id, f.bin.id, 20), basisFingerprint }))] });
  expect(saved.lines.map(draw => draw.deliveredWetMassKg)).toEqual([10, 20, 20]);
  expect(await stock(f.bin.id)).toBe(50);
});

it("maps both orders carrying a batch before either has an application", async () => {
  const second = await anotherOrder();
  await post([line(f.order.id, f.bin.id, 20), line(second.id, f.bin.id, 30)]);
  try {
    const batch = await batchForRun(f.runs[0].id);
    const geo = await getCreditBatchChainGeoData(f.ctx, batch.id);
    expect(geo.nodes.filter(node => node.kind === "order").map(node => node.entityId).sort()).toEqual([f.order.id, second.id].sort());
  } finally {
    await cleanupCertifiedOutputLineage(f.ctx.organizationId);
  }
});

it("records a combined trip and line correction for both carried batches", async () => {
  const second = await anotherOrder();
  const bin = await anotherBin(f.runs[1].id);
  const draws = [line(f.order.id, f.bin.id, 20), line(second.id, bin.id, 30)];
  const trip = await post(draws);
  try {
    const batches = [await batchForRun(f.runs[0].id), await batchForRun(f.runs[1].id)];
    const code = `E2E-EDIT-${f.tag}`;
    await updateDelivery(f.ctx, trip.id, { code, expectedVersion: trip.version,
      lines: [{ ...draws[0], id: trip.lines[0].id, deliveredWetMassKg: 25 }, { ...draws[1], id: trip.lines[1].id }] });
    const events = await db.select().from(activityEvents).where(and(eq(activityEvents.organizationId, f.ctx.organizationId),
      eq(activityEvents.entityId, trip.id), eq(activityEvents.action, "updated")));
    expect(events.map(e => e.creditBatchId).sort()).toEqual(batches.map(b => b.id).sort());
    for (const batch of batches) {
      const page = await listCreditBatchActivity(f.ctx, batch.id, {}, { action: "updated", entityType: "delivery" });
      expect(page.items.filter(event => event.entityId === trip.id).map(event => event.changes?.code))
        .toEqual([{ from: trip.code, to: code }]);
    }
  } finally {
    await cleanupCertifiedOutputLineage(f.ctx.organizationId);
  }
});

it("counts only the matching order's mass under a credit batch filter", async () => {
  const second = await anotherOrder();
  const bin = await anotherBin(f.runs[1].id);
  const first = line(f.order.id, f.bin.id, 20);
  const trip = await post([first, line(second.id, bin.id, 30)]);
  try {
    await certifyOutputLineage(f, { runId: f.runs[1].id, submitted: false });
    const [membership] = await db.select().from(creditBatchProductionRuns).where(and(
      eq(creditBatchProductionRuns.organizationId, f.ctx.organizationId), eq(creditBatchProductionRuns.productionRunId, f.runs[1].id)));
    expect(await getDeliveryStats(f.ctx, { creditBatchId: membership.creditBatchId })).toEqual({
      totalDeliveries: 1, deliveredCount: 1, totalDeliveredWetMassKg: 30, totalMassDryKg: 30,
    });
    await updateDelivery(f.ctx, trip.id, { expectedVersion: trip.version, lines: [{ ...first, id: trip.lines[0].id }] });
    const events = await db.select().from(activityEvents).where(and(eq(activityEvents.organizationId, f.ctx.organizationId),
      eq(activityEvents.creditBatchId, membership.creditBatchId), eq(activityEvents.entityId, trip.id), eq(activityEvents.action, "updated")));
    expect(events).toHaveLength(1);
    expect(events[0].changes).toHaveProperty([`line.${second.code}.included`], { from: true, to: false });
  } finally {
    await cleanupCertifiedOutputLineage(f.ctx.organizationId);
  }
});

it("preserves a retained unknown reading and requires a measurement for a changed mass", async () => {
  const trip = await post([line(f.order.id, f.bin.id, 20)]);
  const saved = trip.lines[0];
  await db.update(deliveryLines).set({ moistureContentPercent: null }).where(and(
    eq(deliveryLines.organizationId, f.ctx.organizationId), eq(deliveryLines.id, saved.id)));
  const retained = { id: saved.id, orderId: saved.orderId, storageLocationId: saved.storageLocationId, deliveredWetMassKg: 20 };
  await expect(updateDelivery(f.ctx, trip.id, { expectedVersion: trip.version, lines: [{ ...retained, deliveredWetMassKg: 25 }] }))
    .rejects.toMatchObject({ issues: [{ path: ["lines", 0, "moisturePercent"] }] });
  const added = line((await anotherOrder()).id, (await anotherBin()).id, 10);
  const updated = await updateDelivery(f.ctx, trip.id, { expectedVersion: trip.version, lines: [retained, added] });
  expect(updated.lines[0]).toMatchObject({ id: saved.id, moistureContentPercent: null, version: saved.version });
});

it("names the appended withdrawal as the latest record on its bin", async () => {
  const bin = await anotherBin();
  const first = line(f.order.id, f.bin.id, 10);
  const older = await post([first]);
  const newer = await post([line((await anotherOrder()).id, bin.id, 10)]);
  const heldBy = async () => (await getStorageBinLockViews(f.ctx, [bin.id]))[bin.id].heldBy;
  expect(await heldBy()).toMatchObject([{ id: newer.id }]);
  await updateDelivery(f.ctx, older.id, { expectedVersion: older.version, lines: [
    { ...first, id: older.lines[0].id }, line((await anotherOrder()).id, bin.id, 10),
  ] });
  expect(await heldBy()).toMatchObject([{ id: older.id }]);
});

it.each(["edit", "create", "correction"])("previews and commits two new FIFO lines in request order on %s", async mode => {
  const productB = await postProduct(f, { massKg: 100, placedAt: "2026-09-13T12:00:00Z" });
  const draws = [line(f.order.id, f.bin.id, 80), line((await anotherOrder()).id, f.bin.id, 80)];
  const retained = mode === "edit" ? line((await anotherOrder()).id, (await anotherBin()).id, 10) : null;
  const existing = retained ? await post([retained]) : mode === "correction" ? await post([{ ...draws[0], deliveredWetMassKg: 20 }]) : null;
  const movement = mode === "correction" ? (await getOutputStockHistory(f.ctx, f.bin.id)).find(row => row.deliveryLineId === existing!.lines[0].id) : null;
  const requests = draws.map((draw, i) => ({ ...draw,
    ...(movement && i === 0 ? { id: existing!.lines[0].id, correctsMovementId: movement.id } : {}) }));
  const previews = await Promise.all(requests.map((draw, index) => previewOutputStock(f.ctx, { ...draw,
    wetMassKg: draw.deliveredWetMassKg, facilityId: f.facility.id, kind: "delivery", occurredAt: STOCK_TIME }, requests, index)));
  expect(previews.map(p => p.blockingMessage)).toEqual([null, null]);
  expect(previews[1].allocations.map(a => [a.layerId, a.wetMassKg])).toEqual([[f.product!.id, 20], [productB.id, 60]]);
  expect(previews[0].basisFingerprint).not.toBe(previews[1].basisFingerprint);
  const planned = requests.map((draw, i) => ({ ...draw, basisFingerprint: previews[i].basisFingerprint }));
  const saved = existing
    ? await updateDelivery(f.ctx, existing.id, { expectedVersion: existing.version, lines: [...(retained ? [{ ...retained, id: existing.lines[0].id }] : []), ...planned] })
    : await post(planned);
  const movements = await journal();
  for (const [index, draw] of draws.entries()) {
    const id = saved.lines.find(row => row.orderId === draw.orderId)!.id;
    const latest = movements.findLast(row => row.inputSnapshot?.deliveryLineId === id && row.outputKind === "delivery")!;
    const allocations = await db.select().from(outputStockAllocations).where(and(eq(outputStockAllocations.organizationId, f.ctx.organizationId),
      eq(outputStockAllocations.deliveryLineId, id), eq(outputStockAllocations.movementId, latest.id)));
    expect(allocations.map(a => [a.biocharProductId, Number(a.wetMassKg), Number(a.dryMassKg)]).sort())
      .toEqual(previews[index].allocations.map(a => [a.layerId, a.wetMassKg, a.dryMassKg]).sort());
  }
});

it("shows the whole outbound load and each application's own applied share", async () => {
  const { delivery } = await runOperationInProcess(recordDeliveryForUi, f.ctx, { ...input([
    line(f.order.id, f.bin.id, 40), line((await anotherOrder()).id, f.bin.id, 60),
  ]), distanceKmOverride: 25 });
  for (const [index, saved] of delivery.lines.entries()) {
    const appliedWetMassKg = index === 0 ? 10 : 30;
    const app = await createTestApplication(f.ctx, { deliveryLineId: saved.id, code: `E2E-AP-${index}-${f.tag}`,
      applicationDate: new Date("2026-09-15"), appliedWetMassKg, fieldSizeHa: 1 });
    const geo = await getChainOfCustodyGeoData(f.ctx, app.id);
    expect(geo.legs.filter(leg => leg.kind === "outbound")).toMatchObject([{ loadMassKg: 100, appliedWetMassKg }]);
  }
});

it("captures linked order and delivery IDs when an application moves between lines", async () => {
  const from = await post([line(f.order.id, f.bin.id, 20)]);
  const other = await anotherOrder();
  const to = await post([line(other.id, f.bin.id, 20)]);
  const app = await createTestApplication(f.ctx, { deliveryLineId: from.lines[0].id, code: `E2E-AP-${f.tag}`,
    applicationDate: new Date("2026-09-15"), appliedWetMassKg: 7, fieldSizeHa: 1 });
  await runOperationInProcess(updateApplication, f.ctx, { applicationId: app.id, expectedVersion: app.version, deliveryLineId: to.lines[0].id });
  const [event] = await db.select().from(activityEvents).where(and(eq(activityEvents.organizationId, f.ctx.organizationId),
    eq(activityEvents.entityId, app.id), eq(activityEvents.action, "updated")));
  expect(event.changes).toMatchObject({ deliveryId: { from: from.id, to: to.id }, orderId: { from: f.order.id, to: other.id } });
  expect(event.changedFields).not.toContain("deliverySource");
});

it("previews two changed saved siblings on one bin with every line, its place and the first saved draw, as the save plans them", async () => {
  const nextProduct = await postProduct(f, { massKg: 50, placedAt: "2026-09-13T12:00:00Z" });
  const second = await anotherOrder();
  const first = line(f.order.id, f.bin.id, 40);
  const sibling = line(second.id, f.bin.id, 40);
  const trip = await post([first, sibling]);
  const ids = trip.lines.map(saved => saved.id);
  const history = await getOutputStockHistory(f.ctx, f.bin.id);
  const draws = ids.map(id => history.find(entry => entry.kind === "delivery" && entry.deliveryLineId === id)!);
  // Both masses change in one submit: the save reverses both draws and posts both again in list order.
  const requested = [
    { ...first, id: ids[0], deliveredWetMassKg: 30, correctsMovementId: draws[0].id },
    { ...sibling, id: ids[1], deliveredWetMassKg: 90, correctsMovementId: draws[1].id },
  ];
  const previews = await Promise.all(requested.map((draw, index) => previewOutputStock(f.ctx, { ...draw, wetMassKg: draw.deliveredWetMassKg,
    facilityId: f.facility.id, kind: "delivery", occurredAt: STOCK_TIME }, requested, index, draws[0].id)));
  expect(previews.map(p => p.blockingMessage)).toEqual([null, null]);
  // The second plans after the first: the oldest product keeps 70 kg, and the rest comes from the next one.
  expect(previews[1].allocations.map(a => [a.layerId, a.wetMassKg])).toEqual([[f.product!.id, 70], [nextProduct.id, 20]]);
  const edited = await updateDelivery(f.ctx, trip.id, { expectedVersion: trip.version,
    lines: requested.map((draw, i) => ({ ...draw, basisFingerprint: previews[i].basisFingerprint })) });
  expect(edited.lines.map(saved => saved.deliveredWetMassKg)).toEqual([30, 90]);
  expect(await stock(f.bin.id)).toBe(30);
});

it("accepts the grouped preview of one changed order beside an unchanged sibling, which the save posts again", async () => {
  const nextProduct = await postProduct(f, { massKg: 50, placedAt: "2026-09-13T12:00:00Z" });
  const second = await anotherOrder();
  const first = line(f.order.id, f.bin.id, 40);
  const sibling = line(second.id, f.bin.id, 40);
  const trip = await post([first, sibling]);
  const ids = trip.lines.map(saved => saved.id);
  const history = await getOutputStockHistory(f.ctx, f.bin.id);
  const draws = ids.map(id => history.find(entry => entry.kind === "delivery" && entry.deliveryLineId === id)!);
  // As the form sends it: the changed order with its correction, the unchanged one as saved, without a fingerprint.
  const requested = [{ ...first, id: ids[0], deliveredWetMassKg: 80, correctsMovementId: draws[0].id }, { ...sibling, id: ids[1] }];
  const preview = await previewOutputStock(f.ctx, { ...requested[0], wetMassKg: 80, facilityId: f.facility.id, kind: "delivery", occurredAt: STOCK_TIME }, requested, 0, draws[0].id);
  expect(preview.blockingMessage).toBeNull();
  const sibPreview = await previewOutputStock(f.ctx, { ...requested[1], wetMassKg: 40, facilityId: f.facility.id, kind: "delivery", occurredAt: STOCK_TIME }, requested, 1, draws[0].id);
  expect(sibPreview.allocations.map(a => [a.layerId, a.wetMassKg])).toEqual([[f.product!.id, 20], [nextProduct.id, 20]]);
  const edited = await updateDelivery(f.ctx, trip.id, { expectedVersion: trip.version,
    lines: [{ ...requested[0], basisFingerprint: preview.basisFingerprint }, requested[1]] });
  expect(edited.lines.map(saved => saved.deliveredWetMassKg)).toEqual([80, 40]);
});

it("plans two orders added beside an unchanged saved order on its bin among themselves, the first emptying the oldest product", async () => {
  const nextProduct = await postProduct(f, { massKg: 100, placedAt: "2026-09-13T12:00:00Z" });
  const kept = line(f.order.id, f.bin.id, 10);
  const trip = await post([kept]);
  const added = [line((await anotherOrder()).id, f.bin.id, 90), line((await anotherOrder()).id, f.bin.id, 20)];
  // The saved draw is not posted again, so the new orders preview as a group of their own, in list order.
  const previews = await Promise.all(added.map((draw, index) => previewOutputStock(f.ctx, { ...draw, wetMassKg: draw.deliveredWetMassKg,
    facilityId: f.facility.id, kind: "delivery", occurredAt: STOCK_TIME }, added, index)));
  expect(previews.map(p => p.blockingMessage)).toEqual([null, null]);
  expect(previews[0].allocations.map(a => [a.layerId, a.wetMassKg])).toEqual([[f.product!.id, 90]]);
  expect(previews[1].allocations.map(a => [a.layerId, a.wetMassKg])).toEqual([[nextProduct.id, 20]]);
  const edited = await updateDelivery(f.ctx, trip.id, { expectedVersion: trip.version,
    lines: [{ ...kept, id: trip.lines[0].id }, ...added.map((draw, i) => ({ ...draw, basisFingerprint: previews[i].basisFingerprint }))] });
  expect(edited.lines.map(saved => saved.deliveredWetMassKg)).toEqual([10, 90, 20]);
  expect(await stock(f.bin.id)).toBe(80);
});

it("reads each order's delivered mass for the picker by the order-balance rule, leaving out the delivery being edited", async () => {
  const trip = await post([line(f.order.id, f.bin.id, 20)]);
  const other = await post([line(f.order.id, f.bin.id, 30)]);
  const delivered = async (options = {}) => (await getOrdersForSelect(f.ctx, f.facility.id, options)).find(order => order.id === f.order.id)?.totalDeliveredKg;
  expect(await delivered()).toBe(50);
  expect(await delivered({ excludeDeliveryId: trip.id })).toBe(30);
  // An archived delivery no longer counts, as in the save's own balance check.
  await db.update(deliveries).set({ archivedAt: new Date() }).where(eq(deliveries.id, other.id));
  expect(await delivered()).toBe(20);
  expect(await remaining(f.order)).toBe(980);
});

