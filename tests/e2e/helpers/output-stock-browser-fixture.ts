import { deliveryLines } from "@/db/schema";
import "../../setup";
import { withProductStockFingerprint } from "../../helpers/product-stock-preview-fixture";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { DEC_ORG_ID } from "../../../src/db/org-defaults";
import { applications, biocharProducts, customerLocations, deliveries, orders, productionRuns, storageLocations } from "../../../src/db/schema";
import { seedOutputStockParents } from "../../helpers/output-stock-fixture";
import { db } from "../../../src/db";
import { createBiocharProduct } from "../../../src/data-access/biochar-product-create";
import { createOrderInTransaction } from "../../../src/data-access/orders";
import { previewOutputStock } from "../../../src/data-access/output-stock-operations";
import { createDelivery } from "../../helpers/create-delivery";

export const FIFO_BROWSER_DATE = "2026-09-14";
/** Wall clock the browser specs type into date-and-time pickers. */
export const FIFO_BROWSER_TIME = `${FIFO_BROWSER_DATE}T12:00`;
/** The same moment as the server stores it: pickers read the fixture facility's clock, which is UTC. */
export const FIFO_BROWSER_INSTANT = `${FIFO_BROWSER_TIME}:00.000Z`;
export const FIFO_MATCHING_BIN_COUNT = 24;
const FIELD_LATITUDE = -6.8;
const FIELD_LONGITUDE = 39.2;

/** Seed prerequisites through the real writers; all browser mutations use HTTP auth. */
export async function seedOutputStockBrowserFixture(userId: string, shipped = false) {
  const f = await seedOutputStockParents(db, { organizationId: DEC_ORG_ID, userId });
  const [location] = await db.insert(customerLocations).values({
    organizationId: f.ctx.organizationId, customerId: f.customer.id,
    name: `E2E FIFO field ${f.tag}`, country: "Tanzania", isDefault: true,
    gpsLatitude: FIELD_LATITUDE, gpsLongitude: FIELD_LONGITUDE,
  }).returning();
  const products = [];
  for (const [index, wet, moisture, ingredientWet, ingredientMoisture, placedAt] of [
    [0, 1000, 10, 500, 60, "2026-09-10T12:00:00.000Z"],
    [1, 750, 20, 250, 52, "2026-09-12T12:00:00.000Z"],
  ] as const) {
    products.push(await createBiocharProduct(f.ctx, await withProductStockFingerprint(f.ctx, {
      code: `E2E-FIFO-${index}-${f.tag}`, facilityId: f.facility.id,
      formulationId: f.recipe.id, placedAt, sourceBiocharStorageLocationId: f.source.id,
      storageLocationId: f.bin.id, massKg: wet + ingredientWet,
      moistureContentPercent: moisture, waterAddedKg: 0,
      idempotencyKey: randomUUID(),
      composition: { ingredients: [{ formulationIngredientId: f.ingredient.id,
        feedstockTypeId: f.ingredientType.id, massKg: ingredientWet,
        moistureContentPercent: ingredientMoisture }] },
    })));
  }
  const emptyBins = await db.insert(storageLocations).values(
    Array.from({ length: FIFO_MATCHING_BIN_COUNT }, (_, index) => ({
      organizationId: f.ctx.organizationId, facilityId: f.facility.id,
      code: `E2E-FIFO-EMPTY-${String(index).padStart(2, "0")}-${f.tag}`,
      name: `E2E Empty bin ${String(index).padStart(2, "0")} ${f.tag}`,
      type: "product_bin" as const, formulationId: f.pure.id,
    })),
  ).returning();
  const order = await db.transaction(tx => createOrderInTransaction(f.ctx, tx, {
    code: `E2E-FIFO-O-${f.tag}`, facilityId: f.facility.id, customerId: f.customer.id, customerLocationId: location.id,
    formulationId: f.recipe.id, orderDate: new Date(FIFO_BROWSER_DATE), quantityKg: 5000, packaging: "loose",
  }));
  let delivery: Awaited<ReturnType<typeof createDelivery>> | undefined;
  if (shipped) {
    const preview = await previewOutputStock(f.ctx, {
      storageLocationId: f.bin.id, facilityId: f.facility.id, occurredAt: FIFO_BROWSER_INSTANT,
      kind: "delivery", wetMassKg: 2000, moisturePercent: 30,
    });
    delivery = await createDelivery(f.ctx, { vehicleId: f.vehicle.id, code: `E2E-FIFO-D-${f.tag}`, facilityId: f.facility.id, deliveryDate: new Date(FIFO_BROWSER_INSTANT), idempotencyKey: randomUUID(), basisFingerprint: preview.basisFingerprint, customerLocationId: order.customerLocationId, lines: [{ orderId: order.id, storageLocationId: f.bin.id, deliveredWetMassKg: 2000, moisturePercent: 30 }] });
  }
  return { ...f, location, products, emptyBins, order, delivery };
}

export async function readOutputStockBrowserFixture(f: Awaited<ReturnType<typeof seedOutputStockBrowserFixture>>) {
  return {
    applications: await db.select({ application: applications }).from(applications)
      .innerJoin(deliveryLines, eq(applications.deliveryLineId, deliveryLines.id))
      .where(eq(deliveryLines.orderId, f.order.id)).then(rows => rows.map(row => row.application)),
    deliveries: await db.select({ trip: deliveries, line: deliveryLines }).from(deliveries)
      .innerJoin(deliveryLines, eq(deliveryLines.deliveryId, deliveries.id)).where(eq(deliveryLines.orderId, f.order.id))
      .then(rows => rows.map(({ trip, line }) => ({ ...trip, lines: [line] }))),
    products: await db.select().from(biocharProducts).where(eq(biocharProducts.storageLocationId, f.bin.id)),
    orders: await db.select().from(orders).where(eq(orders.facilityId, f.facility.id)),
    balance: await previewOutputStock(f.ctx, {
      storageLocationId: f.bin.id, facilityId: f.facility.id, occurredAt: FIFO_BROWSER_INSTANT,
      kind: "count", wetMassKg: 0,
    }),
  };
}

export async function seedPureBrowserSource(f: Awaited<ReturnType<typeof seedOutputStockBrowserFixture>>) {
  await db.insert(productionRuns).values({
    organizationId: f.ctx.organizationId, facilityId: f.facility.id,
    reactorId: f.runs[0].reactorId, code: `E2E-FIFO-PURE-R-${f.tag}`, status: "complete", outputPostedAt: new Date("2026-09-13T12:00:00Z"),
    startTime: new Date("2026-09-13T08:00:00Z"), endTime: new Date("2026-09-13T12:00:00Z"),
    biocharStorageLocationId: f.source.id, biocharOutputKg: 200,
    biocharMoisturePercent: 50, biocharDryMassKg: 100,
  });
}
