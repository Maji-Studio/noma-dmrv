import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import type { DbTransaction } from "@/db";
import { deliveries } from "@/db/schema";
import type { OrgContext } from "@/lib/auth/server";
import { recordActivityChange } from "./activity-events";
import { nextVersion } from "./row-version";
import { requireOrgScope } from "./utils";

type ClaimFields = Pick<typeof deliveries.$inferSelect, "transportClaimedByRemovalId" | "transportReservedBySubmissionId">;

/** Preserve the locked before-image for activity, including a transfer between attempts. */
export async function updateDeliveryTransportClaims(
  ctx: OrgContext, tx: DbTransaction, condition: SQL, patch: Partial<ClaimFields>,
): Promise<number> {
  requireOrgScope(ctx);
  const before = await tx.select().from(deliveries)
    .where(and(eq(deliveries.organizationId, ctx.organizationId), condition)).orderBy(deliveries.id).for("update");
  if (!before.length) return 0;
  const beforeById = new Map(before.map(row => [row.id, row]));
  const after = await tx.update(deliveries).set({
    ...patch, version: nextVersion(deliveries.version), updatedAt: sql`now()`,
  }).where(and(eq(deliveries.organizationId, ctx.organizationId), condition, inArray(deliveries.id, [...beforeById.keys()]))).returning();
  for (const row of after) await recordActivityChange(ctx, tx, {
    entityType: "delivery", entityId: row.id, facilityId: row.facilityId, action: "updated", source: "form",
  }, beforeById.get(row.id)!, row, { skipEmpty: true });
  return after.length;
}
