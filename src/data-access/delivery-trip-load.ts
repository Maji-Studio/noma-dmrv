import { sql } from "drizzle-orm";
import type { OrgContext } from "@/lib/auth/server";
import { requireOrgScope } from "./utils";

/** Correlated whole-trip values for SELECTs over deliveries. Missing dry readings keep the total unknown. */
export function deliveryTripLoad(ctx: OrgContext) {
  requireOrgScope(ctx);
  return {
    deliveredWetMassKg: sql<number>`(select sum(load.delivered_wet_mass_kg) from delivery_lines load
      where load.delivery_id = deliveries.id and load.organization_id = ${ctx.organizationId})`.mapWith(Number),
    massDryKg: sql<number | null>`(select case when count(load.mass_dry_kg) = count(*) then sum(load.mass_dry_kg) end
      from delivery_lines load where load.delivery_id = deliveries.id and load.organization_id = ${ctx.organizationId})`.mapWith(value => value === null ? null : Number(value)),
  };
}
