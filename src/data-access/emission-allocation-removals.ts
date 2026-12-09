import { and, eq, inArray } from "drizzle-orm";
import type { db, DbTransaction } from "@/db";
import { applications, creditBatchApplications, deliveryLines } from "@/db/schema";
import type { OrgContext } from "@/lib/auth/server";
import { requireOrgScope } from "./utils";

/** Deliveries the batches' applied slices came from, whether or not a Removal holds them yet. */
export async function loadAppliedDeliveryMemberships(ctx: OrgContext, batchIds: string[], executor: typeof db | DbTransaction) {
  requireOrgScope(ctx);
  if (!batchIds.length) return [];
  const rows = await executor.selectDistinct({ creditBatchId: creditBatchApplications.creditBatchId, deliveryId: deliveryLines.deliveryId, removalId: creditBatchApplications.removalId }).from(creditBatchApplications)
    .innerJoin(applications, and(eq(applications.organizationId, ctx.organizationId), eq(applications.id, creditBatchApplications.applicationId)))
    .innerJoin(deliveryLines, and(eq(deliveryLines.organizationId, ctx.organizationId), eq(deliveryLines.id, applications.deliveryLineId)))
    .where(and(eq(creditBatchApplications.organizationId, ctx.organizationId), inArray(creditBatchApplications.creditBatchId, batchIds)));
  return rows;
}
