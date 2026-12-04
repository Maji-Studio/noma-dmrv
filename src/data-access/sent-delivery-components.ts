import { and, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { certificationSubmissions } from "@/db/schema";
import type { OrgContext } from "@/lib/auth/server";
import { ISOMETRIC_PROVIDER, REMOVAL_ENTITY_TYPE, REMOVAL_SUBMISSION_TYPE } from "@/lib/isometric/utils/constants";
import { z } from "zod";
import { requireOrgScope, type Executor } from "./utils";

const sentTrips = z.array(z.object({ deliveryId: z.string(), componentId: z.string(), vehicleType: z.string().nullable().optional(), loadMassKg: z.number(), distanceKm: z.number() }));

/** A fleet or mapping edit cannot move a trip already sent to Isometric. */
export async function loadSentDeliveryComponents(ctx: OrgContext, removalIds: string[], reader: Executor) {
  requireOrgScope(ctx);
  const byDelivery = new Map<string, z.infer<typeof sentTrips>[number]>();
  if (!removalIds.length) return byDelivery;
  const rows = await reader.select({
    trips: sql<unknown>`${certificationSubmissions.payloadSnapshot}->'semantic'->'deliveryComponentTrips'`,
  }).from(certificationSubmissions).where(and(
    eq(certificationSubmissions.organizationId, ctx.organizationId),
    eq(certificationSubmissions.provider, ISOMETRIC_PROVIDER),
    eq(certificationSubmissions.submissionType, REMOVAL_SUBMISSION_TYPE),
    eq(certificationSubmissions.localEntityType, REMOVAL_ENTITY_TYPE),
    inArray(certificationSubmissions.localEntityId, removalIds),
    isNotNull(certificationSubmissions.submittedAt),
  )).orderBy(desc(certificationSubmissions.version));
  for (const row of rows) {
    if (row.trips == null) continue;
    for (const trip of sentTrips.parse(row.trips)) if (!byDelivery.has(trip.deliveryId)) byDelivery.set(trip.deliveryId, trip);
  }
  return byDelivery;
}
