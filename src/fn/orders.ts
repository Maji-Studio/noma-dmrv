"use server";

import { getOrderStats as getOrderStatsData, type OrderStats } from "@/data-access/order-stats";

/**
 * Orders Server Actions
 * Server-side functions for order CRUD operations
 */

import {
  getOrders as getOrdersData,
  getOrdersForSelect as getOrdersForSelectData,
  type PaginatedOrders,
} from "@/data-access/orders";
import { requireOrgFacility } from "@/data-access/utils";
import { type Order } from "@/db/schema";
import type { DistanceSourceValue } from "@/schemas/distance-source";
import {
  createOrderSchema,
  deleteOrderSchema,
  orderFilterSchema,
  updateOrderSchema,
} from "@/schemas/orders";
import type { ActionResult } from "@/types/actions";
import { z } from "zod";
import { recordOrder, updateOrder, deleteOrder } from "@/lib/operations/orders";
import { runOperationInProcess } from "@/lib/operations/runner";
import { withAction } from "./with-action";
import { withCreate } from "./with-create";
import { getOrderById, getOrderWithRelationsById, type OrderWithRelations } from "@/data-access/orders";
import { uuidSchema } from "@/schemas/helpers";
import type { CreateIntentOptions } from "@/schemas/create-intent";

// ============================================
// List/Query Operations
// ============================================

/**
 * Get paginated list of orders with filtering
 */
export async function getOrdersFn(
  filters?: Partial<z.infer<typeof orderFilterSchema>>
): Promise<ActionResult<PaginatedOrders>> {
  return withAction(async (ctx) => {
    const validatedFilters = filters
      ? orderFilterSchema.parse(filters)
      : undefined;
    if (validatedFilters?.facilityId) {
      await requireOrgFacility(ctx, validatedFilters.facilityId);
    }
    return getOrdersData(ctx, validatedFilters);
  }, { zodErrorPrefix: "Invalid filter parameters", fallbackMessage: "Failed to load orders" });
}

const orderStatsFilterSchema = z.object({
  facilityId: z.string().uuid().optional(),
}).optional();

export async function getOrderStatsFn(
  filters?: { facilityId?: string },
): Promise<ActionResult<OrderStats>> {
  return withAction(async (ctx) => {
    const validatedFilters = orderStatsFilterSchema.parse(filters);
    if (validatedFilters?.facilityId) {
      await requireOrgFacility(ctx, validatedFilters.facilityId);
    }
    return getOrderStatsData(ctx, validatedFilters);
  }, {
    fallbackMessage: "Failed to load order stats",
    zodErrorPrefix: "Invalid filter parameters",
    log: { message: "order action failed", context: { op: "order:stats" } },
  });
}

const facilityIdSchema = z.string().uuid("Invalid facility ID");
const deliveryIdSchema = uuidSchema("Invalid delivery ID");

/**
 * Get orders for dropdown selection
 */
export async function getOrdersForSelectFn(
  facilityId?: string,
  excludeDeliveryId?: string,
): Promise<
  ActionResult<
    Array<{
      id: string;
      code: string;
      orderDate: Date;
      customerName: string | null;
      formulationName: string | null;
      formulationId: string;
      quantityKg: number;
      totalDeliveredKg: number;
      customerLocationId: string;
      destinationName: string | null;
      destinationGpsLatitude: number | null;
      destinationGpsLongitude: number | null;
      destinationDistanceKm: number | null;
      destinationDistanceSource: DistanceSourceValue | null;
    }>
  >
> {
  return withAction(async (ctx) => {
    const validatedFacilityId = facilityId
      ? facilityIdSchema.parse(facilityId)
      : undefined;
    if (validatedFacilityId) {
      await requireOrgFacility(ctx, validatedFacilityId);
    }
    return getOrdersForSelectData(ctx, validatedFacilityId, { excludeDeliveryId: excludeDeliveryId ? deliveryIdSchema.parse(excludeDeliveryId) : undefined });
  }, { fallbackMessage: "Failed to load orders for select" });
}

// ============================================
// Create Operations
// ============================================

/**
 * Create a new order
 */
export async function createOrderFn(
  data: z.infer<typeof createOrderSchema>,
  options?: CreateIntentOptions
): Promise<ActionResult<Order>> {
  return withCreate(async (_ctx, create) => {
    const validated = createOrderSchema.parse(data);

    return create(recordOrder, validated);
  }, options, { fallbackMessage: "Failed to create order" });
}

// ============================================
// Update Operations
// ============================================

/**
 * Update an existing order
 */
export async function updateOrderFn(
  data: z.infer<typeof updateOrderSchema>
): Promise<ActionResult<Order>> {
  return withAction(async (ctx) => {
    const validated = updateOrderSchema.parse(data);

    return runOperationInProcess(updateOrder, ctx, validated);
  }, { fallbackMessage: "Failed to update order" });
}

// ============================================
// Delete Operations
// ============================================

/**
 * Delete an order
 */
export async function deleteOrderFn(
  data: z.infer<typeof deleteOrderSchema>
): Promise<ActionResult<void>> {
  return withAction(async (ctx) => {
    const validated = deleteOrderSchema.parse(data);
    await runOperationInProcess(deleteOrder, ctx, validated);
  }, { fallbackMessage: "Failed to delete order" });
}

export async function getOrderByIdFn(id: string) {
  return withAction((ctx) => getOrderById(ctx, uuidSchema().parse(id)));
}

/** One order in the list row shape, archived included: the `?order=` deep link. */
export async function getOrderWithRelationsFn(id: string): Promise<ActionResult<OrderWithRelations>> {
  return withAction((ctx) => getOrderWithRelationsById(ctx, uuidSchema().parse(id)));
}
