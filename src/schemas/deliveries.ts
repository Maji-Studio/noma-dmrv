import type { DeliveryLine } from "@/db/schema";
import { EXACT_ID_FILTER_MAX } from "@/lib/exact-id-filter";
import { offsetInstantSchema } from "./event-instant";
import { DELIVERY_CODE_MAX_LENGTH, DELIVERY_CODE_PATTERN, DELIVERY_DISTANCE_MESSAGE, DELIVERY_DISTANCE_NOTE_MAX_LENGTH, deliveryLinesInput, recordDeliveryInput } from "./delivery-input";
import { dateOrStringSchema, expectedVersionSchema } from "./helpers";
/**
 * Deliveries Validation Schemas
 * Zod schemas for delivery forms, server actions, and filtering
 * Delivery dry biochar is derived server-side from the linked product.
 */

import type { FieldPath } from "react-hook-form";
import { z } from "zod";
import {
  DISTANCE_NOTE_MAX_MESSAGE,
  optionalDistanceSource,
  resolveDistanceSource,
  type DistanceSourceValue,
} from "./distance-source";
import {
  clearableNumber,
  emptyToNull,
  uuidSchema,
} from "./helpers";
import { deliveryDryMassSchema } from "./isometric";

/** The most deliveries one list request returns, and the exact-id chunk size. */
export const MAX_DELIVERY_LIST_SIZE = EXACT_ID_FILTER_MAX;

// ============================================
// Constants and Enums
// ============================================

const DELIVERY_DATE_REQUIRED_MESSAGE = "Delivery date is required";
const DELIVERY_DATE_OFFSET_MESSAGE = "Enter the delivery date with a time zone offset, as in 2026-10-12T09:30:00Z.";

/**
 * Valid delivery statuses
 */
export const deliveryStatuses = ["delivered"] as const;

export type DeliveryStatus = (typeof deliveryStatuses)[number];

/**
 * A delivery may carry trip-specific documentary provenance while continuing
 * to inherit the customer location's distance (a null distance override).
 */
export function resolveDeliveryDistanceSource(
  distanceKmOverride: number | null | undefined,
  source: DistanceSourceValue | null | undefined,
): DistanceSourceValue | null | undefined {
  return source === "document"
    ? "document"
    : resolveDistanceSource(distanceKmOverride, source);
}

// ============================================
// Helper Schemas
// ============================================

const optionalNumber = z.number().finite().optional().nullable();
const deliveryInstantSchema = dateOrStringSchema(
  DELIVERY_DATE_REQUIRED_MESSAGE,
  (text) => text.min(1, DELIVERY_DATE_REQUIRED_MESSAGE)
    .pipe(offsetInstantSchema(DELIVERY_DATE_OFFSET_MESSAGE))
    .transform(value => new Date(value)),
);
const optionalNote = z.string().max(DELIVERY_DISTANCE_NOTE_MAX_LENGTH, DISTANCE_NOTE_MAX_MESSAGE).optional().nullable().or(z.literal(""));

function validateDistanceOverride(
  value: { distanceKmOverride?: number | null },
  ctx: z.RefinementCtx
) {
  if (value.distanceKmOverride != null && value.distanceKmOverride <= 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["distanceKmOverride"],
      message: DELIVERY_DISTANCE_MESSAGE,
    });
  }
}

// ============================================
// Delivery Form Schema (Client-side validation)
// ============================================

/**
 * Base delivery schema without cross-field validation
 */
const deliveryFormBaseSchema = z.object({
  customerLocationId: uuidSchema("Select a customer location."),
  lines: deliveryLinesInput,
  basisFingerprint: z.string().min(1).optional(),
  deliveryDate: deliveryInstantSchema,
  idempotencyKey: z.string().min(1),
  driverId: emptyToNull.or(uuidSchema()).nullable().optional(),
  vehicleId: uuidSchema("Select a vehicle."),
  status: z.enum(deliveryStatuses).default("delivered"),
  distanceKmOverride: optionalNumber,
  distanceSource: optionalDistanceSource,
  distanceNote: optionalNote,
});

const deliveryCode = z.string().min(1).max(DELIVERY_CODE_MAX_LENGTH).regex(DELIVERY_CODE_PATTERN);
function validateCreate(value: z.output<typeof deliveryFormBaseSchema>, ctx: z.RefinementCtx) {
  validateDistanceOverride(value, ctx);
  if (!value.basisFingerprint) {
    for (const [position, line] of value.lines.entries()) {
      if (!line.basisFingerprint) ctx.addIssue({ code: "custom", path: ["lines", position, "basisFingerprint"], message: "Refresh the stock preview." });
    }
  }
}
export const deliveryFormSchema = deliveryFormBaseSchema.superRefine(validateCreate);
export const createDeliverySchema = deliveryFormBaseSchema.extend({
  code: deliveryCode.or(z.literal("")).default(""),
  facilityId: uuidSchema("Select a facility."),
}).superRefine(validateCreate);
export const updateDeliverySchema = deliveryFormBaseSchema.omit({ basisFingerprint: true }).partial().extend({
  status: z.enum(deliveryStatuses).optional(),
  expectedVersion: expectedVersionSchema,
  deliveryId: uuidSchema(),
  code: deliveryCode.optional(),
  facilityId: uuidSchema().optional(),
  distanceKmOverride: clearableNumber.optional(),
}).superRefine(validateDistanceOverride);

/**
 * Schema for deleting a delivery
 */
export const deleteDeliverySchema = z.object({
  expectedVersion: expectedVersionSchema,
  deliveryId: z.string().uuid("Choose a valid delivery."),
});

// ============================================
// Filter/Query Schemas
// ============================================

/**
 * Schema for filtering deliveries in list views
 * Used for search, pagination, and filtering
 */
export const deliveryFilterSchema = z.object({
  // Text search across code
  search: z
    .string()
    .max(255, "Search query must be less than 255 characters")
    .optional(),

  // Filter by order
  orderId: z.string().uuid().optional(),

  // Filter by facility
  facilityId: z.string().uuid().optional(),

  // Filter through production-run membership in a credit batch
  creditBatchId: z.string().uuid().optional(),

  ids: z.array(uuidSchema()).max(MAX_DELIVERY_LIST_SIZE).optional(),

  // Filter by status
  status: z.enum(deliveryStatuses).optional(),

  // Filter by date range
  fromDate: z.coerce.date().optional(),
  toDate: z.coerce.date().optional(),

  // Pagination
  page: z.number().int().min(1).default(1),
  pageSize: z.number().int().min(1).max(MAX_DELIVERY_LIST_SIZE).default(20),

  // Sorting
  sortBy: z
    .enum([
      "code",
      "deliveryDate",
      "deliveredWetMassKg",
      "massDryKg",
      "status",
      "createdAt",
      "updatedAt",
    ])
    .default("deliveryDate"),
  sortOrder: z.enum(["asc", "desc"]).default("desc"),
});

// ============================================
// Type Inference
// ============================================

export type DeliveryFormData = z.infer<typeof deliveryFormSchema>;
export type CreateDeliveryData = z.infer<typeof createDeliverySchema>;
export type UpdateDeliveryData = z.infer<typeof updateDeliverySchema>;
export type DeliveryFilterData = z.infer<typeof deliveryFilterSchema>;
// Re-export the delivery dry mass schema for use in forms
export { deliveryDryMassSchema };

export type DeleteDeliveryData = z.infer<typeof deleteDeliverySchema>;

/**
 * Operation and posting issue paths to the delivery form fields that show them.
 * `occurredAt` and `wetMassKg` are the stock posting's names for the delivery
 * date and load mass on an edit.
 */
export const DELIVERY_REFUSAL_ALIASES = {
  deliveredAt: "deliveryDate",
  occurredAt: "deliveryDate",
  wetMassKg: "lines.0.deliveredWetMassKg",
  deliveredWetMassKg: "lines.0.deliveredWetMassKg",
  "lines.0.sources": "lines.0.deliveredWetMassKg",
  "lines.0.sources.*.moisturePercent": "lines.0.deliveredWetMassKg",
} as const satisfies Readonly<Record<string, FieldPath<z.output<typeof createDeliverySchema>>>>;

/** The one-order editor changes the first line and carries the rest through unchanged. */
export function deliveryFormLines(
  draft: DeliveryFormData["lines"][number],
  savedLines: readonly Pick<DeliveryLine, "id" | "orderId" | "storageLocationId" | "deliveredWetMassKg" | "moistureContentPercent">[],
  stock: { changed: boolean; basisFingerprint?: string; correctsMovementId?: string },
): DeliveryFormData["lines"] {
  const [first, ...otherLines] = savedLines;
  return [{
    ...(first ? { id: first.id } : {}),
    orderId: draft.orderId,
    storageLocationId: draft.storageLocationId,
    deliveredWetMassKg: !stock.changed && first ? first.deliveredWetMassKg : draft.deliveredWetMassKg,
    moisturePercent: !stock.changed && first ? first.moistureContentPercent ?? undefined : draft.moisturePercent,
    sources: stock.changed ? draft.sources : undefined,
    ...(stock.changed && stock.basisFingerprint ? { basisFingerprint: stock.basisFingerprint } : {}),
    ...(first && stock.changed && stock.correctsMovementId ? { correctsMovementId: stock.correctsMovementId } : {}),
  }, ...otherLines.map(line => ({
    id: line.id, orderId: line.orderId, storageLocationId: line.storageLocationId,
    deliveredWetMassKg: line.deliveredWetMassKg, moisturePercent: line.moistureContentPercent ?? undefined,
  }))];
}

/** The form's facility mirror is ignored; the order supplies the authoritative facility. */
export function deliveryOperationInput(data: z.output<typeof createDeliverySchema>): z.input<typeof recordDeliveryInput> & { code?: string; idempotencyKey: string } {
  return {
    code: data.code || undefined, idempotencyKey: data.idempotencyKey, customerLocationId: data.customerLocationId, lines: data.lines, basisFingerprint: data.basisFingerprint,
    deliveredAt: data.deliveryDate, driverId: data.driverId, vehicleId: data.vehicleId,
    distanceKmOverride: data.distanceKmOverride, distanceSource: data.distanceSource, distanceNote: data.distanceNote,
  };
}
