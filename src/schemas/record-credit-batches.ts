import { z } from "zod";
import { massKgSchema, stockEventInstantSchema, uuidSchema } from "./helpers";
import { deliveryLinesInput } from "./delivery-input";
import { moistureSchema, orderedSourcesSchema, wetMassSchema } from "./output-stock";

/** More orders than one trip carries; bounds the planning work of one trip preview. */
const MAX_TRIP_PREVIEW_DRAWS = 50;

/** Only persisted records have provenance to resolve. */
export const recordCreditBatchesSchema = z.object({
  kind: z.enum(["feedstock", "biochar-product", "delivery", "application"]),
  id: uuidSchema(),
});

export type RecordCreditBatchesInput = z.infer<typeof recordCreditBatchesSchema>;

/** The output bin a delivery or product draws from, at the entry's time. */
const previewBinSchema = z.object({
  storageLocationId: uuidSchema(),
  facilityId: uuidSchema(),
  occurredAt: stockEventInstantSchema(),
});

/** The draw as the stock preview plans it; null until mass and readings are entered. */
const previewDrawSchema = z.object({
  wetMassKg: wetMassSchema(),
  moisturePercent: moistureSchema().nullable().optional(),
  sources: orderedSourcesSchema.optional(),
}).nullable();

/** The save's lines and this draw's position among them: lines above it on its bin are planned first. */
const previewGroupSchema = z.object({ lines: deliveryLinesInput, position: z.number().int().nonnegative() });

/** One order's draw on a new delivery. */
const deliveryDrawPreviewSchema = z.object({ bin: previewBinSchema, draw: previewDrawSchema, group: previewGroupSchema.optional() });

/** An unsaved record's source, as its form holds it (#1350). */
export const recordCreditBatchPreviewSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("delivery"), ...deliveryDrawPreviewSchema.shape }),
  /** A new delivery of several orders: the batches of all its draws, named once. */
  z.object({ kind: z.literal("delivery-trip"), draws: z.array(deliveryDrawPreviewSchema).min(2).max(MAX_TRIP_PREVIEW_DRAWS) }),
  z.object({ kind: z.literal("biochar-product"), bin: previewBinSchema, draw: previewDrawSchema }),
  z.object({
    kind: z.literal("application"),
    deliveryLineId: uuidSchema(),
    /** Null until an amount is entered. */
    appliedWetMassKg: massKgSchema().positive().nullable(),
    /** The application being edited, left out of the delivery's other applications. */
    applicationId: uuidSchema().nullable(),
  }),
]);

export type RecordCreditBatchPreviewInput = z.infer<typeof recordCreditBatchPreviewSchema>;
export type DeliveryDrawPreviewInput = z.infer<typeof deliveryDrawPreviewSchema>;
