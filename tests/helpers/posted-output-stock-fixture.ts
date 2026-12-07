import { withProductStockFingerprint } from "./product-stock-preview-fixture";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { storageLocations } from "@/db/schema";
import { createBiocharProduct, type CreateBiocharProductInput } from "@/data-access/biochar-product-create";
import { createDelivery } from "./create-delivery";
import { createOrderInTransaction } from "@/data-access/orders";
import { previewOutputStock } from "@/data-access/output-stock-operations";
import { postOutputStock } from "@/data-access/output-stock-post";
import type { OutputStockPreviewInput } from "@/types/output-stock";
import { seedOutputStockParents } from "./output-stock-fixture";
import { cleanupOutputStockFixture } from "./output-stock-cleanup";

export type PostedStockParents = Awaited<ReturnType<typeof seedOutputStockParents>>;
export const STOCK_DATE = "2026-09-14";
/** Stock events happen at noon UTC on STOCK_DATE, after every fixture placement. */
export const STOCK_TIME = `${STOCK_DATE}T12:00:00.000Z`;

/** Stock tests post through the real writer; only upstream production facts are seeded. */
export async function postedStockFixture(options: { quantityKg?: number; stockKg?: number } = {}) {
  const f = await seedOutputStockParents(db);
  await db.update(storageLocations).set({ formulationId: f.pure.id }).where(eq(storageLocations.id, f.bin.id));
  const product = options.stockKg === 0 ? null : await postProduct(f, { massKg: options.stockKg ?? 1000 });
  const order = await db.transaction(tx => createOrderInTransaction(f.ctx, tx, { code: `E2E-STOCK-O-${f.tag}`, facilityId: f.facility.id, customerId: f.customer.id, customerLocationId: f.location.id,
    formulationId: f.pure.id, orderDate: new Date(STOCK_DATE), quantityKg: options.quantityKg ?? 1000, packaging: "loose" }));
  return { ...f, product, order };
}

export async function productInput(f: PostedStockParents, changes: Partial<CreateBiocharProductInput> = {}): Promise<CreateBiocharProductInput> {
  const data = { code: `E2E-STOCK-P-${randomUUID().toUpperCase()}`, facilityId: f.facility.id, formulationId: f.pure.id,
    placedAt: "2026-09-12T12:00:00.000Z", sourceBiocharStorageLocationId: f.source.id, storageLocationId: f.bin.id,
    massKg: 100, moistureContentPercent: 0, waterAddedKg: 0, ...changes };
  return withProductStockFingerprint(f.ctx, { ...data, idempotencyKey: changes.idempotencyKey ?? randomUUID() });
}
export async function postProduct(f: PostedStockParents, changes: Partial<CreateBiocharProductInput> = {}) {
  return createBiocharProduct(f.ctx, await productInput(f, changes));
}
type StockLine = { orderId: string; storageLocationId: string; deliveredWetMassKg: number; moisturePercent: number };
export async function deliveryInput(f: Awaited<ReturnType<typeof postedStockFixture>>, wetMassKg: number, moisturePercent = 0, additionalLines: StockLine[] = []) {
  const inputs = [{ orderId: f.order.id, storageLocationId: f.bin.id, deliveredWetMassKg: wetMassKg, moisturePercent }, ...additionalLines];
  const previews = await Promise.all(inputs.map(line => previewOutputStock(f.ctx, {
    facilityId: f.facility.id, storageLocationId: line.storageLocationId, occurredAt: STOCK_TIME,
    kind: "delivery", wetMassKg: line.deliveredWetMassKg, moisturePercent: line.moisturePercent,
  })));
  const lines = inputs.map((line, position) => additionalLines.length
    ? { ...line, basisFingerprint: previews[position].basisFingerprint } : line);
  return { vehicleId: f.vehicle.id, code: `E2E-STOCK-D-${randomUUID().toUpperCase()}`, facilityId: f.facility.id,
    customerLocationId: f.location.id, lines, deliveryDate: new Date(STOCK_TIME), idempotencyKey: randomUUID(),
    expectedProductVersions: Object.fromEntries(previews.flatMap(preview => Object.entries(preview.expectedProductVersions))),
    basisFingerprint: additionalLines.length ? undefined : previews[0].basisFingerprint };
}
export async function postDelivery(f: Awaited<ReturnType<typeof postedStockFixture>>, wetMassKg: number, moisturePercent = 0, additionalLines: StockLine[] = []) {
  return createDelivery(f.ctx, await deliveryInput(f, wetMassKg, moisturePercent, additionalLines));
}
export async function postMeasurement(f: PostedStockParents, changes: Partial<OutputStockPreviewInput> & Pick<OutputStockPreviewInput, "kind" | "wetMassKg">) {
  const input = { facilityId: f.facility.id, storageLocationId: f.bin.id, occurredAt: STOCK_TIME, moisturePercent: 0, ...changes };
  const preview = await previewOutputStock(f.ctx, input);
  return postOutputStock(f.ctx, { ...input, expectedProductVersions: preview.expectedProductVersions, basisFingerprint: preview.basisFingerprint, idempotencyKey: randomUUID(), reason: "E2E stock contract measurement" });
}
export async function cleanupPostedStock(f: PostedStockParents) {
  await cleanupOutputStockFixture(db, f.ctx.organizationId);
}
