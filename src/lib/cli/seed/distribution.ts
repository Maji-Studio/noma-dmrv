import { randomUUID } from "node:crypto";
import { createBiocharProductFn } from "@/fn/biochar-products";
import { previewProductStockFn } from "@/fn/product-stock-preview";
import { previewOutputStockFn } from "@/fn/output-stock";
import { createOrderFn } from "@/fn/orders";
import { createDeliveryFn } from "@/fn/deliveries";
import { createBiocharProductSchema } from "@/schemas/biochar-products";
import { createOrderSchema } from "@/schemas/orders";
import { deliveryFormSchema } from "@/schemas/deliveries";
import { deriveBlendMassKg } from "@/lib/biochar-composition";
import { combineDateAndTime } from "@/lib/date-utils";
import { MANURE, ORDER, PRODUCT, PRODUCT_DATES, PRODUCT_TIME, SHIPMENT, TIME_ZONE } from "./constants";
import { SeedError, unwrap, type SeedCounts } from "./actions";
import type { Infrastructure } from "./infrastructure";

export async function seedDistribution(infra: Infrastructure, counts: SeedCounts) {
  const facilityId = infra.facility.id;
  const ingredient = infra.formulation.ingredients.find(item => item.feedstockTypeId === infra.manure.id);
  if (!ingredient) throw new SeedError("create products: formulation ingredient missing");
  for (const placedDate of PRODUCT_DATES) {
    const placedAt = combineDateAndTime(placedDate, PRODUCT_TIME, TIME_ZONE).toISOString();
    const form = {
      facilityId, formulationId: infra.formulation.id, placedAt,
      sourceBiocharStorageLocationId: infra.biocharBin.id, storageLocationId: infra.productBin.id,
      massKg: PRODUCT.biocharWetKg, moistureContentPercent: PRODUCT.moisturePercent,
      waterAddedKg: PRODUCT.waterAddedKg,
      ingredientBins: [{
        formulationIngredientId: ingredient.id, feedstockTypeId: infra.manure.id,
        feedstockTypeName: MANURE.name, feedstockTypeCategory: MANURE.category,
        ratio: ingredient.ratio, storageLocationId: infra.manureBin.id,
        massKg: PRODUCT.ingredientWetKg, moistureContentPercent: PRODUCT.ingredientMoisturePercent,
      }],
    };
    const preview = await unwrap(`preview product stock ${placedAt}`, previewProductStockFn(form));
    const blocked = preview.find(bin => bin.blockingMessage);
    if (blocked) throw new SeedError(`preview product stock ${placedAt}: ${blocked.blockingMessage}`);
    const basisFingerprint = preview[0]?.basisFingerprint;
    if (!basisFingerprint) throw new SeedError(`preview product stock ${placedAt}: missing stock basis`);
    // Mirrors prepareBiocharProductSubmission: preview takes BIOCHAR ONLY,
    // create takes pre-water blend total. Use its shared pure mass helper,
    // avoiding importing the client component into this CLI.
    const massKg = deriveBlendMassKg(form.massKg, form.ingredientBins);
    await unwrap(`create product ${placedAt}`, createBiocharProductFn(createBiocharProductSchema.parse({
      ...form, massKg, basisFingerprint, idempotencyKey: randomUUID(),
    })));
    counts.add("biochar products");
  }
  const order = await unwrap("create coffee farm order", createOrderFn(createOrderSchema.parse({
    facilityId, customerId: infra.customer.id, customerLocationId: infra.customerLocation.id,
    formulationId: infra.formulation.id, orderDate: ORDER.date, quantityKg: ORDER.quantityKg,
    packaging: ORDER.packaging,
  })));
  counts.add("orders");
  const deliveredAt = combineDateAndTime(SHIPMENT.date, SHIPMENT.time, TIME_ZONE).toISOString();
  const preview = await unwrap("preview delivery stock", previewOutputStockFn({
    facilityId, storageLocationId: infra.productBin.id, occurredAt: deliveredAt,
    kind: "delivery", wetMassKg: SHIPMENT.wetMassKg, moisturePercent: SHIPMENT.moisturePercent,
  }));
  if (preview.blockingMessage) throw new SeedError(`preview delivery stock: ${preview.blockingMessage}`);
  const delivery = await unwrap("create coffee farm delivery", createDeliveryFn({ ...deliveryFormSchema.parse({
    customerLocationId: infra.customerLocation.id, deliveryDate: deliveredAt,
    idempotencyKey: randomUUID(),
    driverId: infra.driver.id, vehicleId: infra.vehicle.id, status: "delivered",
    lines: [{ orderId: order.id, storageLocationId: infra.productBin.id, basisFingerprint: preview.basisFingerprint,
      deliveredWetMassKg: SHIPMENT.wetMassKg, moisturePercent: SHIPMENT.moisturePercent }],
  }), facilityId, code: "" }));
  counts.add("deliveries");
  return delivery;
}
