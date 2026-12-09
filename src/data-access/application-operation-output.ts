import { and, eq } from "drizzle-orm";
import type { DbTransaction } from "@/db";
import { deliveryLines, type Application } from "@/db/schema";
import { SafeError } from "@/lib/errors";
import type { OrgContext } from "@/lib/auth/server";
import { deliveryLineApplicationBalanceFields } from "./delivery-application-balance";
import { MIX_BIN_CREDIT_HOLD_NOTICE, FACILITY_REFERENCE_TEMPERATURE_NOTICE } from "@/lib/application-guidance";
import { getApplicationAllocationShares } from "./delivery-allocation-provenance";
import { getMixBinHeldApplicationIds } from "./mix-bin-credit-hold";
import { getApplicationSiteDefaults, usesSiteSoilTemperature } from "./application-site-defaults";
import { requireOrgScope } from "./utils";

/** Call only while holding the application's delivery write lock. */
export async function getApplicationRemainingWetMassKg(ctx: OrgContext, tx: DbTransaction, deliveryLineId: string) {
  requireOrgScope(ctx);
  const [delivery] = await tx.select({ remaining: deliveryLineApplicationBalanceFields(ctx).remainingWetMassKg }).from(deliveryLines)
    .where(and(eq(deliveryLines.organizationId, ctx.organizationId), eq(deliveryLines.id, deliveryLineId)));
  return delivery.remaining;
}

export async function getApplicationOperationOutput(ctx: OrgContext, tx: DbTransaction, application: Application, remainingWetMassKgBefore: number) {
  requireOrgScope(ctx);
  const shares = await getApplicationAllocationShares(ctx, [application.id], tx);
  const held = await getMixBinHeldApplicationIds(ctx, tx, [application.id]);
  const site = await getApplicationSiteDefaults(ctx, tx, application.deliveryLineId);
  if (!site) throw new SafeError("Delivery line not found in this organization.");
  const warnings: string[] = [];
  if (held.has(application.id)) warnings.push(MIX_BIN_CREDIT_HOLD_NOTICE);
  if (usesSiteSoilTemperature(site) && application.soilTemperatureC === null) warnings.push(FACILITY_REFERENCE_TEMPERATURE_NOTICE);
  return {
    application: { ...application, deliveryId: site.deliveryId },
    allocations: shares.map(({ biocharProductId, productCode, productionRunId, productionRunCode, wetMassKg, dryMassKg }) => ({
      biocharProductId, productCode, productionRunId, productionRunCode, wetMassKg, dryBiocharKg: dryMassKg,
    })).sort((a, b) => a.biocharProductId.localeCompare(b.biocharProductId) || a.productionRunId.localeCompare(b.productionRunId)),
    deliveryBalance: { remainingWetMassKgBefore, remainingWetMassKgAfter: await getApplicationRemainingWetMassKg(ctx, tx, application.deliveryLineId) },
    warnings,
  };
}
export type ApplicationOperationOutput = Awaited<ReturnType<typeof getApplicationOperationOutput>>;
