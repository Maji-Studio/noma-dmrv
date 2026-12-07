import { deliveryLines } from "@/db/schema";
import { savedLineInput } from "./helpers/delivery-line-input";
import { createTestApplication } from "./helpers/application-writers";
import { updateOrder } from "@/lib/operations/orders";
import { runOperationInProcess } from "@/lib/operations/runner";
import { labLogisticsVersion } from "./helpers/lab-logistics-version";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { inArray, and, eq } from "drizzle-orm";
import { db } from "@/db";
import { deliveries, outputStockAllocations, orders } from "@/db/schema";
import { deleteDelivery } from "@/data-access/deliveries";
import { createDelivery } from "./helpers/create-delivery";
import { updateDelivery } from "@/lib/operations/deliveries";

import { createOrderInTransaction, getOrderWithRelationsById, getOrders } from "@/data-access/orders";
import { getOrderEntityById } from "@/data-access/entities/orders";
import { getStockAvailability } from "@/data-access/stock-availability";
import { getOutputBinAllLayersDryKg } from "@/data-access/output-stock";
import { getOutputStockHistory } from "@/data-access/output-stock-history";
import { createDeliverySchema } from "@/schemas/deliveries";
import { postedStockFixture, postDelivery, deliveryInput, postMeasurement, cleanupPostedStock, STOCK_DATE, STOCK_TIME } from "./helpers/posted-output-stock-fixture";

const fixtures: Awaited<ReturnType<typeof postedStockFixture>>[] = [];
async function fixture(quantityKg = 100, stockKg = 1000) {
  const f = await postedStockFixture({ quantityKg, stockKg }); fixtures.push(f); return f;
}
afterEach(async () => { for (const f of fixtures.splice(0)) await cleanupPostedStock(f); });

async function correction(f: Awaited<ReturnType<typeof fixture>>, deliveryLineId: string, wetMassKg: number, moisturePercent = 0) {
  const [allocation] = await db.select().from(outputStockAllocations).where(eq(outputStockAllocations.deliveryLineId, deliveryLineId));
  return postMeasurement(f, { kind: "delivery", wetMassKg, moisturePercent, correctsMovementId: allocation.movementId });
}

describe("completed delivery order balance", () => {
  it("rejects a delivery without positive measured wet mass", async () => {
    const f = await fixture();
    const input = await deliveryInput(f, 1);
    expect(createDeliverySchema.safeParse({ ...input, lines: [{ ...input.lines[0], deliveredWetMassKg: null }] }).success).toBe(false);
    await expect(createDelivery(f.ctx, { ...input, lines: [{ ...input.lines[0], deliveredWetMassKg: 0 }] })).rejects.toThrow();
    expect(await db.select().from(deliveries).where(inArray(deliveries.id, db.select({ id: deliveryLines.deliveryId }).from(deliveryLines).where(eq(deliveryLines.orderId, f.order.id))))).toHaveLength(0);
  });
  it("accepts completed deliveries only, with no upcoming reservation state", async () => {
    const f = await fixture(); const input = await deliveryInput(f, 50);
    expect(createDeliverySchema.safeParse({ ...input, status: "upcoming" }).success).toBe(false);
    expect((await createDelivery(f.ctx, input)).status).toBe("delivered");
  });
  it("uses measured shipment moisture to remove dry solids", async () => {
    const f = await fixture(1000); const delivery = await postDelivery(f, 1000, 40);
    expect(delivery.lines[0].massDryKg).toBe(600);
    await expect(updateDelivery(f.ctx, delivery.id, { vehicleId: f.vehicle.id, expectedVersion: await labLogisticsVersion(f.ctx, "deliveries", delivery.id), lines: [{ ...savedLineInput(delivery.lines[0]), moisturePercent: 5 }] })).resolves.toMatchObject({ lines: [{ massDryKg: 950, moistureContentPercent: 5 }] });
    expect(await getOutputBinAllLayersDryKg(f.ctx, f.bin.id)).toBe(50);
  });
  it("closes the exact dry remainder across partial measured deliveries", async () => {
    const f = await fixture(2000);
    const first = await postDelivery(f, 333.333, 0);
    const last = await postDelivery(f, 1333.334, 50);
    expect(first.lines[0].massDryKg).toBe(333.333); expect(last.lines[0].massDryKg).toBe(666.667);
    expect(await getOutputBinAllLayersDryKg(f.ctx, f.bin.id)).toBe(0);
  });
  it("allows a wetter later truck without changing recorded product creation mass", async () => {
    const f = await fixture(2000); await postDelivery(f, 500);
    const wetter = await postDelivery(f, 1000, 50);
    expect(wetter.lines[0].massDryKg).toBe(500); expect(f.product?.massKg).toBe(1000);
    expect(await getOutputBinAllLayersDryKg(f.ctx, f.bin.id)).toBe(0);
  });
  it("reports only commercial wet order remainder without guessing dry provenance", async () => {
    const f = await fixture(1000); await postDelivery(f, 250);
    await expect(getOrderEntityById(f.ctx, f.order.id)).resolves.toMatchObject({ remainingMass: { wetKg: 750, dryKg: null } });
  });
  it("keeps an unchanged metadata save from rewriting posted allocation history", async () => {
    const f = await fixture(); const delivery = await postDelivery(f, 50);
    const before = await db.select().from(outputStockAllocations).where(eq(outputStockAllocations.deliveryLineId, delivery.lines[0].id));
    await updateDelivery(f.ctx, delivery.id, { vehicleId: f.vehicle.id, expectedVersion: await labLogisticsVersion(f.ctx, "deliveries", delivery.id), code: `E2E-RENAMED-${f.tag}`, lines: [{ ...savedLineInput(delivery.lines[0]), deliveredWetMassKg: 50 }] });
    expect(await db.select().from(outputStockAllocations).where(eq(outputStockAllocations.deliveryLineId, delivery.lines[0].id))).toEqual(before);
  });
  it("blocks explicit stock correction after a downstream application exists", async () => {
    const f = await fixture(); const delivery = await postDelivery(f, 50);
    await createTestApplication(f.ctx, { code: `E2E-AP-${f.tag}`, deliveryLineId: delivery.lines[0].id, applicationDate: new Date(STOCK_DATE), appliedWetMassKg: 25, fieldSizeHa: 1, evidenceMethod: "location" });
    await expect(correction(f, delivery.lines[0].id, 40)).rejects.toThrow(/application/i);
    await expect(updateDelivery(f.ctx, delivery.id, { vehicleId: f.vehicle.id, expectedVersion: await labLogisticsVersion(f.ctx, "deliveries", delivery.id), lines: [{ ...savedLineInput(delivery.lines[0]), deliveredWetMassKg: 40 }] })).rejects.toThrow(/application/i);
  });
  it("allows competing orders without reserving or over-allocating physical stock", async () => {
    const f = await fixture(800);
    const other = await db.transaction(tx => createOrderInTransaction(f.ctx, tx, { code: `E2E-OTHER-${f.tag}`, facilityId: f.facility.id, customerId: f.customer.id, customerLocationId: f.location.id, formulationId: f.pure.id, orderDate: new Date(STOCK_DATE), quantityKg: 800, packaging: "loose" }));
    expect(await getOutputBinAllLayersDryKg(f.ctx, f.bin.id)).toBe(1000);
    await postDelivery(f, 800);
    await expect(postDelivery({ ...f, order: other }, 300)).rejects.toThrow(/Not enough dry biochar/);
  });
  it("locks the order formulation once a completed delivery uses it", async () => {
    const f = await fixture(); const delivery = await postDelivery(f, 50);
    await expect(runOperationInProcess(updateOrder, f.ctx, { orderId: f.order.id, expectedVersion: await labLogisticsVersion(f.ctx, "orders", f.order.id), formulationId: f.recipe.id })).rejects.toThrow(delivery.code);
    expect((await db.select().from(orders).where(eq(orders.id, f.order.id)))[0].formulationId).toBe(f.pure.id);
  });
  it("counts completed trucks toward the remaining commercial order quantity", async () => {
    const f = await fixture(); await postDelivery(f, 60);
    await expect(postDelivery(f, 50)).rejects.toThrow("Only 40 kg remains on this order");
    const listed = (await getOrders(f.ctx, { facilityId: f.order.facilityId, pageSize: 100 })).items.find(order => order.id === f.order.id);
    expect(listed).toMatchObject({ deliveredWetMassKg: 60, fulfillmentStatus: "partial" });
  });
  it("reads one order in the list row shape by id, archived included, while the list hides it", async () => {
    const f = await fixture(); await postDelivery(f, 60);
    await db.update(orders).set({ archivedAt: new Date() }).where(and(eq(orders.id, f.order.id), eq(orders.organizationId, f.ctx.organizationId)));
    const listed = await getOrders(f.ctx, { facilityId: f.order.facilityId, pageSize: 100 });
    expect(listed.items.map(order => order.id)).not.toContain(f.order.id);
    await expect(getOrderWithRelationsById(f.ctx, f.order.id)).resolves.toMatchObject({
      id: f.order.id, facilityId: f.facility.id, archivedAt: expect.any(Date), deliveryCount: 1, deliveredWetMassKg: 60, fulfillmentStatus: "partial",
    });
    await expect(getOrderWithRelationsById({ ...f.ctx, organizationId: `foreign-${randomUUID()}` }, f.order.id)).rejects.toThrow("The record could not be found.");
  });
  it("derives fulfillment from delivered wet mass in the list and its status filter", async () => {
    const f = await fixture(); await postDelivery(f, 60);
    const idsWith = async (status: "partial" | "fulfilled") =>
      (await getOrders(f.ctx, { facilityId: f.order.facilityId, status, pageSize: 100 })).items.map(order => order.id);
    expect(await idsWith("partial")).toContain(f.order.id);
    expect(await idsWith("fulfilled")).not.toContain(f.order.id);
    await postDelivery(f, 40);
    expect(await idsWith("fulfilled")).toContain(f.order.id);
    expect(await idsWith("partial")).not.toContain(f.order.id);
  });
  // Exact 98% boundaries, including one (0.875 x 0.98 = 0.8575) where a float
  // threshold rounded to 3 decimals lands on the other side of the numeric one.
  it.each([
    { quantityKg: 1234.5, deliveredKg: 1209.81, expected: "fulfilled" },
    { quantityKg: 1234.5, deliveredKg: 1209.809, expected: "partial" },
    { quantityKg: 0.875, deliveredKg: 0.858, expected: "fulfilled" },
    { quantityKg: 0.875, deliveredKg: 0.857, expected: "partial" },
  ] as const)("reads $deliveredKg kg of $quantityKg kg as $expected in the list row and its filter", async ({ quantityKg, deliveredKg, expected }) => {
    const f = await fixture(quantityKg, 1300); await postDelivery(f, deliveredKg);
    const listed = (await getOrders(f.ctx, { facilityId: f.order.facilityId, pageSize: 100 })).items.find(order => order.id === f.order.id);
    expect(listed?.fulfillmentStatus).toBe(expected);
    const idsWith = async (status: "partial" | "fulfilled") =>
      (await getOrders(f.ctx, { facilityId: f.order.facilityId, status, pageSize: 100 })).items.map(order => order.id);
    expect(await idsWith(expected)).toContain(f.order.id);
    expect(await idsWith(expected === "fulfilled" ? "partial" : "fulfilled")).not.toContain(f.order.id);
  });
  it("re-credits the original truck only through explicit correction", async () => {
    const f = await fixture(); await postDelivery(f, 20); const current = await postDelivery(f, 60);
    await expect(correction(f, current.lines[0].id, 81)).rejects.toThrow("80 kg");
    await correction(f, current.lines[0].id, 80);
    expect((await db.select().from(deliveryLines).where(eq(deliveryLines.id, current.lines[0].id)))[0].deliveredWetMassKg).toBe(80);
    expect((await getOutputStockHistory(f.ctx, f.bin.id)).some(entry => entry.kind === "reversal")).toBe(true);
  });
  it("blocks correcting an earlier truck after a later movement used its source layer", async () => {
    const f = await fixture(); const first = await postDelivery(f, 60); const later = await postDelivery(f, 20);
    await expect(correction(f, first.lines[0].id, 50)).rejects.toThrow(later.code);
    expect(await getOutputBinAllLayersDryKg(f.ctx, f.bin.id)).toBe(920);
  });
  it("reports live order availability for another completed truck", async () => {
    const f = await fixture(); const current = await postDelivery(f, 60); await postDelivery(f, 20);
    await expect(getStockAvailability(f.ctx, { kind: "delivery", orderId: f.order.id })).resolves.toMatchObject({ orderAvailableKg: 20 });
    await expect(getStockAvailability(f.ctx, { kind: "delivery", orderId: f.order.id, deliveryId: current.id })).resolves.toMatchObject({ orderAvailableKg: 80 });
  });
  it("serializes concurrent completed trucks against the same order", async () => {
    const f = await fixture(); const inputs = await Promise.all([deliveryInput(f, 60), deliveryInput(f, 60)]);
    const results = await Promise.allSettled(inputs.map(input => createDelivery(f.ctx, input)));
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter(result => result.status === "rejected")).toHaveLength(1);
    expect(await getOutputBinAllLayersDryKg(f.ctx, f.bin.id)).toBe(940);
  });
  it("serializes an order shrink against a concurrent completed truck", async () => {
    const f = await fixture(); const input = await deliveryInput(f, 60);
    const results = await Promise.allSettled([runOperationInProcess(updateOrder, f.ctx, { orderId: f.order.id, expectedVersion: await labLogisticsVersion(f.ctx, "orders", f.order.id), quantityKg: 50 }), createDelivery(f.ctx, input)]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter(result => result.status === "rejected")).toHaveLength(1);
  });
  it("rejects an order shrink below completed delivery mass", async () => {
    const f = await fixture(); await postDelivery(f, 60);
    await expect(runOperationInProcess(updateOrder, f.ctx, { orderId: f.order.id, expectedVersion: await labLogisticsVersion(f.ctx, "orders", f.order.id), quantityKg: 59 })).rejects.toThrow("60 kg");
    await expect(runOperationInProcess(updateOrder, f.ctx, { orderId: f.order.id, expectedVersion: await labLogisticsVersion(f.ctx, "orders", f.order.id), quantityKg: 60 })).resolves.toMatchObject({ quantityKg: 60 });
  });
  it("rounds the actionable commercial minimum upward for fractional mass", async () => {
    const f = await fixture(); await postDelivery(f, 60.05);
    await expect(runOperationInProcess(updateOrder, f.ctx, { orderId: f.order.id, expectedVersion: await labLogisticsVersion(f.ctx, "orders", f.order.id), quantityKg: 60 })).rejects.toThrow("60.1 kg");
  });
  it("accepts unchanged stock fields on metadata edits but retains history on delete", async () => {
    const f = await fixture(); const delivery = await postDelivery(f, 60);
    await expect(updateDelivery(f.ctx, delivery.id, { vehicleId: f.vehicle.id, expectedVersion: await labLogisticsVersion(f.ctx, "deliveries", delivery.id), code: `E2E-D-${randomUUID().toUpperCase()}`, facilityId: f.facility.id, deliveryDate: new Date(STOCK_TIME), lines: [{ ...savedLineInput(delivery.lines[0]), orderId: f.order.id, storageLocationId: f.bin.id, deliveredWetMassKg: 60, moisturePercent: 0 }] })).resolves.toMatchObject({ lines: [{ massDryKg: 60 }] });
    await expect(runOperationInProcess(updateOrder, f.ctx, { orderId: f.order.id, expectedVersion: await labLogisticsVersion(f.ctx, "orders", f.order.id), quantityKg: 100, formulationId: f.pure.id })).resolves.toMatchObject({ quantityKg: 100 });
    await expect(deleteDelivery(f.ctx, delivery.id, await labLogisticsVersion(f.ctx, "deliveries", delivery.id))).resolves.toBeUndefined();
  });
});
