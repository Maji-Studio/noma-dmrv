import { z } from "zod";
import { eventInstantSchema } from "./event-instant";
import { expectedVersionSchema, requiredPositiveMassKgSchema, pipeToCanonicalNumber, requiredNumber, storedPercentSchema, uuidSchema } from "./helpers";
import { DELIVERED_WET_MASS_MIN_KG, DELIVERED_WET_MASS_RANGE_MESSAGE } from "@/lib/delivery-wet-mass";
import { orderedSourceSchema, MAX_STOCK_ENTRY_ITEMS } from "./output-stock";
import { DISTANCE_NOTE_MAX_LENGTH, optionalDistanceSource } from "./distance-source";

export const DELIVERY_DISTANCE_MESSAGE = "Distance must be greater than 0";
export const DELIVERY_CODE_MAX_LENGTH = 50;
export const DELIVERY_CODE_PATTERN = /^[A-Z0-9-]+$/;
export const DELIVERY_DISTANCE_NOTE_MAX_LENGTH = DISTANCE_NOTE_MAX_LENGTH;
const metadata = {
  driverId: uuidSchema().nullable().optional().describe("Driver UUID; null clears the driver on update."),
  vehicleId: uuidSchema().describe("Vehicle UUID. Required on create."),
  distanceKmOverride: z.number().finite().positive(DELIVERY_DISTANCE_MESSAGE).nullable().optional()
    .describe("One-way km. Omit to use the location distance."),
  distanceSource: optionalDistanceSource.describe("Distance provenance: map estimate, manual entry or documentary evidence. Documentary provenance may be supplied without an override."),
  distanceNote: z.string().max(DELIVERY_DISTANCE_NOTE_MAX_LENGTH).nullable().optional().describe("Distance evidence note. Omission preserves it on update; null clears it."),
};

const lineFields = z.strictObject({
  orderId: uuidSchema("Select an order.").describe("Order UUID. The order determines the shipping facility and formulation."),
  storageLocationId: uuidSchema("Select a source bin.").describe("Source product bin UUID, in the order facility and holding its formulation."),
  deliveredWetMassKg: requiredPositiveMassKgSchema(
    "Delivered wet mass is required", "Delivered wet mass must be a number", "Delivered wet mass must be greater than 0",
    { value: DELIVERED_WET_MASS_MIN_KG, message: DELIVERED_WET_MASS_RANGE_MESSAGE },
  ).describe("Delivered wet product mass in kilograms."),
  moisturePercent: pipeToCanonicalNumber(requiredNumber("Biochar product moisture is required", "Enter a valid biochar product moisture percentage"),
    storedPercentSchema().min(0, "Moisture content must be 0% or more").lt(100, "Moisture must be below 100%")).optional().describe("Measured water as percent of wet mass. Required without sources. Ignored when sources are sent; each source carries its own reading and the server stores the overall moisture."),
  sources: z.array(orderedSourceSchema.strict().extend({
    layerId: uuidSchema().describe("Product layerId from get_bin_stock."),
  })).min(1).max(MAX_STOCK_ENTRY_ITEMS)
    .refine(sources => new Set(sources.map(source => source.layerId)).size === sources.length, "Choose each sub-bin once.").optional().describe("Split-bin products in operator draw order. Get each product layerId from get_bin_stock and supply its measured moisturePercent."),
  basisFingerprint: z.string().min(1).optional().describe("Fingerprint for this source bin. Use binBasisFingerprints[storageLocationId] from the delivery dry run."),
});
const newDeliveryLineInput = lineFields.superRefine((value, ctx) => {
  if (!value.sources && value.moisturePercent === undefined) ctx.addIssue({ code: "custom", path: ["moisturePercent"], message: "Biochar product moisture is required" });
});
export const deliveryLineInput = lineFields.extend({
  id: uuidSchema().optional().describe("Saved line UUID. Omit to add a line."),
  correctsMovementId: uuidSchema().optional().describe("Current stock movement UUID to correct for this saved line."),
}).refine(value => value.id || value.sources || value.moisturePercent !== undefined, { path: ["moisturePercent"], message: "Biochar product moisture is required" }).refine(value => !value.correctsMovementId || value.id, {
  path: ["correctsMovementId"], message: "Choose a saved delivery line to correct.",
});

const distinctOrders = (lines: { orderId: string }[]) => new Set(lines.map(line => line.orderId)).size === lines.length;
const MIN_DELIVERY_LINES = 1;
const LINE_REQUIRED = "Add an order to this delivery.";
const UNIQUE_ORDERS = "Choose each order once.";
export const deliveryLinesInput = z.array(deliveryLineInput).min(MIN_DELIVERY_LINES, LINE_REQUIRED)
  .refine(distinctOrders, UNIQUE_ORDERS)
  .refine(lines => {
    const ids = lines.flatMap(line => line.id ? [line.id] : []);
    return new Set(ids).size === ids.length;
  }, "Choose each delivery line once.");

export const recordDeliveryInput = z.strictObject({
  customerLocationId: uuidSchema().describe("Customer location UUID shared by every order on this delivery."),
  lines: z.array(newDeliveryLineInput).min(MIN_DELIVERY_LINES, LINE_REQUIRED).refine(distinctOrders, UNIQUE_ORDERS)
    .describe("One line per shipped order in display order."),
  basisFingerprint: z.string().min(1).optional().describe("Combined basisFingerprint from the delivery dry run, covering every source bin."),
  deliveredAt: eventInstantSchema.describe("Delivery instant, resolved in the order facility time zone. Cannot be in the future; local DST gaps and folds are refused."),
  ...metadata,
});
export type RecordDeliveryInput = z.output<typeof recordDeliveryInput>;

export const updateDeliveryApiInput = z.strictObject({
  code: z.string().min(1).max(DELIVERY_CODE_MAX_LENGTH).regex(DELIVERY_CODE_PATTERN).optional().describe("Unique delivery code within the organization."),
  ...metadata,
  vehicleId: metadata.vehicleId.optional().describe("Vehicle UUID. Omit to keep the saved vehicle."),
  customerLocationId: uuidSchema().optional().describe("Immutable destination. If supplied, it must match the saved customer location."),
  expectedVersion: expectedVersionSchema,
});
export type UpdateDeliveryApiInput = z.output<typeof updateDeliveryApiInput>;
