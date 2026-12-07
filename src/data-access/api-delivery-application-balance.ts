import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { deliveries, deliveryLines, facilities } from "@/db/schema";
import type { OrgContext } from "@/lib/auth/server";
import type { ApiLookupIdentifier } from "./api-lookup-filters";
import { findApiDelivery } from "./api-deliveries";
import { roundKg } from "@/lib/calculations/mass-dry";
import { deliveryApplicationBalanceFields, deliveryLineApplicationBalanceFields } from "./delivery-application-balance";
import { applicationSiteDefaultsQuery, resolveSiteSoilTemperatureDefault } from "./application-site-defaults";
import { facilityTimestampDateExpr } from "./output-stock-dates";
import { requireOrgScope } from "./utils";

/** Archived deliveries remain readable; every published fact uses the same snapshot. */
export async function findApiDeliveryApplicationBalance(ctx: OrgContext, identifier: ApiLookupIdentifier) {
  requireOrgScope(ctx);
  return db.transaction(async tx => {
    const delivery = await findApiDelivery(ctx, identifier, tx);
    const [balance] = await tx.select({ ...deliveryApplicationBalanceFields(ctx),
      earliestApplicationDate: facilityTimestampDateExpr(deliveries.deliveryDate, facilities.timezone),
    }).from(deliveries).innerJoin(facilities, and(eq(facilities.id, deliveries.facilityId), eq(facilities.organizationId, ctx.organizationId)))
      .where(and(eq(deliveries.organizationId, ctx.organizationId), eq(deliveries.id, delivery.id)));
    const lines = await tx.select({ deliveryLineId: deliveryLines.id, orderId: deliveryLines.orderId,
      deliveredWetMassKg: deliveryLines.deliveredWetMassKg, dryBiocharKg: deliveryLines.massDryKg,
      ...deliveryLineApplicationBalanceFields(ctx),
    }).from(deliveryLines).where(and(eq(deliveryLines.organizationId, ctx.organizationId), eq(deliveryLines.deliveryId, delivery.id)))
      .orderBy(deliveryLines.position);
    const [site] = await applicationSiteDefaultsQuery(ctx, tx)
      .where(and(eq(deliveries.organizationId, ctx.organizationId), eq(deliveries.id, delivery.id)));
    const temperature = resolveSiteSoilTemperatureDefault(site ?? null);
    return { deliveryId: delivery.id, lines,
      deliveredWetMassKg: roundKg(lines.reduce((sum, line) => sum + line.deliveredWetMassKg, 0)),
      dryBiocharKg: lines.some(line => line.dryBiocharKg === null) ? null : roundKg(lines.reduce((sum, line) => sum + (line.dryBiocharKg ?? 0), 0)),
      ...balance, site: { customerLocationId: site?.customerLocationId ?? null, gpsLatitude: site?.gpsLatitude ?? null,
        gpsLongitude: site?.gpsLongitude ?? null, defaultSoilTemperatureC: temperature?.temperatureC ?? null,
        soilTemperatureDefault: temperature?.origin ?? null },
    };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}
