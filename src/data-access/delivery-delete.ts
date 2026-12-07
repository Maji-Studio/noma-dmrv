import { liveOutputMovementPredicate } from './output-stock-active-movements';
import { DomainError } from '@/lib/domain-errors';
import { recordLocks, withRecordLockGuidance } from '@/lib/record-lock';
import { readRecordDependents } from './record-lock-dependents';
import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { db, type DbTransaction } from '@/db';
import { biocharProducts, deliveryLines, deliveries, type BiocharProduct, type Delivery, type DeliveryLine, outputStockAllocations } from '@/db/schema';
import type { OrgContext } from '@/lib/auth/server';
import type { CaptureActivity } from '@/lib/activity-changes';
import { SafeError } from '@/lib/errors';
import type { ActivityEventInput } from './activity-events';
import { lockMovementRequest } from './bin-movement-requests';
import { assertLockedLineagesAllowMutation, lockCertifiedLineageArtifacts, type CertifiedLineageTarget } from './certification-lineage-guards';
import { retireDocumentsForEntities } from './documents';
import { lockActiveFacilityReference } from './facility-reference-guards';
import { lockBinStocks } from './lock-bin-stocks';
import { getOutputStockAllocationProjection, readOutputBinAllLayers } from './output-stock';
import { assertOutputMovementEditable } from './output-stock-edit-lock';
import { stockFingerprint } from './output-stock-operations';
import { appendOutputStockReversal } from './output-stock-reversal';
import { assertRowVersion, nextVersion, staleRowVersion } from './row-version';
import { lockBiocharTransportRouteTopology, syncBiocharProductTransportLegs } from './transport-legs';
import { requireOrgScope } from './utils';
import { resolveWriteActivityScopes } from './write-activity';

/** Topology, request, bin, artifacts, facility, delivery, then affected products. */
export async function deleteDeliveryInTransaction(ctx: OrgContext, tx: DbTransaction, deliveryId: string, expectedVersion: number, source: ActivityEventInput['source'], capture?: CaptureActivity) {
  requireOrgScope(ctx);
  await lockBiocharTransportRouteTopology(ctx, tx);
  const requestKey = randomUUID();
  await lockMovementRequest(ctx, tx, requestKey);
  const [snapshot] = await tx.select().from(deliveries).where(and(eq(deliveries.organizationId, ctx.organizationId), eq(deliveries.id, deliveryId)));
  if (!snapshot) throw staleRowVersion('delivery', deliveryId);
  const lines = await tx.select().from(deliveryLines).where(and(eq(deliveryLines.organizationId, ctx.organizationId), eq(deliveryLines.deliveryId, deliveryId)));
  await lockBinStocks(ctx, tx, lines.map(line => line.storageLocationId));
  const rows = await getOutputStockAllocationProjection(ctx, { deliveryId }, tx);
  const targets: CertifiedLineageTarget[] = [{ entityType: 'delivery', entityId: deliveryId }, ...[...new Set(rows.flatMap(r => r.allocation.biocharProductId ? [r.allocation.biocharProductId] : []))].map(entityId => ({ entityType: 'biocharProduct' as const, entityId }))];
  const keys = await lockCertifiedLineageArtifacts(ctx, tx, targets);
  await lockActiveFacilityReference(ctx, tx, snapshot.facilityId);
  const [existing] = await tx.select().from(deliveries).where(and(eq(deliveries.organizationId, ctx.organizationId), eq(deliveries.id, deliveryId))).for('update');
  if (!existing) throw staleRowVersion('delivery', deliveryId);
  assertRowVersion({ entity: 'delivery', id: deliveryId, expectedVersion, actualVersion: existing.version });
  await assertLockedLineagesAllowMutation(ctx, tx, keys, targets.map(target => ({ target, mutation: 'delete' })));
  const lock = recordLocks.delivery({ removals: [], dependents: await readRecordDependents(ctx, tx, { entityType: 'delivery', entityId: deliveryId }) });
  if (lock.level !== 'open') throw new DomainError('certification_locked', withRecordLockGuidance('This delivery cannot be deleted.', lock));
  const activityScopes = await resolveWriteActivityScopes(ctx, tx, 'delivery', deliveryId);
  const restored = await reverseDeliveryLines(ctx, tx, existing, lines);
  await retireDocumentsForEntities(ctx, tx, [{ entityType: 'delivery', entityId: deliveryId, activityScopes }], source);
  await tx.delete(deliveries).where(and(eq(deliveries.organizationId, ctx.organizationId), eq(deliveries.id, deliveryId)));
  await syncBiocharProductTransportLegs(ctx, tx, [...new Set(restored.map(product => product.id))]);
  capture?.(deliveryId, { ...existing, lines, allocations: rows.map(row => row.allocation) }, null);
  return { delivery: existing, activityScopes };
}

export async function deleteDelivery(ctx: OrgContext, deliveryId: string, expectedVersion: number): Promise<void> {
  requireOrgScope(ctx);
  await db.transaction(tx => deleteDeliveryInTransaction(ctx, tx, deliveryId, expectedVersion, 'form'));
}

/** Undo the newest draws first, so sibling withdrawals do not block their own deletion. */
export async function reverseDeliveryLines(ctx: OrgContext, tx: DbTransaction, trip: Delivery, lines: DeliveryLine[], edit?: { requestKey: string; removedIds: Set<string> }) {
  requireOrgScope(ctx);
  const restoredProducts: BiocharProduct[] = [];
  if (!lines.length) return restoredProducts;
  const history = await getOutputStockAllocationProjection(ctx, { deliveryId: trip.id }, tx);
  const live = liveOutputMovementPredicate(history.map(row => row.movement));
  const sequence = new Map(history.filter(row => live(row.movement)).map(row => [row.allocation.deliveryLineId, row.movement.postingSequence]));
  for (const line of [...lines].sort((a, b) => (sequence.get(a.id) ?? BigInt(0)) > (sequence.get(b.id) ?? BigInt(0)) ? -1 : 1)) {
    const rows = history.filter(row => row.allocation.deliveryLineId === line.id);
    const isLive = liveOutputMovementPredicate(rows.map(row => row.movement));
    const original = rows.find(r => isLive(r.movement))?.movement;
    if (!original) throw new SafeError('Posted delivery stock entry not found.');
    await assertOutputMovementEditable(ctx, line.storageLocationId, original.id, tx);
    const allocations = [...new Map(rows.filter(r => r.movement.id === original.id).map(r => [r.allocation.id, r.allocation])).values()];
    const productIds = [...new Set(allocations.flatMap(a => a.biocharProductId ? [a.biocharProductId] : []))].sort();
    for (const id of productIds) await tx.select({ id: biocharProducts.id }).from(biocharProducts).where(and(eq(biocharProducts.organizationId, ctx.organizationId), eq(biocharProducts.id, id))).for('update');
    const stock = await readOutputBinAllLayers(ctx, line.storageLocationId, tx, { includeArchived: true });
    await appendOutputStockReversal(ctx, tx, { original, allocations, rows, reason: edit ? `Edited delivery ${trip.code}` : `Deleted delivery ${trip.code}`, occurredAt: original.occurredAt ?? trip.deliveryDate,
      idempotencyKey: edit ? `${edit.requestKey}:line:${line.id}:reversal` : randomUUID(), basisFingerprint: stockFingerprint(stock.layers), payloadHash: stockFingerprint({ deliveryLineId: line.id, version: trip.version }), balanceBeforeDryKg: stock.allLayersDryKg });
    // The immutable movement snapshot keeps the owner identity after its nullable live link is retired.
    if (!edit || edit.removedIds.has(line.id)) await tx.update(outputStockAllocations).set({ deliveryLineId: null }).where(and(eq(outputStockAllocations.organizationId, ctx.organizationId), eq(outputStockAllocations.deliveryLineId, line.id)));
    if (productIds.length) {
      const bump = tx.update(biocharProducts).set({ version: nextVersion(biocharProducts.version), updatedAt: new Date() })
        .where(and(eq(biocharProducts.organizationId, ctx.organizationId), inArray(biocharProducts.id, productIds)));
      restoredProducts.push(...await bump.returning());
    }
  }
  return restoredProducts;
}
