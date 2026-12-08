import { resolveWriteActivityScopes } from "./write-activity";
import type { OperationActivity } from "@/lib/operations/activity-links";
/**
 * Create takes route topology, request and sorted advisory bin locks first.
 * Lock the union of lineage artifacts before the active facility (FOR SHARE),
 * then the destination, orders by id and bin rows by id. Revalidate lineage
 * before posting. Facility archive locks the facility before its children.
 */
import { MISSING_VALUE } from "@/lib/copy-utils";
import { deliveryStockBasis, changedDeliveryBin } from "@/lib/delivery-stock-basis";
import { canAssignSentDeliveryVehicle } from "@/lib/certification/delivery-vehicle-assignment";
import { liveOutputMovementPredicate } from './output-stock-active-movements';
import { readDeliveryApplicationHolders } from './record-lock-dependents';
import { assertRecordLockFields, assertRecordLockPaths, changedRecordFields, recordFieldEqual, withLockedFieldIssues } from '@/lib/record-lock-fields';
import { recordLocks } from '@/lib/record-lock';
import type { CaptureActivity } from "@/lib/activity-changes";
import { deliveryDistanceSnapshot } from "./delivery-distance-snapshot";
import { assertRowVersion, nextVersion } from "./row-version";
import { randomUUID } from 'node:crypto';
import { type DbTransaction } from '@/db';
import { applications, biocharProducts, outputStockAllocations, outputStockMoistureReadings, certificationSubmissions, deliveries, deliveryLines, customerLocations, drivers, facilities, orders, storageLocations, vehicles, type BiocharProduct, type BiocharProductRecord, type Delivery, type DeliveryLine, type DeliveryWithLines } from '@/db/schema';
import type { OrgContext } from '@/lib/auth/server';
import { BLOCKER_LIMIT } from '@/config/party-input';
import { deleteRefusalList, inUseDeleteRefusal } from '@/lib/delete-refusal';
import { DomainError } from '@/lib/domain-errors';
import { SafeError } from '@/lib/errors';
import { updateDeliverySchema, resolveDeliveryDistanceSource } from '@/schemas/deliveries';
import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { ALLOCATION_POLICIES } from '@/lib/output-stock/planner';
import { assertLockedLineagesAllowMutation, lockCertifiedLineageArtifacts, certifiedLineageMutationRefusal } from './certification-lineage-guards';
import { lockDeliveryOrderAndAssertBalance } from './delivery-order-balance';
import { reverseDeliveryLines } from './delivery-delete';
import { toBiocharProductRecord } from './biochar-product-record';
import { lockBinStocks } from './lock-bin-stocks';
import { assertOutputCorrectionDependencies } from './output-stock-corrections';
import { getOutputStockAllocationProjection, readOutputBinAllLayers } from './output-stock';
import { withOutputStockPostingInTransaction, findPostedOutputRequest, OUTPUT_STOCK_FUTURE_TIME_MESSAGE, type PostedOutputRequest, type OutputStockPostingOptions, recordOutputStockMovementInTransaction } from './output-stock-post';
import { prepareOutputStock, savedSources, stockFingerprint } from './output-stock-operations';
import { blockedOutputStockError, StockBasisChangedError } from './output-stock-errors';
import { lockMovementRequest } from './bin-movement-requests';
import { lockBiocharTransportRouteTopology, syncBiocharProductTransportLegs } from './transport-legs';
import { requireOrgScope } from './utils';

import { recordDeliveryInput, type deliveryLineInput, type RecordDeliveryInput } from '@/schemas/delivery-input';
import { deliveryReferenceNotFound, deliveryValidationFailed } from '@/lib/delivery-domain-errors';
import { withOutputStockErrors } from '@/lib/output-stock-domain-errors';
import { withFeedstockErrors } from '@/lib/feedstock-domain-errors';
import { resolveEventInstant } from '@/lib/operations/event-times';
import { rationalToNumber, readRational } from '@/lib/output-stock';
import { assertEventTimesNotFuture } from './future-event-time';
import { lockActiveFacilityReference } from './facility-reference-guards';
import { withAutoCodes, withUniqueCodeGuard, CODE_CONFLICT_MESSAGES } from './code-generator';

const INITIAL_DELIVERY_VERSION = 1;
const AUTO_CODE_COUNT = 1;
const allocationPolicySchema = z.enum(ALLOCATION_POLICIES);

export type CreatedDelivery = DeliveryWithLines & { savedProducts: BiocharProduct[] };
/** A mass, moisture or date edit re-posts stock, returning touched products with their new versions. */
export type UpdatedDelivery = DeliveryWithLines & { savedProducts: BiocharProductRecord[] };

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
  return rows.map(row => ({ deliveryLineId: row.deliveryLineId ?? (typeof movement.inputSnapshot?.deliveryLineId === 'string' ? movement.inputSnapshot.deliveryLineId : null), layerId: row.biocharProductId!, code: String(row.basisSnapshot.code),
    dryBiocharKg: Number(row.dryMassKg), solidsKg: rationalToNumber(readRational(row.basisSnapshot.solidsKg)),
    wetKg: row.wetMassKg === null ? null : Number(row.wetMassKg),
    moisturePercent: row.basisSnapshot.readingPercent == null ? null : Number(row.basisSnapshot.readingPercent),
    policy: allocationPolicySchema.parse(row.basisSnapshot.policy) }));
}

interface PostedDelivery {
  delivery: CreatedDelivery;
  basisFingerprint: string;
  binBasisFingerprints: Record<string, string>;
  allocations: Awaited<ReturnType<typeof deliveryAllocations>>;
}

type LineInput = z.output<typeof deliveryLineInput>;

/** A shared bin precondition covers every order in its requested draw sequence. */
function deliveryBinBasis(initial: string, draws: readonly LineInput[]) {
  if (draws.length === 1) return initial;
  return stockFingerprint({ initial, draws: draws.map(line => ({ orderId: line.orderId,
    wetKg: line.deliveredWetMassKg, moisturePercent: line.sources ? undefined : line.moisturePercent, sources: line.sources })) });
}

async function readLines(ctx: OrgContext, tx: DbTransaction, deliveryId: string) {
  requireOrgScope(ctx);
  return tx.select().from(deliveryLines).where(and(eq(deliveryLines.organizationId, ctx.organizationId),
    eq(deliveryLines.deliveryId, deliveryId))).orderBy(deliveryLines.position);
}

async function deliveryLineActivityLabels(ctx: OrgContext, tx: DbTransaction, lines: DeliveryLine[]) {
  requireOrgScope(ctx);
  const orderRows = await tx.select({ id: orders.id, code: orders.code }).from(orders)
    .where(and(eq(orders.organizationId, ctx.organizationId), inArray(orders.id, lines.map(line => line.orderId))));
  const bins = await tx.select({ id: storageLocations.id, code: storageLocations.code }).from(storageLocations)
    .where(and(eq(storageLocations.organizationId, ctx.organizationId), inArray(storageLocations.id, lines.map(line => line.storageLocationId))));
  const orderCodes = new Map(orderRows.map(row => [row.id, row.code]));
  const binCodes = new Map(bins.map(row => [row.id, row.code]));
  const sourceProducts = await tx.select({ id: biocharProducts.id, code: biocharProducts.code }).from(biocharProducts)
    .where(and(eq(biocharProducts.organizationId, ctx.organizationId), inArray(biocharProducts.storageLocationId, [...binCodes.keys()])));
  const productCodes = new Map(sourceProducts.map(row => [row.id, row.code]));
  return (snapshot: DeliveryLine[], projection: Awaited<ReturnType<typeof getOutputStockAllocationProjection>>) => {
    const rowsByLine = Map.groupBy(projection, row => row.allocation.deliveryLineId);
    return snapshot.map(line => {
      const movement = currentDeliveryMovement(rowsByLine.get(line.id) ?? []);
      const sources = savedSources(movement?.inputSnapshot ?? null);
      return { orderCode: orderCodes.get(line.orderId) ?? MISSING_VALUE.notRecorded,
        bin: binCodes.get(line.storageLocationId) ?? null, deliveredWetMassKg: line.deliveredWetMassKg,
        moisturePercent: line.moistureContentPercent, position: line.position + 1,
        sources: (sources ?? []).map(source => ({ ...source, code: productCodes.get(source.layerId) ?? MISSING_VALUE.notRecorded })) };
    });
  };
}

async function deliveryBinProductTargets(ctx: OrgContext, tx: DbTransaction, binIds: string[]) {
  requireOrgScope(ctx);
  if (!binIds.length) return [];
  const products = await tx.select({ id: biocharProducts.id }).from(biocharProducts)
    .where(and(eq(biocharProducts.organizationId, ctx.organizationId), inArray(biocharProducts.storageLocationId, binIds)));
  return products.map(({ id }) => ({ entityType: 'biocharProduct' as const, entityId: id }));
}

/** Caller holds the topology and the sorted union of bin locks. */
async function lockLineReferences(ctx: OrgContext, tx: DbTransaction, facilityId: string, customerLocationId: string, entries: [number, LineInput][]) {
  requireOrgScope(ctx);
  const lines = entries.map(([, line]) => line);
  const [location] = await tx.select().from(customerLocations).where(and(eq(customerLocations.organizationId, ctx.organizationId),
    eq(customerLocations.id, customerLocationId))).for('update');
  if (!location) throw deliveryReferenceNotFound(['customerLocationId'], 'Customer location');
  const orderRows = await tx.select().from(orders).where(and(eq(orders.organizationId, ctx.organizationId),
    inArray(orders.id, lines.map(line => line.orderId)))).orderBy(orders.id).for('update');
  const bins = await tx.select().from(storageLocations).where(and(eq(storageLocations.organizationId, ctx.organizationId),
    inArray(storageLocations.id, lines.map(line => line.storageLocationId)))).orderBy(storageLocations.id).for('update');
  for (const [position, line] of entries) {
    const order = orderRows.find(row => row.id === line.orderId);
    const bin = bins.find(row => row.id === line.storageLocationId);
    const orderPath = ['lines', position, 'orderId'];
    const binPath = ['lines', position, 'storageLocationId'];
    if (!order || order.archivedAt) throw deliveryReferenceNotFound(orderPath, 'Order');
    if (order.customerLocationId !== customerLocationId) throw deliveryValidationFailed(orderPath, `${order.code} goes to another customer location.`);
    if (order.facilityId !== facilityId) throw deliveryValidationFailed(orderPath, `${order.code} ships from another facility.`);
    if (!bin || bin.archivedAt) throw deliveryReferenceNotFound(binPath, 'Source bin');
    if (bin.type !== 'product_bin') throw deliveryValidationFailed(binPath, 'Choose a product bin.');
    if (bin.facilityId !== facilityId) throw deliveryValidationFailed(binPath, 'Source bin is in another facility.');
    if (bin.formulationId !== order.formulationId) throw deliveryValidationFailed(binPath, 'Source bin holds another formulation.');
  }
}

/** The stock writer reports fields relative to one draw. A delivery can contain several. */
async function withDeliveryLineStockErrors<T>(position: number, work: () => Promise<T>) {
  try {
    return await withOutputStockErrors(work, { shortage: ['wetMassKg'], validation: ['storageLocationId'] });
  } catch (error) {
    if (!(error instanceof DomainError)) throw error;
    const lineFields = ['sources', 'wetMassKg', 'moisturePercent', 'storageLocationId', 'basisFingerprint', 'correctsMovementId'];
    if (!error.issues.some(issue => lineFields.includes(String(issue.path[0])))) throw error;
    throw new DomainError(error.code, error.message, { ...error, cause: error.cause, issues: error.issues.map(issue =>
      lineFields.includes(String(issue.path[0])) ? { ...issue, path: ['lines', position, issue.path[0] === 'wetMassKg' ? 'deliveredWetMassKg' : issue.path[0], ...issue.path.slice(1)] } : issue) });
  }
}

async function postDeliveryLine(ctx: OrgContext, tx: DbTransaction, trip: Delivery, line: LineInput, position: number, key: string, payload: unknown, options: { expectedAllocationDigest?: string; recordedBasisFingerprint?: string; createdDelivery?: Delivery; newLineId?: string; lockedLineageKeys: ReadonlySet<string>; repost?: boolean }) {
  requireOrgScope(ctx);
  for (const [index, source] of (line.sources ?? []).entries()) {
    const path = ['lines', position, 'sources', index, 'layerId'];
    const [product] = await tx.select().from(biocharProducts).where(and(eq(biocharProducts.organizationId, ctx.organizationId), eq(biocharProducts.id, source.layerId)));
    if (!product) throw deliveryReferenceNotFound(path, 'Product');
    if (product.storageLocationId !== line.storageLocationId) throw deliveryValidationFailed(path, 'Product is in another bin.');
    if (!product.placedAt || product.placedAt > trip.deliveryDate) throw deliveryValidationFailed(path, 'Product was placed after this delivery.');
  }
  await lockDeliveryOrderAndAssertBalance(ctx, tx, { orderId: line.orderId, requestedWetKg: line.deliveredWetMassKg, linePosition: position, excludeDeliveryId: line.id ? trip.id : undefined });
  return withDeliveryLineStockErrors(position, () => withOutputStockPostingInTransaction(ctx, tx, {
    input: { storageLocationId: line.storageLocationId, facilityId: trip.facilityId, occurredAt: trip.deliveryDate.toISOString(),
      kind: 'delivery', wetMassKg: line.deliveredWetMassKg, moisturePercent: line.moisturePercent, sources: line.sources,
      basisFingerprint: line.basisFingerprint, idempotencyKey: key, reason: `Delivery ${trip.code}` },
    payload, replay: async () => { throw new SafeError('This delivery stock request has already been posted.'); },
    write: async (postingTx, post) => {
      let lineId = line.id;
      if (!lineId) {
        const [saved] = await postingTx.insert(deliveryLines).values({ id: options.newLineId, organizationId: ctx.organizationId, deliveryId: trip.id,
          customerLocationId: trip.customerLocationId, position, orderId: line.orderId,
          storageLocationId: line.storageLocationId, deliveredWetMassKg: line.deliveredWetMassKg }).returning();
        lineId = saved.id;
      }
      const result = await post({ deliveryId: trip.id, deliveryLineId: lineId, createdDelivery: options.createdDelivery, lockedLineageKeys: options.lockedLineageKeys, deliveryUpdateId: options.repost ? trip.id : undefined, expectedAllocationDigest: options.expectedAllocationDigest, recordedBasisFingerprint: options.recordedBasisFingerprint });
      await postingTx.update(deliveryLines).set({ massDryKg: result.preview.removedDryKg, moistureContentPercent: result.moisturePercent,
        ...(line.id ? { deliveredWetMassKg: line.deliveredWetMassKg, position, updatedAt: new Date(), version: nextVersion(deliveryLines.version) } : {}) })
        .where(and(eq(deliveryLines.organizationId, ctx.organizationId), eq(deliveryLines.id, lineId)));
      return result;
    },
  }));
}

function movementKey(key: string, position: number) {
  return position === 0 ? key : `${key}:line:${position}`;
}

export async function createDeliveryInTransaction(ctx: OrgContext, tx: DbTransaction, raw: CreateDeliveryInput, options: CreateDeliveryOptions = {}): Promise<PostedDelivery> {
  requireOrgScope(ctx);
  return withOutputStockErrors(() => createPostedDelivery(ctx, tx, raw, options), { validation: ['lines'] });
}

async function createPostedDelivery(ctx: OrgContext, tx: DbTransaction, raw: CreateDeliveryInput, options: CreateDeliveryOptions): Promise<PostedDelivery> {
  requireOrgScope(ctx);
  const { code, idempotencyKey, ...facts } = raw;
  const data = recordDeliveryInput.parse(facts);
  const payload = { ...data, idempotencyKey };
  await lockBiocharTransportRouteTopology(ctx, tx);
  const first = data.lines[0];
  const drawsByBin = Map.groupBy(data.lines, line => line.storageLocationId);
  const movement = await findPostedOutputRequest(ctx, tx, { idempotencyKey, payload, storageLocationId: first.storageLocationId });
  if (movement) {
    const header = movement.inputSnapshot?.createdDelivery as Delivery | undefined;
    // Postings from before delivery lines have neither snapshot field. Migration 0181 links their allocations.
    const legacy = !header && !movement.inputSnapshot?.deliveryLineId && data.lines.length === 1;
    if (!header && !legacy) throw deliveryReferenceNotFound(['lines'], 'Posted delivery');
    const trip = header ? { ...header, deliveryDate: new Date(header.deliveryDate), createdAt: new Date(header.createdAt),
      updatedAt: new Date(header.updatedAt) } : (await tx.select().from(deliveries).where(and(
      eq(deliveries.organizationId, ctx.organizationId), eq(deliveries.id, String(movement.inputSnapshot?.deliveryId)))))[0];
    if (!trip) throw deliveryReferenceNotFound(['lines'], 'Posted delivery');
    const allocations: PostedDelivery['allocations'] = [];
    const lines: DeliveryLine[] = [];
    const binBasisFingerprints: Record<string, string> = {};
    for (const [position, line] of data.lines.entries()) {
      const posted = position === 0 ? movement : await findPostedOutputRequest(ctx, tx, {
        idempotencyKey: movementKey(idempotencyKey, position), payload, storageLocationId: line.storageLocationId });
      if (!posted) throw deliveryReferenceNotFound(['lines', position], 'Posted delivery line');
      const shares = await deliveryAllocations(ctx, tx, posted);
      const snapshot = posted.inputSnapshot;
      const preview = snapshot?.preview as { basisFingerprint?: string } | undefined;
      if (preview?.basisFingerprint) binBasisFingerprints[line.storageLocationId] ??= preview.basisFingerprint;
      const id = legacy ? shares[0]?.deliveryLineId : snapshot?.deliveryLineId;
      if (typeof id !== 'string') throw deliveryReferenceNotFound(['lines', position], 'Posted delivery line');
      lines.push({ id, position, organizationId: ctx.organizationId, deliveryId: trip.id, customerLocationId: data.customerLocationId,
        orderId: line.orderId, storageLocationId: posted.storageLocationId, deliveredWetMassKg: Number(snapshot?.wetMassKg ?? line.deliveredWetMassKg),
        massDryKg: (snapshot?.preview as { removedDryKg?: number } | undefined)?.removedDryKg == null ? null
          : Number((snapshot?.preview as { removedDryKg: number }).removedDryKg),
        moistureContentPercent: snapshot?.moisturePercent == null ? null : Number(snapshot.moisturePercent),
        createdAt: posted.createdAt, updatedAt: posted.createdAt, version: INITIAL_DELIVERY_VERSION });
      allocations.push(...shares);
    }
    for (const [binId, draws] of drawsByBin) {
      if (draws.length > 1) binBasisFingerprints[binId] = deliveryBinBasis(binBasisFingerprints[binId], draws);
    }
    options.onReplay?.();
    return { delivery: { ...trip, lines, savedProducts: [] }, allocations, binBasisFingerprints, basisFingerprint: movement.basisFingerprint! };
  }
  const [order] = await tx.select().from(orders).where(and(eq(orders.organizationId, ctx.organizationId), eq(orders.id, first.orderId)));
  if (!order) throw deliveryReferenceNotFound(['lines', 0, 'orderId'], 'Order');
  const [facility] = await tx.select().from(facilities).where(and(eq(facilities.organizationId, ctx.organizationId), eq(facilities.id, order.facilityId)));
  if (!facility || facility.archivedAt) throw deliveryReferenceNotFound(['lines', 0, 'orderId'], 'Order facility');
  const binIds = data.lines.map(line => line.storageLocationId);
  await lockBinStocks(ctx, tx, binIds, { allowArchived: true });
  const targets = data.lines.map(line => ({ entityType: 'order' as const, entityId: line.orderId }));
  const productTargets = await deliveryBinProductTargets(ctx, tx, binIds);
  const keys = await withFeedstockErrors(() => lockCertifiedLineageArtifacts(ctx, tx, [...targets, ...productTargets]), 'certification_locked', ['lines']);
  await withFeedstockErrors(() => lockActiveFacilityReference(ctx, tx, facility.id), 'not_found', ['lines', 0, 'orderId']);
  await options.snapshotStock?.(tx, [...new Set(binIds)]);
  if (typeof data.deliveredAt === 'object' && !(data.deliveredAt instanceof Date)) {
    const [current] = await tx.select({ timezone: facilities.timezone }).from(facilities)
      .where(and(eq(facilities.organizationId, ctx.organizationId), eq(facilities.id, facility.id)));
    if (current.timezone !== facility.timezone) throw deliveryValidationFailed(['deliveredAt'], 'Facility time zone changed. Refresh and retry.');
  }
  await lockLineReferences(ctx, tx, facility.id, data.customerLocationId, [...data.lines.entries()]);
  for (const [position, target] of targets.entries()) {
    await withFeedstockErrors(() => assertLockedLineagesAllowMutation(ctx, tx, keys, [{ target, mutation: 'create' }]),
      'certification_locked', ['lines', position, 'orderId']);
  }
  const deliveryDate = resolveEventInstant(data.deliveredAt, facility.timezone, ['deliveredAt']);
  assertEventTimesNotFuture({ deliveredAt: deliveryDate }, { deliveredAt: OUTPUT_STOCK_FUTURE_TIME_MESSAGE }, options.now ?? new Date());
  await assertDeliveryTransportReferences(ctx, tx, data);
  // Fingerprint the initial state once per bin. A sibling draw introduces a fresh
  // movement UUID, so a fingerprint taken after that draw cannot survive a dry run.
  const bases = new Map<string, { fingerprint: string; bin: { id: string; code: string } }>();
  const allocationDigests = new Map<number, string>();
  for (const [position, line] of data.lines.entries()) {
    if (!bases.has(line.storageLocationId)) {
      const { bin, preview } = await prepareOutputStock(ctx, { storageLocationId: line.storageLocationId, facilityId: facility.id,
        occurredAt: deliveryDate.toISOString(), kind: 'count', wetMassKg: 0, moisturePercent: 0 }, tx);
      bases.set(bin.id, { fingerprint: deliveryBinBasis(preview.basisFingerprint, drawsByBin.get(bin.id)!), bin });
    }
    const basis = bases.get(line.storageLocationId)!;
    const draws = drawsByBin.get(line.storageLocationId)!;
    const planned = draws.length > 1 ? await withDeliveryLineStockErrors(position, () => prepareOutputStock(ctx, {
      ...line, wetMassKg: line.deliveredWetMassKg, facilityId: facility.id, occurredAt: deliveryDate.toISOString(), kind: 'delivery',
    }, tx, 'group-preflight', draws, draws.indexOf(line))) : null;
    // The posting validates source references before reporting stock errors. A blocked
    // grouped plan cannot authorize allocations even if an individual draw succeeds.
    if (planned) allocationDigests.set(position, stockFingerprint(planned.plan?.allocations ?? null));
    if (line.basisFingerprint && line.basisFingerprint !== basis.fingerprint && line.basisFingerprint !== planned?.preview.basisFingerprint && line.basisFingerprint !== planned?.matchingBinFingerprint)
      await withOutputStockErrors(async () => { throw new StockBasisChangedError(basis.bin); });
  }
  const binBasisFingerprints = Object.fromEntries([...bases].map(([id, basis]) => [id, basis.fingerprint]));
  const basisFingerprint = deliveryStockBasis(binBasisFingerprints);
  if (data.basisFingerprint && data.basisFingerprint !== basisFingerprint) {
    const changed = changedDeliveryBin(data.basisFingerprint, binBasisFingerprints);
    const basis = changed && bases.get(changed);
    if (basis) throw new StockBasisChangedError(basis.bin);
    throw new DomainError("stock_basis_changed", "The source bins changed. Refresh the preview and try again.");
  }
  const insert = async (deliveryCode: string, writeTx: DbTransaction) => {
    const values = { organizationId: ctx.organizationId, facilityId: facility.id, customerLocationId: data.customerLocationId,
      code: deliveryCode, deliveryDate, vehicleId: data.vehicleId, driverId: data.driverId,
      distanceSource: resolveDeliveryDistanceSource(data.distanceKmOverride ?? null, data.distanceSource) ?? null,
      distanceKmOverride: data.distanceKmOverride ?? null, distanceNote: data.distanceNote || null };
    const [trip] = await writeTx.insert(deliveries).values({ ...values, ...await deliveryDistanceSnapshot(ctx, writeTx, values) }).returning();
    const allocations: PostedDelivery['allocations'] = [];
    const products = new Map<string, BiocharProduct>();
    for (const [position, line] of data.lines.entries()) {
      const posted = await postDeliveryLine(ctx, writeTx, trip, { ...line, basisFingerprint: undefined }, position, movementKey(idempotencyKey, position), payload, { expectedAllocationDigest: allocationDigests.get(position), lockedLineageKeys: keys, recordedBasisFingerprint: basisFingerprint, createdDelivery: position === 0 ? trip : undefined });
      for (const product of posted.savedProducts) products.set(product.id, product);
      allocations.push(...await deliveryAllocations(ctx, writeTx, posted.movement));
    }
    await syncBiocharProductTransportLegs(ctx, writeTx, [...products.keys()]);
    return { delivery: { ...trip, lines: await readLines(ctx, writeTx, trip.id), savedProducts: [...products.values()] }, allocations, basisFingerprint, binBasisFingerprints };
  };
  return code
    ? withUniqueCodeGuard(ctx, deliveries, deliveries.code, CODE_CONFLICT_MESSAGES.delivery, () => tx.transaction(savepoint => insert(code, savepoint)))
    : withAutoCodes(ctx, tx, 'DL', deliveries, deliveries.code, AUTO_CODE_COUNT, (codes, savepoint) => insert(codes[0], savepoint), CODE_CONFLICT_MESSAGES.delivery);
}

/** Both refusal comparisons and stock edits use the latest unreversed movement. */
function currentDeliveryMovement(rows: Awaited<ReturnType<typeof getOutputStockAllocationProjection>>) {
  const isLive = liveOutputMovementPredicate(rows.map(row => row.movement));
  return rows.filter(row => isLive(row.movement))
    .sort((a, b) => a.movement.postingSequence > b.movement.postingSequence ? -1 : 1)[0]?.movement;
}

export async function updateDeliveryInTransaction(ctx: OrgContext, tx: DbTransaction, deliveryId: string, raw: Omit<z.input<typeof updateDeliverySchema>, 'deliveryId'>, capture?: CaptureActivity, scope?: OperationActivity["scope"]): Promise<UpdatedDelivery> {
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
    const lines = await readLines(ctx, tx, deliveryId);
    await lockBinStocks(ctx, tx, [...lines, ...(data.lines ?? [])].map(line => line.storageLocationId), { allowArchived: true });
    const rows = await getOutputStockAllocationProjection(ctx, { deliveryId }, tx);
    const dateChanged = data.deliveryDate !== undefined && data.deliveryDate.getTime() !== snapshot.deliveryDate.getTime();
    const requested: LineInput[] = data.lines ?? lines.map(line => ({ id: line.id, orderId: line.orderId,
      storageLocationId: line.storageLocationId, deliveredWetMassKg: line.deliveredWetMassKg, moisturePercent: line.moistureContentPercent ?? undefined }));
    const savedById = new Map(lines.map(line => [line.id, line]));
    const requestedIds = new Set(requested.map(input => input.id));
    const removed = lines.filter(line => !requestedIds.has(line.id));
    const removedIds = new Set(removed.map(line => line.id));
    const movements = new Map(lines.map(line => [line.id, currentDeliveryMovement(rows.filter(row => row.allocation.deliveryLineId === line.id))]));
    const savedByBin = Map.groupBy(lines, line => line.storageLocationId);
    const requestedByBin = Map.groupBy(requested, line => line.storageLocationId);
    const editedLineIds = new Set(removedIds);
    const changedBins = new Set(removed.map(line => line.storageLocationId));
    for (const input of requested) {
      const saved = input.id ? savedById.get(input.id) : undefined;
      if (saved && (dateChanged || !recordFieldEqual('deliveredWetMassKg', saved.deliveredWetMassKg, input.deliveredWetMassKg) ||
          (input.sources ? !recordFieldEqual('sources', savedSources(movements.get(saved.id)?.inputSnapshot ?? null), input.sources)
            : input.moisturePercent !== undefined && input.moisturePercent !== saved.moistureContentPercent))) {
        changedBins.add(input.storageLocationId);
        editedLineIds.add(saved.id);
      }
    }
    // An isolated retained draw keeps its original single-entry correction and history.
    const repostBins = new Set([...changedBins].filter(binId => {
      const saved = savedByBin.get(binId) ?? [];
      const next = requestedByBin.get(binId) ?? [];
      return !(saved.length === 1 && next.length === 1 && saved[0].id === next[0].id);
    }));
    const reverse = lines.filter(line => repostBins.has(line.storageLocationId));
    const appliedCandidates = reverse.filter(line => removedIds.has(line.id) || movements.get(line.id));
    const added = requested.filter(line => !line.id);
    const stockBinIds = [...new Set([...changedBins, ...added.map(line => line.storageLocationId)])];
    // A replacement may select another layer after all siblings are restored.
    // Discover its potential artifacts now. The writer rechecks only its actual effects.
    const productTargets = await deliveryBinProductTargets(ctx, tx, stockBinIds);
    const addedTargets = added.map(line => ({ entityType: 'order' as const, entityId: line.orderId }));
    const lineageKeys = await lockCertifiedLineageArtifacts(ctx, tx, [{ entityType: 'delivery', entityId: deliveryId }, ...addedTargets, ...productTargets]);
    const changes = {
      ...data, deliveryId: undefined,
      distanceSource: resolveDeliveryDistanceSource(data.distanceKmOverride === undefined && data.distanceSource !== undefined ? snapshot.distanceKmOverride : data.distanceKmOverride, data.distanceSource),
      distanceNote: data.distanceNote === '' ? null : data.distanceNote,
    };
    await withFeedstockErrors(() => lockActiveFacilityReference(ctx, tx, snapshot.facilityId), 'not_found', ['deliveryId']);
    const [existing] = await tx.select().from(deliveries).where(and(eq(deliveries.organizationId, ctx.organizationId), eq(deliveries.id, deliveryId))).for('update');
    if (!existing || existing.archivedAt) throw deliveryReferenceNotFound(['deliveryId'], 'Delivery');
    assertRowVersion({ entity: "delivery", id: deliveryId, expectedVersion: data.expectedVersion, actualVersion: existing.version });
    const previousLines = lines.map(line => {
      const sources = movements.get(line.id)?.inputSnapshot?.sources;
      return { id: line.id, orderId: line.orderId, storageLocationId: line.storageLocationId, deliveredWetMassKg: line.deliveredWetMassKg,
        moisturePercent: line.moistureContentPercent, sources: sources ?? undefined };
    });
    const comparableChanges = { ...changes, lines: data.lines?.map(line => {
      const before = previousLines.find(saved => saved.id === line.id);
      return { id: line.id, orderId: line.orderId, storageLocationId: line.storageLocationId, deliveredWetMassKg: line.deliveredWetMassKg,
        moisturePercent: line.sources ? before?.moisturePercent : line.moisturePercent ?? before?.moisturePercent, sources: line.sources ?? before?.sources };
    }) };
    const explainLock = async <T>(work: () => Promise<T>) => {
      try {
        return await withLockedFieldIssues(work, { ...existing, lines: previousLines }, comparableChanges);
      } catch (error) {
        if (!(error instanceof DomainError) || !error.issues.some(issue => issue.path[0] === 'lines')) throw error;
        const details = comparableChanges.lines?.flatMap((line, position) => {
          const before = previousLines[position];
          if (!before || before.id !== line.id) return [['lines', position]];
          return changedRecordFields(before, line, [], true).map(([field]) => ['lines', position, field]);
        }) ?? [];
        throw new DomainError(error.code, error.message, { ...error, issues: error.issues.flatMap(issue =>
          issue.path[0] === 'lines' && details.length ? details.map(path => ({ ...issue, path })) : [issue]) });
      }
    };
    const refusal = await explainLock(() => withFeedstockErrors(async () => {
      const locked = await certifiedLineageMutationRefusal(ctx, tx, lineageKeys, { target: { entityType: 'delivery', entityId: deliveryId }, mutation: 'update' });
      if (locked && (!data.vehicleId || snapshot.vehicleId !== null)) throw locked;
      return locked;
    }, 'certification_locked', ['deliveryId']));
    if (refusal) {
      const previous = { ...existing, lines: previousLines };
      const reservationId = existing.transportReservedBySubmissionId;
      const [reservation] = reservationId ? await tx.select().from(certificationSubmissions)
        .where(and(eq(certificationSubmissions.organizationId, ctx.organizationId), eq(certificationSubmissions.id, reservationId))) : [];
      if (!canAssignSentDeliveryVehicle(existing, reservation) ||
        changedRecordFields(previous, comparableChanges, ['vehicleId'], true).length) {
        await explainLock(() => withFeedstockErrors(async () => { throw refusal; },
          'certification_locked', ['deliveryId']));
      }
    }
    if (data.customerLocationId !== undefined && data.customerLocationId !== existing.customerLocationId)
      throw deliveryValidationFailed(['customerLocationId'], 'The customer location of a posted delivery cannot be changed.');
    if (data.facilityId !== undefined && data.facilityId !== existing.facilityId)
      throw deliveryValidationFailed(['facilityId'], 'The facility of a posted delivery cannot be changed.');
    for (const [position, input] of data.lines?.entries() ?? []) {
      if (!input.id) continue;
      const saved = savedById.get(input.id);
      if (!saved) throw deliveryReferenceNotFound(['lines', position, 'id'], 'Delivery line');
      if (!input.sources && input.moisturePercent === undefined && !recordFieldEqual('deliveredWetMassKg', saved.deliveredWetMassKg, input.deliveredWetMassKg))
        throw deliveryValidationFailed(['lines', position, 'moisturePercent'], 'Enter the measured moisture.');
      if (saved.orderId !== input.orderId || saved.storageLocationId !== input.storageLocationId)
        throw deliveryValidationFailed(['lines', position], 'The order and source bin are fixed once saved. Remove the order and add it again.');
    }
    if (addedTargets.length) await withFeedstockErrors(() => assertLockedLineagesAllowMutation(ctx, tx, lineageKeys,
      addedTargets.map(target => ({ target, mutation: 'create' }))), 'certification_locked', ['lines']);
    // Both isolated corrections and group reversals undo original allocations and readings.
    const replacedMovements = new Map(lines.filter(line => changedBins.has(line.storageLocationId))
      .flatMap(line => {
        const movement = movements.get(line.id);
        return movement ? [[movement.id, removedIds.has(line.id)] as const] : [];
      }));
    if (replacedMovements.size) {
      const readings = await tx.select({ movementId: outputStockMoistureReadings.movementId, biocharProductId: outputStockMoistureReadings.biocharProductId }).from(outputStockMoistureReadings)
        .where(and(eq(outputStockMoistureReadings.organizationId, ctx.organizationId), inArray(outputStockMoistureReadings.movementId, [...replacedMovements.keys()])));
      const originalEffects = [...readings, ...rows.filter(row => replacedMovements.has(row.movement.id)).map(row => row.allocation)];
      const affected = new Map<string, 'delete' | 'update'>();
      for (const effect of originalEffects) {
        if (!effect.biocharProductId || affected.get(effect.biocharProductId) === 'delete') continue;
        affected.set(effect.biocharProductId, replacedMovements.get(effect.movementId) ? 'delete' : 'update');
      }
      await withFeedstockErrors(() => assertLockedLineagesAllowMutation(ctx, tx, lineageKeys,
        [...affected].map(([entityId, mutation]) => ({ target: { entityType: 'biocharProduct', entityId }, mutation }))), 'certification_locked', ['lines']);
    }
    if (appliedCandidates.length) {
      const applied = await tx.select({ id: deliveryLines.id, orderCode: orders.code, binCode: storageLocations.code, applicationCode: applications.code })
        .from(deliveryLines)
        .innerJoin(storageLocations, and(eq(storageLocations.id, deliveryLines.storageLocationId), eq(storageLocations.organizationId, ctx.organizationId)))
        .innerJoin(applications, and(eq(applications.deliveryLineId, deliveryLines.id), eq(applications.organizationId, ctx.organizationId)))
        .innerJoin(orders, and(eq(orders.id, deliveryLines.orderId), eq(orders.organizationId, ctx.organizationId)))
        .where(and(eq(deliveryLines.organizationId, ctx.organizationId), inArray(deliveryLines.id, appliedCandidates.map(line => line.id))))
        .orderBy(deliveryLines.position, applications.code);
      const blocked = applied.map(row => ({ ...row, position: removedIds.has(row.id) ? savedById.get(row.id)!.position :
        requested.findIndex(input => input.id === row.id) })).sort((a, b) => a.position - b.position)[0];
      if (blocked) {
        const codes = applied.filter(row => row.id === blocked.id).map(row => row.applicationCode);
        const names = deleteRefusalList(codes.slice(0, BLOCKER_LIMIT), codes.length);
        const application = `${names} ${codes.length === 1 ? 'uses' : 'use'} ${blocked.orderCode}`;
        const remove = `Delete ${codes.length === 1 ? 'it' : 'them'} first`;
        const binId = savedById.get(blocked.id)!.storageLocationId;
        const changedSibling = !editedLineIds.has(blocked.id) && savedByBin.get(binId)?.find(line => editedLineIds.has(line.id));
        let message = `${application} on this delivery. ${remove}, or leave the order unchanged.`;
        if (changedSibling) {
          const [order] = await tx.select({ code: orders.code }).from(orders)
            .where(and(eq(orders.organizationId, ctx.organizationId), eq(orders.id, changedSibling.orderId)));
          message = `Changing ${order.code} re-draws bin ${blocked.binCode} in order. This bin also supplies ${blocked.orderCode}. ${application}. ${remove} or leave ${order.code} unchanged.`;
        }
        throw inUseDeleteRefusal(
          message,
          ['lines', blocked.position], { code: 'certification_locked' },
        );
      }
    }
    const holders = (await readDeliveryApplicationHolders(ctx, tx, [deliveryId])).map(row => ({ ...row, kind: 'application' }));
    assertRecordLockFields(recordLocks.delivery({ removals: [], dependents: holders }), existing, { ...changes, lines: undefined });
    for (const [position, line] of comparableChanges.lines?.entries() ?? []) {
      const dependents = holders.filter(holder => holder.lineId === line.id);
      const before = previousLines.find(saved => saved.id === line.id);
      if (!before || !dependents.length) continue;
      const blocked = changedRecordFields(before, line, [], true).map(([field]) => ['lines', position, field]);
      assertRecordLockPaths(recordLocks.delivery({ removals: [], dependents }), blocked);
    }
    const trip = { ...existing, deliveryDate: data.deliveryDate ?? existing.deliveryDate };
    if (dateChanged) assertEventTimesNotFuture({ deliveryDate: trip.deliveryDate }, { deliveryDate: OUTPUT_STOCK_FUTURE_TIME_MESSAGE }, new Date());
    const savedProducts: BiocharProductRecord[] = [];
    const distanceSnapshot = !refusal && existing.recordedDistanceKm == null
      ? await deliveryDistanceSnapshot(ctx, tx, existing) : {};
    const patch = refusal ? { vehicleId: data.vehicleId } : { ...distanceSnapshot, deliveryDate: data.deliveryDate, code: data.code, driverId: data.driverId, vehicleId: data.vehicleId, distanceKmOverride: data.distanceKmOverride,
      distanceSource: resolveDeliveryDistanceSource(data.distanceKmOverride === undefined && data.distanceSource !== undefined ? existing.distanceKmOverride : data.distanceKmOverride, data.distanceSource), distanceNote: changes.distanceNote };
    const tripChanged = changedRecordFields(existing, patch).length > 0;
    const scopeDraws = scope && stockBinIds.length > 0;
    const previousScopes = scopeDraws ? await resolveWriteActivityScopes(ctx, tx, "delivery", deliveryId,
      tripChanged ? undefined : lines.filter(line => changedBins.has(line.storageLocationId)).map(line => line.id)) : [];
    if (data.lines || dateChanged) {
      if (added.length) {
        await lockLineReferences(ctx, tx, trip.facilityId, trip.customerLocationId, [...requested.entries()].filter(([, line]) => !line.id));
      }
      if (changedBins.size) {
        const bins = await tx.select({ id: storageLocations.id, archivedAt: storageLocations.archivedAt }).from(storageLocations)
          .where(and(eq(storageLocations.organizationId, ctx.organizationId), inArray(storageLocations.id, [...changedBins])));
        for (const bin of bins.filter(row => row.archivedAt)) {
          const retained = requested.findIndex(line => line.storageLocationId === bin.id);
          const position = retained < 0 ? removed.find(line => line.storageLocationId === bin.id)!.position : retained;
          const path = ['lines', position, 'storageLocationId'];
          if (repostBins.has(bin.id)) throw deliveryReferenceNotFound(path, 'Source bin');
          throw deliveryValidationFailed(path, 'Source bin is archived. Unarchive it before editing delivery stock.');
        }
      }
      const allocationDigests = new Map<number, string>();
      for (const [position, input] of requested.entries()) {
        if (input.id && !repostBins.has(input.storageLocationId)) continue;
        const movement = input.id ? movements.get(input.id) : undefined;
        if (input.id && !movement) throw new SafeError('Posted delivery stock entry not found.');
        if (input.correctsMovementId && input.correctsMovementId !== movement?.id) throw new SafeError('This delivery was corrected. Reload it before editing it.');
        const saved = input.id ? savedById.get(input.id) : undefined;
        if (saved && !input.sources && input.moisturePercent !== undefined && input.moisturePercent !== saved.moistureContentPercent && Array.isArray(movement?.inputSnapshot?.sources))
          throw new SafeError('Edit the moisture reading for each sub-bin in this delivery.');
        const draws = requestedByBin.get(input.storageLocationId)!;
        const restore = repostBins.has(input.storageLocationId) ? movements.get(savedByBin.get(input.storageLocationId)![0].id)?.id : undefined;
        if (input.basisFingerprint || restore || draws.filter(draw => !draw.id).length > 1 || (dateChanged && movement)) {
          await withDeliveryLineStockErrors(position, async () => {
            const prepared = await prepareOutputStock(ctx, { ...input, wetMassKg: input.deliveredWetMassKg, facilityId: trip.facilityId, kind: 'delivery',
              occurredAt: trip.deliveryDate.toISOString(), correctsMovementId: movement?.id, moisturePercent: input.moisturePercent ?? saved?.moistureContentPercent }, tx, 'group-preflight', draws, draws.indexOf(input), restore);
            if (!prepared.plan || prepared.preview.blockingMessage) throw blockedOutputStockError(prepared.blocking, prepared.preview.blockingMessage ?? 'Stock cannot be allocated.');
            allocationDigests.set(position, stockFingerprint(prepared.plan.allocations));
            if (input.basisFingerprint && input.basisFingerprint !== prepared.preview.basisFingerprint && input.basisFingerprint !== prepared.matchingBinFingerprint) throw new StockBasisChangedError(prepared.bin);
          });
        }
      }
      const restoredProducts = await reverseDeliveryLines(ctx, tx, trip, reverse, { requestKey, removedIds });
      savedProducts.push(...restoredProducts.map(toBiocharProductRecord));
      if (removed.length) await tx.delete(deliveryLines).where(and(eq(deliveryLines.organizationId, ctx.organizationId), inArray(deliveryLines.id, [...removedIds])));
      for (const [position, input] of requested.entries()) {
        const movement = input.id ? movements.get(input.id) : undefined;
        if (!input.id || repostBins.has(input.storageLocationId)) {
          const lineId = input.id ?? randomUUID();
          const repost = repostBins.has(input.storageLocationId);
          const draw = { ...input, basisFingerprint: undefined,
            moisturePercent: input.moisturePercent ?? (input.id ? savedById.get(input.id)?.moistureContentPercent ?? undefined : undefined),
            sources: input.sources ?? (repost ? savedSources(movement?.inputSnapshot ?? null) : undefined) };
          const result = await postDeliveryLine(ctx, tx, trip, draw, position, `${requestKey}:line:${lineId}`,
            { deliveryId, version: existing.version, input }, { expectedAllocationDigest: allocationDigests.get(position), newLineId: lineId, lockedLineageKeys: lineageKeys, repost, recordedBasisFingerprint: input.basisFingerprint });
          // An ordered draw by another record may depend on a newly selected product alone.
          if (movement) {
            const original = rows.filter(row => row.movement.id === movement.id).map(row => row.allocation);
            const newLayers = result.preview.allocations.map(a => a.layerId).filter(id => !original.some(a => a.biocharProductId === id));
            if (newLayers.length) {
              const binRows = await getOutputStockAllocationProjection(ctx, { sourceStorageLocationId: input.storageLocationId }, tx);
              const { layers } = await readOutputBinAllLayers(ctx, input.storageLocationId, tx, { includeArchived: true });
              await assertOutputCorrectionDependencies(ctx, { facilityId: trip.facilityId, storageLocationId: input.storageLocationId },
                movement, original, binRows, layers, tx, newLayers);
            }
          }
          savedProducts.push(...result.savedProducts.map(toBiocharProductRecord));
          continue;
        }
        const line = savedById.get(input.id)!;
        const moistureChanged = !input.sources && input.moisturePercent !== undefined && input.moisturePercent !== line.moistureContentPercent;
        if (changedBins.has(line.storageLocationId)) {
          if (!movement) throw new SafeError('Posted delivery stock entry not found.');
          if (input.correctsMovementId && input.correctsMovementId !== movement.id) throw new SafeError('This delivery was corrected. Reload it before editing it.');
          if (moistureChanged && !input.sources && Array.isArray(movement.inputSnapshot?.sources)) throw new SafeError('Edit the moisture reading for each sub-bin in this delivery.');
          const result = await withDeliveryLineStockErrors(position, () => recordOutputStockMovementInTransaction(ctx, tx, {
            storageLocationId: line.storageLocationId, facilityId: trip.facilityId, kind: 'delivery',
            occurredAt: trip.deliveryDate.toISOString(), wetMassKg: input.deliveredWetMassKg, moisturePercent: input.moisturePercent ?? line.moistureContentPercent,
            sources: input.sources, correctsMovementId: movement.id, basisFingerprint: input.basisFingerprint, idempotencyKey: lines.length === 1 && requested.length === 1 ? requestKey : stockFingerprint({ requestKey, lineId: line.id }),
            reason: `Delivery ${trip.code}: mass, moisture or date edited`,
          }, { checkFormEditLock: true, deliveryUpdateId: trip.id, linePosition: position, lockedLineageKeys: lineageKeys }));
          savedProducts.push(...result.savedProducts);
        }
        if (position !== line.position) await tx.update(deliveryLines).set({ position, updatedAt: new Date(), version: nextVersion(deliveryLines.version) })
          .where(and(eq(deliveryLines.organizationId, ctx.organizationId), eq(deliveryLines.id, line.id)));
      }
    }
    const [saved] = await tx.update(deliveries).set({ ...patch, version: nextVersion(deliveries.version), updatedAt: new Date() }).where(and(eq(deliveries.organizationId, ctx.organizationId), eq(deliveries.id, deliveryId))).returning();
    const savedLines = await readLines(ctx, tx, deliveryId);
    if (scopeDraws) {
      const changedIds = savedLines.filter(line => changedBins.has(line.storageLocationId) || !savedById.has(line.id)).map(line => line.id);
      const nextScopes = await resolveWriteActivityScopes(ctx, tx, "delivery", deliveryId, tripChanged ? undefined : changedIds);
      const byBatch = Map.groupBy([...previousScopes, ...nextScopes], entry => entry.creditBatchId);
      const scopes = Array.from(byBatch, ([creditBatchId, entries]) => ({
        creditBatchId, productionRunId: entries.every(entry => entry.productionRunId === entries[0].productionRunId)
          ? entries[0].productionRunId : null,
      }));
      scope(deliveryId, scopes.length ? scopes : [{}]);
    }
    const savedRows = await getOutputStockAllocationProjection(ctx, { deliveryId }, tx);
    // A first vehicle on a sent delivery changes no derived leg (they are built with vehicle: null).
    if (!refusal) await syncBiocharProductTransportLegs(ctx, tx, [
      ...savedProducts.map(product => product.id), ...savedRows.map(row => row.allocation.biocharProductId),
    ]);
    if (capture) {
      const labels = await deliveryLineActivityLabels(ctx, tx, [...lines, ...savedLines]);
      capture(deliveryId, { ...existing, lineFacts: labels(lines, rows) },
        { ...saved, lineFacts: labels(savedLines, savedRows) });
    }
    return { ...saved, lines: savedLines, savedProducts: [...new Map(savedProducts.map(product => [product.id, product])).values()] };
  });
}
export { deleteDelivery, deleteDeliveryInTransaction } from './delivery-delete';
