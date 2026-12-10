import { sql } from "drizzle-orm";
import type { OrgContext } from "@/lib/auth/server";
import { KG_PER_TONNE } from "@/lib/calculations/unit-conversions";
import { requireOrgScope } from "./utils";

const GRAM_SCALE = 3;

/** Exact numeric arithmetic shared by the balance, discovery filter and writer outcomes. */
export function deliveryLineApplicationBalanceFields(ctx: OrgContext) {
  requireOrgScope(ctx);
  const wet = sql`(select coalesce(sum(applied.biochar_applied_tons), 0) * ${KG_PER_TONNE}
    from applications applied where applied.organization_id = ${ctx.organizationId} and applied.delivery_line_id = "delivery_lines"."id")`;
  const dry = sql`(select coalesce(sum(applied.biochar_applied_dry_tons), 0) * ${KG_PER_TONNE}
    from applications applied where applied.organization_id = ${ctx.organizationId} and applied.delivery_line_id = "delivery_lines"."id")`;
  return {
    appliedWetMassKg: sql<number>`${wet}`.mapWith(Number),
    appliedDryBiocharKg: sql<number>`${dry}`.mapWith(Number),
    remainingDryMassKg: sql<number | null>`case when "delivery_lines"."mass_dry_kg" is not null then
      trunc(greatest(0::numeric, "delivery_lines"."mass_dry_kg" - ${dry}), ${GRAM_SCALE}) end`.mapWith(value => value == null ? null : Number(value)),
    remainingWetMassKg: sql<number>`trunc(greatest(0::numeric, "delivery_lines"."delivered_wet_mass_kg"::numeric - ${wet}), ${GRAM_SCALE})`.mapWith(Number),
  };
}

export function deliveryApplicationBalanceFields(ctx: OrgContext) {
  requireOrgScope(ctx);
  const fields = deliveryLineApplicationBalanceFields(ctx);
  const total = (field: ReturnType<typeof deliveryLineApplicationBalanceFields>[keyof typeof fields]) =>
    sql<number>`(select coalesce(sum(${field}), 0) from delivery_lines where "delivery_lines"."delivery_id" = "deliveries"."id" and "delivery_lines"."organization_id" = ${ctx.organizationId})`.mapWith(Number);
  return { appliedWetMassKg: total(fields.appliedWetMassKg), appliedDryBiocharKg: total(fields.appliedDryBiocharKg),
    remainingWetMassKg: total(fields.remainingWetMassKg), remainingDryMassKg: sql<number | null>`(select case when count(*) = count("delivery_lines"."mass_dry_kg")
      then sum(${fields.remainingDryMassKg}) end from delivery_lines
      where "delivery_lines"."delivery_id" = "deliveries"."id" and "delivery_lines"."organization_id" = ${ctx.organizationId})`.mapWith(value => value == null ? null : Number(value)) };
}
