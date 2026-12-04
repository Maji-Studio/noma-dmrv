import { canAssignSentDeliveryVehicle } from "@/lib/certification/delivery-vehicle-assignment";
import { liveOutputMovementPredicate } from './output-stock-active-movements';
import { readRecordDependents } from './record-lock-dependents';
import { assertRecordLockFields, changedRecordFields, recordFieldEqual, withLockedFieldIssues } from '@/lib/record-lock-fields';
import { recordLocks } from '@/lib/record-lock';
import type { CaptureActivity } from "@/lib/activity-changes";
import { deliveryDistanceSnapshot } from "./delivery-distance-snapshot";
/**
 * Delivery create lock order: organization route topology, movement request
 * (replay exits without writes), sorted advisory bin locks, lineage artifact
 * union discovered before row locks, active facility FOR SHARE, order FOR
 * UPDATE and wet balance, then lineage revalidation without acquiring new
 * artifacts. Read the order unlocked to discover its facility and zone and
 * revalidate that relationship under the order lock.
 * Products remain locked by post after inserting the delivery. The facility
 * lock serializes archive/unarchive (facility, deliveries/products, orders),
 * so archive cannot hold a product while this writer holds its facility.
 * Topology serializes order writes, delivery updates and corrections; sorted
 * bins serialize product placement before its facility and product row locks. Bin locks are advisory, not row locks.
 * Application create takes artifacts first, then its delivery row, then FK
 * key-share locks on products and runs. It takes no topology or bin lock;
 * create never locks an existing delivery, so these writers cannot cycle.
 */
import { assertRowVersion, nextVersion } from "./row-version";
import { randomUUID } from 'node:crypto';
import { type DbTransaction } from '@/db';
import { biocharProducts, outputStockAllocations, certificationSubmissions, deliveries, drivers, facilities, orders, storageLocations, vehicles, type BiocharProduct, type BiocharProductRecord, type Delivery } from '@/db/schema';
import type { OrgContext } from '@/lib/auth/server';
import { SafeError } from '@/lib/errors';
import { updateDeliverySchema, resolveDeliveryDistanceSource } from '@/schemas/deliveries';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { ALLOCATION_POLICIES } from '@/lib/output-stock/planner';
import { assertLockedLineagesAllowMutation, lockCertifiedLineageArtifacts, certifiedLineageMutationRefusal } from './certification-lineage-guards';
import { lockDeliveryOrderAndAssertBalance } from './delivery-order-balance';
import { lockBinStock } from './lock-bin-stocks';
import { getOutputStockAllocationProjection } from './output-stock';
import { withOutputStockPostingInTransaction, findPostedOutputRequest, OUTPUT_STOCK_FUTURE_TIME_MESSAGE, type PostedOutputRequest, type OutputStockPostingOptions, recordOutputStockMovementInTransaction } from './output-stock-post';
import { lockMovementRequest } from './bin-movement-requests';
import { assertOutputMovementEditable } from './output-stock-edit-lock';
import { lockBiocharTransportRouteTopology, syncBiocharProductTransportLegs } from './transport-legs';
import { requireOrgScope } from './utils';

import { recordDeliveryInput, type RecordDeliveryInput } from '@/schemas/delivery-input';
import { deliveryReferenceNotFound, deliveryValidationFailed } from '@/lib/delivery-domain-errors';
import { withOutputStockErrors } from '@/lib/output-stock-domain-errors';
import { withFeedstockErrors } from '@/lib/feedstock-domain-errors';
import { resolveEventInstant } from '@/lib/operations/event-times';
import { rationalToNumber, readRational } from '@/lib/output-stock';
import { assertEventTimesNotFuture } from './future-event-time';
import { lockActiveFacilityReference } from './facility-reference-guards';
import { withAutoCodes, withUniqueCodeGuard, CODE_CONFLICT_MESSAGES } from './code-generator';

const AUTO_CODE_COUNT = 1;
const allocationPolicySchema = z.enum(ALLOCATION_POLICIES);

export type CreatedDelivery = Delivery & { savedProducts: BiocharProduct[] };
/** A mass, moisture or date edit re-posts stock, returning touched products with their new versions. */
export type UpdatedDelivery = Delivery & { savedProducts: BiocharProductRecord[] };

export interface CreateDeliveryInput extends RecordDeliveryInput {
  idempotencyKey: string;
  /** App-only custom code. API creates always generate it. */
  code?: string;
}
export interface CreateDeliveryOptions extends OutputStockPostingOptions { now?: Date }

async function assertDeliveryTransportReferences(ctx: OrgContext, tx: DbTransaction, data: { driverId?: string | null; vehicleId?: string | null }) {
  requireOrgScope(ctx);
  for (const [field, table] of [['driverId', drivers], ['vehicleId', vehicles]] as const) {
    if (data[field]) {
      const [reference] = await tx.select({ id: table.id }).from(table).where(and(eq(table.organizationId, ctx.organizationId), eq(table.id, data[field]!)));
      if (!reference) throw deliveryReferenceNotFound([field], field === 'driverId' ? 'Driver' : 'Vehicle');
    }
  }
}

async function deliveryAllocations(ctx: OrgContext, tx: DbTransaction, movement: PostedOutputRequest) {
  requireOrgScope(ctx);
  const rows = await tx.select().from(outputStockAllocations).where(and(eq(outputStockAllocations.organizationId, ctx.organizationId), eq(outputStockAllocations.movementId, movement.id)));
  const preview = movement.inputSnapshot?.preview as { allocations: { layerId: string }[] } | undefined;
  const order = preview?.allocations.map(allocation => allocation.layerId) ?? [];
  rows.sort((a, b) => order.indexOf(a.biocharProductId!) - order.indexOf(b.biocharProductId!));
  return rows.map(row => ({ layerId: row.biocharProductId!, code: String(row.basisSnapshot.code),
    dryBiocharKg: Number(row.dryMassKg), solidsKg: rationalToNumber(readRational(row.basisSnapshot.solidsKg)),
    wetKg: row.wetMassKg === null ? null : Number(row.wetMassKg),
    moisturePercent: row.basisSnapshot.readingPercent == null ? null : Number(row.basisSnapshot.readingPercent),
    policy: allocationPolicySchema.parse(row.basisSnapshot.policy) }));
}

interface PostedDelivery {
  delivery: CreatedDelivery;
  basisFingerprint: string;
  allocations: Awaited<ReturnType<typeof deliveryAllocations>>;
}

async function replayDelivery(ctx: OrgContext, tx: DbTransaction, movement: PostedOutputRequest): Promise<PostedDelivery> {
  requireOrgScope(ctx);
  const [delivery] = await tx.select().from(deliveries).where(and(eq(deliveries.organizationId, ctx.organizationId), eq(deliveries.id, String(movement.inputSnapshot?.deliveryId))));
  if (!delivery) throw deliveryReferenceNotFound(['orderId'], 'Posted delivery');
  return { delivery: { ...delivery, savedProducts: [] as BiocharProduct[] }, basisFingerprint: movement.basisFingerprint!, allocations: await deliveryAllocations(ctx, tx, movement) };
}

/** All reference reads and code-generation savepoints use the caller's connection. */
export async function createDeliveryInTransaction(ctx: OrgContext, tx: DbTransaction, raw: CreateDeliveryInput, options: CreateDeliveryOptions = {}): Promise<PostedDelivery> {
  requireOrgScope(ctx);
  const { code, idempotencyKey, ...facts } = raw;
  const data = recordDeliveryInput.parse(facts);
  const payload = { ...data, idempotencyKey };
  return withOutputStockErrors(async () => {
    await lockBiocharTransportRouteTopology(ctx, tx);
    const committed = await findPostedOutputRequest(ctx, tx, { idempotencyKey, payload, storageLocationId: data.storageLocationId });
    if (committed) {
      options.onReplay?.();
      return replayDelivery(ctx, tx, committed);
    }
    const [orderRead] = await tx.select().from(orders).where(and(eq(orders.organizationId, ctx.organizationId), eq(orders.id, data.orderId)));
    if (!orderRead || orderRead.archivedAt) throw deliveryReferenceNotFound(['orderId'], 'Order');
    const [facilityRead] = await tx.select().from(facilities).where(and(eq(facilities.organizationId, ctx.organizationId), eq(facilities.id, orderRead.facilityId)));
    if (!facilityRead || facilityRead.archivedAt) throw deliveryReferenceNotFound(['orderId'], 'Order facility');
    const deliveredAt = resolveEventInstant(data.deliveredAt, facilityRead.timezone, ['deliveredAt']);
    assertEventTimesNotFuture({ deliveredAt }, { deliveredAt: OUTPUT_STOCK_FUTURE_TIME_MESSAGE }, options.now ?? new Date());
    const [binRead] = await tx.select().from(storageLocations).where(and(eq(storageLocations.organizationId, ctx.organizationId), eq(storageLocations.id, data.storageLocationId)));
    if (!binRead || binRead.archivedAt) throw deliveryReferenceNotFound(['storageLocationId'], 'Source bin');
    await assertDeliveryTransportReferences(ctx, tx, data);
    const insert = (deliveryCode: string, writeTx: DbTransaction) => withOutputStockPostingInTransaction(ctx, writeTx, {
      input: { storageLocationId: data.storageLocationId, facilityId: orderRead.facilityId, occurredAt: deliveredAt.toISOString(), kind: 'delivery',
        wetMassKg: data.deliveredWetMassKg, moisturePercent: data.moisturePercent, sources: data.sources, basisFingerprint: data.basisFingerprint, idempotencyKey, reason: `Delivery ${deliveryCode}` },
      payload, locksTransportRoutes: true, replay: (replayTx, movement) => replayDelivery(ctx, replayTx, movement),
      write: async (postingTx, post) => {
        const target = { entityType: 'order' as const, entityId: data.orderId };
        const keys = await withFeedstockErrors(() => lockCertifiedLineageArtifacts(ctx, postingTx, [target]), 'certification_locked', ['orderId']);
        await withFeedstockErrors(() => lockActiveFacilityReference(ctx, postingTx, orderRead.facilityId), 'not_found', ['orderId']);
        const [lockedFacility] = await postingTx.select({ timezone: facilities.timezone }).from(facilities).where(and(eq(facilities.organizationId, ctx.organizationId), eq(facilities.id, orderRead.facilityId)));
        if (typeof data.deliveredAt === 'object' && !(data.deliveredAt instanceof Date) && lockedFacility.timezone !== facilityRead.timezone) throw deliveryValidationFailed(['deliveredAt'], 'Facility time zone changed. Refresh and retry.');
        const [order] = await postingTx.select().from(orders).where(and(eq(orders.organizationId, ctx.organizationId), eq(orders.id, data.orderId))).for('update');
        if (!order || order.archivedAt) throw deliveryReferenceNotFound(['orderId'], 'Order');
        if (order.facilityId !== orderRead.facilityId) throw deliveryValidationFailed(['orderId'], 'Order facility changed. Refresh and retry.');
        const [bin] = await postingTx.select().from(storageLocations).where(and(eq(storageLocations.organizationId, ctx.organizationId), eq(storageLocations.id, data.storageLocationId)));
        if (!bin || bin.archivedAt) throw deliveryReferenceNotFound(['storageLocationId'], 'Source bin');
        if (bin.type !== 'product_bin') throw deliveryValidationFailed(['storageLocationId'], 'Choose a product bin.');
        if (bin.facilityId !== order.facilityId) throw deliveryValidationFailed(['storageLocationId'], 'Source bin is in another facility.');
        if (bin.formulationId !== order.formulationId) throw deliveryValidationFailed(['storageLocationId'], 'Source bin holds another formulation.');
        for (const [index, source] of (data.sources ?? []).entries()) {
          const path = ['sources', index, 'layerId'];
          const [product] = await postingTx.select().from(biocharProducts).where(and(eq(biocharProducts.organizationId, ctx.organizationId), eq(biocharProducts.id, source.layerId)));
          if (!product) throw deliveryReferenceNotFound(path, 'Product');
          if (product.storageLocationId !== data.storageLocationId) throw deliveryValidationFailed(path, 'Product is in another bin.');
          if (!product.placedAt || product.placedAt > deliveredAt) throw deliveryValidationFailed(path, 'Product was placed after this delivery.');
        }
        await lockDeliveryOrderAndAssertBalance(ctx, postingTx, { orderId: order.id, requestedWetKg: data.deliveredWetMassKg });
        await withFeedstockErrors(() => assertLockedLineagesAllowMutation(ctx, postingTx, keys, [{ target, mutation: 'create' }]), 'certification_locked', ['orderId']);
        const [delivery] = await postingTx.insert(deliveries).values({ organizationId: ctx.organizationId, code: deliveryCode, orderId: order.id, facilityId: order.facilityId,
          storageLocationId: data.storageLocationId, deliveryDate: deliveredAt, status: 'delivered', deliveredWetMassKg: data.deliveredWetMassKg,
          moistureContentPercent: data.moisturePercent, driverId: data.driverId, vehicleId: data.vehicleId,
          distanceKmOverride: data.distanceKmOverride ?? null, distanceSource: resolveDeliveryDistanceSource(data.distanceKmOverride ?? null, data.distanceSource), distanceNote: data.distanceNote || null }).returning();
        const posted = await post({ deliveryId: delivery.id });
        const [saved] = await postingTx.update(deliveries).set({ version: nextVersion(deliveries.version), ...await deliveryDistanceSnapshot(ctx, postingTx, delivery), massDryKg: posted.preview.removedDryKg, moistureContentPercent: posted.moisturePercent }).where(and(eq(deliveries.organizationId, ctx.organizationId), eq(deliveries.id, delivery.id))).returning();
        await syncBiocharProductTransportLegs(ctx, postingTx, posted.preview.allocations.map(a => a.layerId));
        return { delivery: { ...saved, savedProducts: posted.savedProducts }, basisFingerprint: posted.preview.basisFingerprint, allocations: await deliveryAllocations(ctx, postingTx, posted.movement) };
      },
    }, options).catch(async (error: unknown) => {
      // Archive can finish between the unlocked discovery and the bin guard.
      // Its facility refusal still points at the only parent the caller sent.
      if (error instanceof SafeError) {
        const [facility] = await writeTx.select({ archivedAt: facilities.archivedAt }).from(facilities)
          .where(and(eq(facilities.organizationId, ctx.organizationId), eq(facilities.id, orderRead.facilityId)));
        if (facility?.archivedAt) throw deliveryReferenceNotFound(['orderId'], 'Order facility');
        const [bin] = await writeTx.select({ archivedAt: storageLocations.archivedAt }).from(storageLocations)
          .where(and(eq(storageLocations.organizationId, ctx.organizationId), eq(storageLocations.id, data.storageLocationId)));
        if (bin?.archivedAt) throw deliveryReferenceNotFound(['storageLocationId'], 'Source bin');
      }
      throw error;
    });
    return code
      ? withUniqueCodeGuard(ctx, deliveries, deliveries.code, CODE_CONFLICT_MESSAGES.delivery, () => tx.transaction(savepoint => insert(code, savepoint)))
      : withAutoCodes(ctx, tx, 'DL', deliveries, deliveries.code, AUTO_CODE_COUNT, (codes, savepoint) => insert(codes[0], savepoint), CODE_CONFLICT_MESSAGES.delivery);
  }, { shortage: ['deliveredWetMassKg'], validation: ['storageLocationId'] });
}

/** Both refusal comparisons and stock edits use the latest unreversed movement. */
function currentDeliveryMovement(rows: Awaited<ReturnType<typeof getOutputStockAllocationProjection>>) {
  const isLive = liveOutputMovementPredicate(rows.map(row => row.movement));
  return rows.filter(row => isLive(row.movement))
    .sort((a, b) => a.movement.postingSequence > b.movement.postingSequence ? -1 : 1)[0]?.movement;
}

export async function updateDeliveryInTransaction(ctx: OrgContext, tx: DbTransaction, deliveryId: string, raw: Omit<z.input<typeof updateDeliverySchema>, 'deliveryId'>, capture?: CaptureActivity): Promise<UpdatedDelivery> {
  requireOrgScope(ctx);
  return withUniqueCodeGuard(ctx, deliveries, deliveries.code, CODE_CONFLICT_MESSAGES.delivery, async () => {
    const data = updateDeliverySchema.parse({ ...raw, deliveryId });
    await assertDeliveryTransportReferences(ctx, tx, data);
    await lockBiocharTransportRouteTopology(ctx, tx);
    const requestKey = data.idempotencyKey ?? randomUUID();
    await lockMovementRequest(ctx, tx, requestKey);
    const [snapshot] = await tx.select().from(deliveries).where(and(eq(deliveries.organizationId, ctx.organizationId), eq(deliveries.id, deliveryId)));
    if (!snapshot || snapshot.archivedAt) throw deliveryReferenceNotFound(['deliveryId'], 'Delivery');
    // Topology, request, bin, artifacts, active facility, delivery.
    await lockBinStock(ctx, tx, snapshot.storageLocationId, { allowArchived: true });
    const changes = {
      ...data, deliveryId: undefined,
      distanceSource: resolveDeliveryDistanceSource(data.distanceKmOverride === undefined && data.distanceSource !== undefined ? snapshot.distanceKmOverride : data.distanceKmOverride, data.distanceSource),
      distanceNote: data.distanceNote === '' ? null : data.distanceNote,
    };
    const refusal = await withLockedFieldIssues(() => withFeedstockErrors(async () => {
      const locked = await certifiedLineageMutationRefusal(ctx, tx, { entityType: 'delivery', entityId: deliveryId }, 'update');
      if (locked && (!data.vehicleId || snapshot.vehicleId !== null)) throw locked;
      return locked;
    }, 'certification_locked', ['deliveryId']), async () => {
      const rows = await getOutputStockAllocationProjection(ctx, { deliveryId }, tx);
      return { ...snapshot, sources: currentDeliveryMovement(rows)?.inputSnapshot?.sources };
    }, changes);
    await withFeedstockErrors(() => lockActiveFacilityReference(ctx, tx, snapshot.facilityId), 'not_found', ['deliveryId']);
    const [existing] = await tx.select().from(deliveries).where(and(eq(deliveries.organizationId, ctx.organizationId), eq(deliveries.id, deliveryId))).for('update');
    if (!existing || existing.archivedAt) throw deliveryReferenceNotFound(['deliveryId'], 'Delivery');
    assertRowVersion({ entity: "delivery", id: deliveryId, expectedVersion: data.expectedVersion, actualVersion: existing.version });
    const rows = await getOutputStockAllocationProjection(ctx, { deliveryId }, tx);
    const current = currentDeliveryMovement(rows);
    if (refusal) {
      const previous = { ...existing, sources: current?.inputSnapshot?.sources };
      const reservationId = existing.transportReservedBySubmissionId;
      const [reservation] = reservationId ? await tx.select().from(certificationSubmissions)
        .where(and(eq(certificationSubmissions.organizationId, ctx.organizationId), eq(certificationSubmissions.id, reservationId))) : [];
      if (!canAssignSentDeliveryVehicle(existing, reservation) ||
        changedRecordFields(previous, changes, ['vehicleId'], true).length) {
        await withLockedFieldIssues(() => withFeedstockErrors(async () => { throw refusal; },
          'certification_locked', ['deliveryId']), previous, changes);
      }
    }
    const fields = { ...data, deliveryId: undefined };
    const lock = recordLocks.delivery({ removals: [], dependents: await readRecordDependents(ctx, tx, { entityType: 'delivery', entityId: deliveryId }) });
    for (const key of ['orderId', 'facilityId', 'storageLocationId'] as const) {
      if (data[key] !== undefined && data[key] !== existing[key]) {
        assertRecordLockFields(lock, existing, fields, 'The order, facility and source bin of a posted delivery cannot be changed.');
        throw new SafeError('The order, facility and source bin of a posted delivery cannot be changed.');
      }
    }
    assertRecordLockFields(lock, existing, fields);
    const massChanged = data.deliveredWetMassKg !== undefined && !recordFieldEqual('deliveredWetMassKg', existing.deliveredWetMassKg, data.deliveredWetMassKg);
    const moistureChanged = data.moistureContentPercent !== undefined && data.moistureContentPercent !== existing.moistureContentPercent;
    const dateChanged = data.deliveryDate !== undefined && data.deliveryDate.getTime() !== existing.deliveryDate.getTime();
    let savedProducts: BiocharProductRecord[] = [];
    const sourcesChanged = data.sources !== undefined && JSON.stringify(data.sources) !== JSON.stringify(current?.inputSnapshot?.sources);
    if (massChanged || moistureChanged || sourcesChanged || dateChanged) {
      const [bin] = await tx.select({ archivedAt: storageLocations.archivedAt }).from(storageLocations)
        .where(and(eq(storageLocations.organizationId, ctx.organizationId), eq(storageLocations.id, existing.storageLocationId)));
      if (bin?.archivedAt) throw deliveryValidationFailed(['storageLocationId'], 'Source bin is archived. Unarchive it before editing delivery stock.');
      if (!current) throw new SafeError('Posted delivery stock entry not found.');
      await assertOutputMovementEditable(ctx, existing.storageLocationId, current.id, tx);
      if (data.correctsMovementId && data.correctsMovementId !== current.id) throw new SafeError('This delivery was corrected. Reload it before editing it.');
      const savedSources = current.inputSnapshot?.sources;
      if (moistureChanged && data.sources === undefined && Array.isArray(savedSources)) throw new SafeError('Edit the moisture reading for each sub-bin in this delivery.');
      ({ savedProducts } = await recordOutputStockMovementInTransaction(ctx, tx, {
        storageLocationId: existing.storageLocationId, facilityId: existing.facilityId, kind: 'delivery',
        occurredAt: (data.deliveryDate ?? existing.deliveryDate).toISOString(), wetMassKg: data.deliveredWetMassKg === undefined ? existing.deliveredWetMassKg! : data.deliveredWetMassKg!,
        moisturePercent: data.moistureContentPercent ?? existing.moistureContentPercent, sources: data.sources,
        correctsMovementId: current.id, idempotencyKey: requestKey, basisFingerprint: data.basisFingerprint,
        reason: `Delivery ${data.code ?? existing.code}: mass, moisture or date edited`,
      }, { checkFormEditLock: true }));
    }
    const distanceSnapshot = !refusal && existing.recordedDistanceKm == null
      ? await deliveryDistanceSnapshot(ctx, tx, existing) : {};
    const patch = refusal ? { vehicleId: data.vehicleId } : { ...distanceSnapshot, code: data.code, driverId: data.driverId, vehicleId: data.vehicleId, distanceKmOverride: data.distanceKmOverride,
      distanceSource: resolveDeliveryDistanceSource(data.distanceKmOverride === undefined && data.distanceSource !== undefined ? existing.distanceKmOverride : data.distanceKmOverride, data.distanceSource), distanceNote: changes.distanceNote };
    const [saved] = await tx.update(deliveries).set({ ...patch, version: nextVersion(deliveries.version), updatedAt: new Date() }).where(and(eq(deliveries.organizationId, ctx.organizationId), eq(deliveries.id, deliveryId))).returning();
    const savedRows = await getOutputStockAllocationProjection(ctx, { deliveryId }, tx);
    // A first vehicle on a sent delivery changes no derived leg (they are built with vehicle: null).
    if (!refusal) await syncBiocharProductTransportLegs(ctx, tx, [...new Set(savedRows.flatMap(r => r.allocation.biocharProductId ? [r.allocation.biocharProductId] : []))]);
    capture?.(deliveryId, { ...existing, allocations: rows.map(row => row.allocation) }, { ...saved, allocations: savedRows.map(row => row.allocation) });
    return { ...saved, savedProducts };
  });
}
export { deleteDelivery, deleteDeliveryInTransaction } from './delivery-delete';
