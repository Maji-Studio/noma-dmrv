import type { DbTransaction } from '@/db';
import { applicationOutputAllocations, outputStockAllocations } from '@/db/schema';
import { MIX_BIN_REMOVALS_CREDITABLE } from '@/config/output-stock';
import type { OrgContext } from '@/lib/auth/server';
import { PRO_RATA_POLICY } from '@/lib/output-stock';
import { and, eq, inArray, or, sql } from 'drizzle-orm';
import { requireOrgScope } from './utils';

type Reader = Pick<DbTransaction, 'select'>;

/**
 * Applications held out of credit batches because their biochar was drawn
 * pro-rata from a mix bin: the delivery came from a mix product bin, or a
 * product in it was made from a mix biochar bin (ADR 0030). A pro-rata draw
 * that a correction reversed no longer counts. Empty while mix-bin removals
 * are creditable.
 */
export async function getMixBinHeldApplicationIds(ctx: OrgContext, reader: Reader, applicationIds: readonly string[]): Promise<Set<string>> {
  requireOrgScope(ctx);
  if (MIX_BIN_REMOVALS_CREDITABLE || !applicationIds.length) return new Set();
  const shares = await reader.select({ applicationId: applicationOutputAllocations.applicationId, deliveryLineId: applicationOutputAllocations.deliveryLineId, productId: applicationOutputAllocations.biocharProductId })
    .from(applicationOutputAllocations)
    .where(and(eq(applicationOutputAllocations.organizationId, ctx.organizationId), inArray(applicationOutputAllocations.applicationId, [...applicationIds])));
  if (!shares.length) return new Set();
  const mix = await getMixDrawnSources(ctx, reader, shares);
  return new Set(shares.filter(s => mix.deliveryLineIds.has(s.deliveryLineId) || mix.productIds.has(s.productId)).map(s => s.applicationId));
}

/**
 * Of these application shares' deliveries and products, the ones drawn
 * pro-rata from a mix bin by a live draw. A share from either is held out of
 * credit batches. The saved hold above and the form's credit batch preview
 * both decide with this, so they cannot disagree.
 */
export async function getMixDrawnSources(ctx: OrgContext, reader: Reader, shares: readonly { deliveryLineId: string; productId: string }[]): Promise<{ deliveryLineIds: Set<string>; productIds: Set<string> }> {
  requireOrgScope(ctx);
  if (MIX_BIN_REMOVALS_CREDITABLE || !shares.length) return { deliveryLineIds: new Set(), productIds: new Set() };
  const deliveryLineIds = [...new Set(shares.map(s => s.deliveryLineId))];
  const productIds = [...new Set(shares.map(s => s.productId))];
  const draws = await reader.select({ id: outputStockAllocations.id, deliveryLineId: outputStockAllocations.deliveryLineId, productId: outputStockAllocations.targetBiocharProductId, reverses: outputStockAllocations.reversesAllocationId })
    .from(outputStockAllocations)
    .where(and(eq(outputStockAllocations.organizationId, ctx.organizationId),
      sql`${outputStockAllocations.basisSnapshot}->>'policy' = ${PRO_RATA_POLICY}`,
      or(inArray(outputStockAllocations.deliveryLineId, deliveryLineIds), inArray(outputStockAllocations.targetBiocharProductId, productIds))));
  // Reversal rows copy the original's snapshot, so they arrive in the same read.
  const reversed = new Set(draws.flatMap(d => d.reverses ? [d.reverses] : []));
  const live = draws.filter(d => !d.reverses && !reversed.has(d.id));
  return {
    deliveryLineIds: new Set(live.flatMap(d => d.deliveryLineId ? [d.deliveryLineId] : [])),
    productIds: new Set(live.flatMap(d => d.productId ? [d.productId] : [])),
  };
}
