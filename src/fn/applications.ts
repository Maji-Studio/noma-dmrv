"use server";

import { withAction } from "./with-action";
import { withCreate } from "./with-create";

import { SafeError } from "@/lib/errors";
import { z } from "zod";
import { EXACT_ID_FILTER_MAX } from "@/lib/exact-id-filter";
import type { ActionResult } from "@/types/actions";
import type { ApplicationOperationOutput } from "@/data-access/application-operation-output";
import { runOperationInProcess } from "@/lib/operations/runner";
import { recordApplication, updateApplication, deleteApplication } from "@/lib/operations/applications";
import { recordApplicationInput, updateApplicationInput, deleteApplicationInput } from "@/schemas/application-input";
import { requireOrgFacility } from "@/data-access/utils";
import { getApplicationStats as getApplicationStatsData, type ApplicationStats } from "@/data-access/application-stats";
import {
  getApplications as getApplicationsData,
  getApplicationDeliveryOptions as getApplicationDeliveryOptionsData,
  type ApplicationListItem,
  type ApplicationListOptions,
} from "@/data-access/applications";
import {
  applicationEvidenceMethods,
  applicationStatuses,
} from "@/schemas/applications";
import type { CreateIntentOptions } from "@/schemas/create-intent";

const MAX_APPLICATION_LIST_SIZE = 100;

const getApplicationsOptionsSchema = z.object({
  page: z.number().int().min(1).optional(),
  pageSize: z.number().int().min(1).max(MAX_APPLICATION_LIST_SIZE).optional(),
  facilityId: z.string().uuid().optional(),
  creditBatchId: z.string().uuid().optional(),
  ids: z.array(z.uuid()).max(EXACT_ID_FILTER_MAX).optional(),
  search: z.string().max(255).optional(),
  status: z.enum(applicationStatuses).optional(),
  evidenceMethod: z.enum(applicationEvidenceMethods).optional(),
  includeArchived: z.boolean().optional(),
}).optional();

/**
 * Get applications with pagination
 */
export async function getApplicationsFn(
  options?: ApplicationListOptions,
): Promise<ActionResult<{ items: ApplicationListItem[]; total: number; page: number; pageSize: number; totalPages: number }>> {
  return withAction(async (ctx) => {
    const parsedOptions = getApplicationsOptionsSchema.safeParse(options);
    if (!parsedOptions.success) {
      throw new SafeError("Applications could not be loaded. Refresh the page and try again.");
    }
    const validatedOptions = parsedOptions.data;
    if (validatedOptions?.facilityId) {
      await requireOrgFacility(ctx, validatedOptions.facilityId);
    }
    const result = await getApplicationsData(ctx, validatedOptions);
    return result;
  }, {
    fallbackMessage: "Failed to get applications",
    log: { message: "application action failed", context: { op: "application:list" } },
  });
}

const applicationStatsFilterSchema = z.object({
  facilityId: z.string().uuid().optional(),
}).optional();

export async function getApplicationStatsFn(
  filters?: { facilityId?: string },
): Promise<ActionResult<ApplicationStats>> {
  return withAction(async (ctx) => {
    const validatedFilters = applicationStatsFilterSchema.parse(filters);
    if (validatedFilters?.facilityId) {
      await requireOrgFacility(ctx, validatedFilters.facilityId);
    }
    return getApplicationStatsData(ctx, validatedFilters);
  }, {
    fallbackMessage: "Failed to load application stats",
    zodErrorPrefix: "Invalid filter parameters",
    log: { message: "application action failed", context: { op: "application:stats" } },
  });
}

export async function getApplicationDeliveryOptionsFn(
  facilityId?: string
): Promise<ActionResult<Awaited<ReturnType<typeof getApplicationDeliveryOptionsData>>>> {
  return withAction(async (ctx) => {
    const validatedFacilityId = facilityId
      ? z.string().uuid().parse(facilityId)
      : undefined;
    if (validatedFacilityId) {
      await requireOrgFacility(ctx, validatedFacilityId);
    }
    const deliveries = await getApplicationDeliveryOptionsData(ctx, validatedFacilityId);
    return deliveries;
  }, {
    fallbackMessage: "Failed to load application deliveries",
    log: { message: "application action failed", context: { op: "application:delivery-options" } },
  });
}

export async function createApplicationFn(
  data: z.input<typeof recordApplicationInput>,
  options?: CreateIntentOptions
): Promise<ActionResult<ApplicationOperationOutput["application"]>> {
  return withCreate(async (_ctx, create) => (await create(recordApplication, recordApplicationInput.parse(data))).application, options, {
    fallbackMessage: "Failed to create application", log: { message: "application action failed", context: { op: "application:create" } },
  });
}
export async function updateApplicationFn(data: z.input<typeof updateApplicationInput>): Promise<ActionResult<ApplicationOperationOutput["application"]>> {
  return withAction(async ctx => (await runOperationInProcess(updateApplication, ctx, updateApplicationInput.parse(data))).application, {
    fallbackMessage: "Failed to update application", log: { message: "application action failed", context: { op: "application:update" } },
  });
}
export async function deleteApplicationFn(data: z.input<typeof deleteApplicationInput>): Promise<ActionResult<void>> {
  return withAction(ctx => runOperationInProcess(deleteApplication, ctx, deleteApplicationInput.parse(data)), {
    fallbackMessage: "Failed to delete application", log: { message: "application action failed", context: { op: "application:delete" } },
  });
}
