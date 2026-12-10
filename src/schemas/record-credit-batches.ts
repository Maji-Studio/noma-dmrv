import { z } from "zod";
import { massKgSchema, stockEventInstantSchema, uuidSchema } from "./helpers";
import { deliveryLinesInput } from "./delivery-input";
import { moistureSchema, orderedSourcesSchema, wetMassSchema } from "./output-stock";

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
  /** A saved draw this one corrects, as the stock preview sends it (docs/forms.md). */
  correctsMovementId: uuidSchema().optional(),
}).nullable();

/**
 * The save's lines and this draw's position among them: lines above it on its bin are planned first. On a
 * bin an edit posts again, the saved draw its plan restores the bin from.
 */
const previewGroupSchema = z.object({ lines: deliveryLinesInput, position: z.number().int().nonnegative(), restoreMovementId: uuidSchema().optional() });

/** One order's draw, planned as the save plans it. */
const deliveryDrawPreviewSchema = z.object({ bin: previewBinSchema, draw: previewDrawSchema, group: previewGroupSchema.optional() });

/** A saved order an edit leaves posted: its saved batches. */
const keptLinePreviewSchema = z.strictObject({ deliveryId: uuidSchema(), deliveryLineId: uuidSchema() });

/** An unsaved record's source, as its form holds it (#1350). */
export const recordCreditBatchPreviewSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("delivery"), ...deliveryDrawPreviewSchema.shape }),
  /** A delivery's orders as the form holds them (an edit's kept orders included): their batches, named once. As many as the save takes. */
  z.object({ kind: z.literal("delivery-trip"), draws: z.array(z.union([deliveryDrawPreviewSchema, keptLinePreviewSchema])).min(1) }),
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
/** One order in a trip's credit batch preview. */
export type TripDrawPreview = z.infer<typeof deliveryDrawPreviewSchema> | z.infer<typeof keptLinePreviewSchema>;
