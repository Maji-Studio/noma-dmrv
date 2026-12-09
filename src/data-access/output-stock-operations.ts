import { isReturnedStatement } from "@/lib/record-lock";
import { assertCarbonizedProductSource } from "@/lib/storage-location-material";
import { DomainError } from '@/lib/domain-errors';
import { db, type DbTransaction } from '@/db';
import { binMovements, biocharProducts, formulations, productionRuns, storageLocations } from '@/db/schema';
import type { OrgContext } from '@/lib/auth/server';
import { ActionConflictError, SafeError } from '@/lib/errors';
import { add, classifyPlannerFailure, compare, decimal, divide, grams, kilograms, multiply, operatorStockMessage, postedWetShares, planOutputStock, rational, readRational, rationalToNumber, SubBinOverdrawError, subtract, UntickSubBinError, type OutputStockBlocking, type OutputStockLayer, type OutputStockRequest } from '@/lib/output-stock';
import { mixPileName, outputStockEventLabel } from '@/lib/output-stock/labels';
import { resolveDrawPolicy, stockModeAt, type OutputStockMode, type StockModeChange } from '@/lib/output-stock/stock-mode';
import { estimateStock, movementReestimatedLayers, planReadings, planWetRemovals, withMovement, type LayerMoistureBasis, type PlannedReading } from '@/lib/output-stock/moisture-estimate';
import { formatFacilityDateTime } from '@/lib/format-utils';
import { formatMoisturePercent, PERCENT_SCALE } from '@/lib/mass-moisture';
import { STORED_PERCENT_INPUT_STEP } from '@/schemas/helpers';
import { orderedSourcesSchema, outputStockPreviewSchema } from '@/schemas/output-stock';
import type { MatchingOutputBin, OutputStockPreview, OutputStockPreviewInput } from '@/types/output-stock';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { requestFingerprint } from './bin-movement-requests';
import { getBiocharOutputStockLayers, getLayerMoistureBases, getOutputBinStocks, getProductOutputStockLayers } from './output-stock';
import { isSubmittedLineageRow, getCertifiedLineage } from './certification-lineage-guards';
import { changedOutputLayerIds, outputLayerTarget } from './output-stock-lineage';
import { getStockModeChanges } from './output-bin-stock-mode';
import { getOutputStockFacilityTimezone } from './output-stock-dates';
import { prepareOutputCorrection } from './output-stock-corrections';
import { liveOutputMovementPredicate } from './output-stock-active-movements';
import { requireOrgScope } from './utils';

type Reader = Pick<DbTransaction, 'select'>;
export const rationalNumber = rationalToNumber;
/** Output-lane alias of the shared request digest. */
export { requestFingerprint as stockFingerprint };

type CorrectionLine = { id?: string; correctsMovementId?: string; deliveredWetMassKg: number; moisturePercent?: number; sources?: OutputStockPreviewInput['sources'] };

/** One read/plan seam shared by previews and locked writes. */
export async function prepareOutputStock(ctx: OrgContext, raw: OutputStockPreviewInput, reader: Reader = db, correctionMode: 'preview' | 'standalone' | 'group-preflight' = 'preview', requestedLines?: readonly CorrectionLine[], targetPosition?: number, restoreMovementId?: string) {
  requireOrgScope(ctx);
  const siblingDrawsBlock = correctionMode === 'standalone';
  const input = outputStockPreviewSchema.parse(raw);
  const [bin] = await reader.select().from(storageLocations).where(and(
    eq(storageLocations.organizationId, ctx.organizationId), eq(storageLocations.id, input.storageLocationId),
    eq(storageLocations.facilityId, input.facilityId), isNull(storageLocations.archivedAt)));
  if (!bin || !['biochar_bin', 'product_bin'].includes(bin.type)) throw new SafeError('Output bin not found or archived');
  const lane = bin.type === 'biochar_bin' ? 'biochar' as const : 'product' as const;
  if (input.kind === 'delivery' && lane !== 'product') throw new SafeError('Choose a product bin for delivery.');
  if (input.kind === 'production_draw' && lane !== 'biochar') throw new SafeError('Choose a biochar bin for product creation.');
  if (input.kind === 'production_draw') assertCarbonizedProductSource(bin.uncarbonized);
  const state = lane === 'biochar' ? await getBiocharOutputStockLayers(ctx, input, reader) : await getProductOutputStockLayers(ctx, input, reader);
  const anchor = input.correctsMovementId ?? restoreMovementId ?? (correctionMode === 'preview' ? requestedLines?.find(line => line.correctsMovementId)?.correctsMovementId : undefined);
  const correctionInput = anchor ? { ...input, correctsMovementId: anchor } : input;
  const correction = anchor ? await prepareOutputCorrection(ctx, correctionInput, state.layers, reader, [], siblingDrawsBlock) : null;
  let layers = correction?.layers ?? state.layers;
  const sources = input.sources ?? (input.correctsMovementId && correction ? savedSources(correction.original.inputSnapshot) : undefined);
  // A merged bin stays split before its merge, so an entry timed before it is planned as split.
  const modeChanges = await getStockModeChanges(ctx, bin.id, reader);
  const stockMode = stockModeAt(bin.stockMode, modeChanges, input.occurredAt);
  const policy = resolveDrawPolicy(stockMode, bin.drawOrder);
  let blockingMessage: string | null = null;
  if (sources && stockMode !== 'split') {
    if (input.kind !== 'delivery' || !correction || input.sources !== undefined) throw new DomainError('validation_failed', 'Only a split bin takes a sub-bin order.', { issues: [{ path: ['sources'], code: 'validation_failed', message: 'Only a split bin takes a sub-bin order.' }] });
    // Saved sub-bin readings cannot supply a measured moisture for the mixed pile.
    const merge = modeChanges.filter(change => change.to === 'mix' && change.at <= input.occurredAt)
      .sort((a, b) => a.at.localeCompare(b.at)).at(-1);
    const at = merge ? formatFacilityDateTime(merge.at, await getOutputStockFacilityTimezone(ctx, input.facilityId, reader)) : null;
    blockingMessage = at
      ? `This time is after the bin was merged on ${at}. A load drawn by sub-bin cannot move past the merge. Choose a time before it.`
      : 'This time is in a mix bin. A load drawn by sub-bin must stay at a time when the bin was split.';
  }
  if (!sources && input.moisturePercent == null && !(input.kind === 'count' && input.wetMassKg === 0)) throw new SafeError('Enter the measured moisture.');
  // Reducing a loss restores its own saved provenance, even after a late intake.
  // An eligible delivery correction may intentionally use the newly known FIFO.
  const originalSolids = correction?.allocations.reduce((sum, a) => add(sum, readRational(a.basisSnapshot.solidsKg)), rational(BigInt(0)));
  const replacementSolids = input.kind === 'loss' && !sources ? multiply(decimal(input.wetMassKg), subtract(rational(BigInt(1)), divide(decimal(input.moisturePercent!), rational(BigInt(100))))) : null;
  const preserveLossSources = originalSolids && replacementSolids && compare(replacementSolids, originalSolids) <= BigInt(0);
  const planningLayers = preserveLossSources ? layers.filter(l => correction!.allocations.some(a => (a.biocharProductId ?? a.productionRunId) === l.id)) : layers;
  const events = await reader.select({ id: binMovements.id, sequence: binMovements.postingSequence, kind: binMovements.outputKind, occurredAt: binMovements.occurredAt, reason: binMovements.reason, correctsMovementId: binMovements.correctsMovementId })
    .from(binMovements).where(and(eq(binMovements.organizationId, ctx.organizationId), eq(binMovements.storageLocationId, bin.id))).orderBy(asc(binMovements.postingSequence));
  // Layer queries have no row-order contract; metadata updates may reorder them.
  // Hash the same stock identically without changing the planner's layer input.
  const fingerprintLayers = [...layers].sort((a, b) => a.id.localeCompare(b.id));
  const binFingerprint = requestFingerprint({ layers: fingerprintLayers, events: events.map(e => ({ id: e.id, sequence: e.sequence })), formulationId: bin.formulationId, stockMode, drawOrder: stockMode === 'split' ? bin.drawOrder : null, occurredAt: input.occurredAt, correctsMovementId: input.correctsMovementId });
  let basisFingerprint = binFingerprint;
  let standaloneAllocationDigest: string | undefined;
  const productCodes = lane === 'product'
    ? await reader.select({ id: biocharProducts.id, version: biocharProducts.version, code: biocharProducts.code }).from(biocharProducts).where(and(eq(biocharProducts.organizationId, ctx.organizationId), eq(biocharProducts.storageLocationId, bin.id)))
    : [];
  const codes = lane === 'product' ? productCodes
    : await reader.select({ id: productionRuns.id, code: productionRuns.code }).from(productionRuns).where(and(eq(productionRuns.organizationId, ctx.organizationId), eq(productionRuns.biocharStorageLocationId, bin.id)));
  const codeMap = new Map(codes.map(row => [row.id, row.code]));
  const runCodes = await reader.select({ id: productionRuns.id, code: productionRuns.code }).from(productionRuns).where(and(eq(productionRuns.organizationId, ctx.organizationId), eq(productionRuns.facilityId, input.facilityId)));
  const runMap = new Map(runCodes.map(row => [row.id, row.code]));
  let plan: ReturnType<typeof planOutputStock> | null = null;
  blockingMessage ??= correction && input.kind === 'delivery'
    ? await deliveryTimeCrossingMessage(ctx, input, correction.original, events, reader, correction.siblingMovementIds) : null;
  const correctionBlockingMessage = blockingMessage;
  // Typed twin of blockingMessage for API callers: a shortage, or a request to change.
  let blocking: OutputStockBlocking | null = blockingMessage ? { kind: 'invalid_request' } : null;
  const request: OutputStockRequest = input.kind === 'count'
    ? { kind: 'count', wetKg: input.wetMassKg, moisturePercent: input.moisturePercent ?? undefined }
    : sources ? { kind: 'ordered', wetKg: input.wetMassKg, sources }
      : { kind: 'wet', wetKg: input.wetMassKg, moisturePercent: input.moisturePercent! };
  const siblingReplacements = new Map<string, string[]>();
  const preceding: { request: OutputStockRequest; plan: ReturnType<typeof planOutputStock> }[] = [];
  let refusedPosition: number | undefined;
  try {
    const savedDraws = correction?.siblings?.map(line => ({ id: line.id,
      deliveredWetMassKg: line.deliveredWetMassKg, moisturePercent: line.moistureContentPercent ?? undefined }));
    // The standalone writer has the same single target as the position-aware preview.
    const ordered: readonly CorrectionLine[] | undefined = requestedLines ?? (savedDraws?.length ? savedDraws :
      correction?.deliveryLineId ? [{ id: correction.deliveryLineId, deliveredWetMassKg: input.wetMassKg }] : undefined);
    if (!blockingMessage && input.kind === 'delivery' && ordered && (ordered.length > 1 || correction)) {
      const index = targetPosition ?? (correction ? ordered.findIndex(line => line.id === correction.deliveryLineId) : -1);
      if (!ordered[index]) throw new SafeError('Select the order to preview its draw.');
      const draws = ordered.map((line, position) => ({ line, position })).filter(({ line }) => correction || !line.id);
      const target = draws.findIndex(draw => draw.position === index);
      if (target < 0) throw new SafeError('Select a changed order to preview its draw.');
      const requests = draws.map(({ line }, drawIndex) => {
        if (drawIndex === target) return request;
        const original = line.id ? correction?.liveByLine.get(line.id) : undefined;
        const readings = line.sources ?? savedSources(original?.inputSnapshot ?? null);
        const wetKg = line.deliveredWetMassKg;
        if (readings) return { kind: 'ordered', wetKg, sources: readings } as const;
        const moisturePercent = line.moisturePercent ?? correction?.siblings?.find(saved => saved.id === line.id)?.moistureContentPercent
          ?? (typeof original?.inputSnapshot?.moisturePercent === 'number' ? original.inputSnapshot.moisturePercent : undefined);
        if (moisturePercent == null) throw new SafeError('Enter the measured moisture.');
        return { kind: 'wet', wetKg, moisturePercent } as const;
      });
      if (requests.length > 1 || correction) basisFingerprint = requestFingerprint({ basisFingerprint: binFingerprint, requests, target, lineIds: draws.map(({ line }) => line.id ?? null) });
      if (!correction && target > 0 && correctionMode === 'group-preflight') {
        try {
          standaloneAllocationDigest = requestFingerprint(planOutputStock(planningLayers, input.occurredAt, request, policy).allocations);
        } catch (error) {
          if (!(error instanceof RangeError)) throw error;
        }
      }
      let remaining = planningLayers;
      for (const [index, draw] of requests.entries()) {
        refusedPosition = draws[index].position;
        const next = planOutputStock(remaining, input.occurredAt, draw, policy);
        refusedPosition = undefined;
        const lineId = draws[index].line.id;
        if (lineId) siblingReplacements.set(lineId, next.allocations.map(a => a.layerId));
        if (index === target) {
          layers = remaining;
          plan = next;
        } else if (!plan) preceding.push({ request: draw, plan: next });
        remaining = next.remainingLayers;
        if (index === target && (!correction || correctionMode === 'group-preflight')) break;
      }
    } else if (!blockingMessage) {
      plan = planOutputStock(planningLayers, input.occurredAt, request, policy);
    }
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    plan = null;
    // A draw through every sub-bin the bin holds is short of the bin, not of its last sub-bin.
    const held = planningLayers.filter(l => l.placedAt <= input.occurredAt && l.remainingSolidsKg && l.remainingSolidsKg.numerator > BigInt(0));
    const drawsWholeBin = Boolean(sources) && held.every(l => sources!.some(s => s.layerId === l.id));
    blockingMessage = (drawsWholeBin && error instanceof SubBinOverdrawError ? null : subBinMessage(error, codeMap)) ?? operatorStockMessage(error instanceof SubBinOverdrawError ? 'Insufficient exact dry solids' : error.message);
    blocking = classifyPlannerFailure(error, { storageLocationId: bin.id, lane, drawsWholeBin });
  }
  // A grouped replacement is checked with its final layers after restoring all sibling draws.
  if (correction && plan && correctionMode !== 'group-preflight') await prepareOutputCorrection(ctx, correctionInput, state.layers, reader, siblingReplacements.get(correction.deliveryLineId ?? "") ?? plan.allocations.map(a => a.layerId), siblingDrawsBlock, siblingReplacements);
  const before = planOutputStock(layers, input.occurredAt, { kind: 'count', wetKg: 0 });
  const beforeDryKg = Number(kilograms(layers.filter(l => l.placedAt <= input.occurredAt).reduce((sum, l) => sum + grams(l.remainingDryBiocharKg), BigInt(0))));
  const beforeSolidsKg = rationalNumber(before.expectedSolidsKg);
  const removedSolids = plan?.allocations.reduce((sum, a) => add(sum, a.solidsKg), rational(BigInt(0))) ?? rational(BigInt(0));
  const afterSolidsKg = rationalNumber(subtract(before.expectedSolidsKg, removedSolids));
  // A draw from several sub-bins has no single reading; its overall moisture is 1 − solids ÷ wet.
  const moisture = sources ? (plan ? (1 - rationalNumber(removedSolids) / input.wetMassKg) * PERCENT_SCALE : null) : input.moisturePercent ?? null;
  // A removal takes its wet mass from the wet stock and leaves the bin's
  // moisture as it was, unless wet would fall below solids and needs re-estimating.
  const ignoreMovementIds = correction?.restoredMovementIds;
  let bases = await getLayerMoistureBases(ctx, bin, correction?.layers ?? state.layers, reader, { ignoreMovementIds });
  let nextSequence = (events.at(-1)?.sequence ?? BigInt(0)) + BigInt(1);
  for (const prior of preceding) {
    bases = bases.map(b => ({ ...b, remainingSolidsKg: prior.plan.remainingLayers.find(l => l.id === b.layerId)?.remainingSolidsKg ?? b.remainingSolidsKg }));
    bases = withMovement(bases, { readings: planReadings(prior.request, prior.plan, input.occurredAt), removals: planWetRemovals(prior.plan) },
      input.occurredAt, nextSequence++, input.kind, stockMode);
  }
  // Every layer after the draw, not only the planning subset a reduced loss restores: a count describes them all.
  const afterLayers = layers.map(l => plan?.remainingLayers.find(a => a.id === l.id) ?? l);
  const readings = plan ? planReadings(request, { remainingLayers: afterLayers }, input.occurredAt) : [];
  const drawnBases = plan ? bases.map(basis => ({ ...basis, remainingSolidsKg: plan!.remainingLayers.find(l => l.id === basis.layerId)?.remainingSolidsKg ?? basis.remainingSolidsKg })) : bases;
  const afterBases = withMovement(drawnBases, { readings, removals: plan ? planWetRemovals(plan) : [] }, input.occurredAt, nextSequence, input.kind, stockMode);
  const estimateBefore = estimateStock(bases, input.occurredAt);
  const estimateAfter = estimateStock(afterBases, input.occurredAt);
  // A count of a mix bin describes the whole pile, so the change names the pile, not each batch.
  const moistureReset = resetChange(drawnBases, afterBases, readings, input.occurredAt, codeMap, stockMode === 'mix' ? mixPileName(bin.name) : null);
  const layerViews = (viewLayers: OutputStockLayer[], viewBases: LayerMoistureBasis[]) => viewLayers.filter(l => l.placedAt <= input.occurredAt).sort((a, b) => a.placedAt.localeCompare(b.placedAt) || (a.postingSequence < b.postingSequence ? -1 : 1)).map(l => ({
    layerId: l.id, code: codeMap.get(l.id) ?? l.id, dryMassKg: Number(l.remainingDryBiocharKg),
    wetMassKg: layerWetKg(viewBases, l, input.occurredAt),
    runs: l.runs.map(r => ({ productionRunId: r.productionRunId, code: runMap.get(r.productionRunId) ?? r.productionRunId, dryMassKg: Number(r.remainingDryKg) })),
  }));
  // Rule 19: a backdated mix entry leaves later removals' saved shares alone; name them, at facility time.
  const calculatedWithout = async () => {
    // Any entry, even one timed while the bin was split, changes the pile later mix removals drew from.
    const later = laterMixRemovals(events, input, bin.stockMode, modeChanges);
    if (!later.length) return [];
    const zone = await getOutputStockFacilityTimezone(ctx, input.facilityId, reader);
    return later.map(e => ({ id: e.id, occurredAt: e.occurredAt, label: `${e.label} (${formatFacilityDateTime(e.occurredAt, zone)})` }));
  };
  const [formulation] = bin.formulationId ? await reader.select({ name: formulations.name }).from(formulations).where(and(eq(formulations.organizationId, ctx.organizationId), eq(formulations.id, bin.formulationId))) : [];
  const reestimatedLayers = plan ? movementReestimatedLayers(afterBases, input.occurredAt, nextSequence)
    .map(layer => ({ ...layer, name: codeMap.get(layer.layerId) ?? layer.layerId })) : [];
  const reestimatedMoisture = reestimatedLayers[0]?.moisturePercent;
  const wetShares = postedWetShares(plan?.allocations ?? [], input.wetMassKg);
  const preview: OutputStockPreview = {
    ...(correctionMode === 'preview' && targetPosition !== undefined && refusedPosition !== undefined ? { refusedPosition } : {}),
    expectedProductVersions: Object.fromEntries(productCodes.map(row => [row.id, row.version])),
    basisFingerprint, storageLocationId: bin.id, binName: bin.name, binCode: bin.code, formulationName: formulation?.name ?? null, lane, beforeDryKg,
    beforeAllocations: layerViews(layers, bases), afterAllocations: layerViews(afterLayers, afterBases),
    afterDryKg: beforeDryKg - Number(plan?.drawnDryKg ?? 0), beforeSolidsKg, afterSolidsKg,
    removedSolidsKg: rationalNumber(removedSolids), removedDryKg: Number(plan?.drawnDryKg ?? 0), removedWetKg: input.kind === 'count' ? null : input.wetMassKg,
    movementMoisturePercent: moisture, beforeEstimatedWetKg: estimateBefore.wetKg,
    afterEstimatedWetKg: plan ? estimateAfter.wetKg : estimateBefore.wetKg,
    moistureEstimate: { moisturePercent: estimateBefore.moisturePercent, wetKg: estimateBefore.wetKg, basis: estimateBefore.basis },
    reestimate: reestimatedLayers.length && estimateAfter.wetKg !== null
      ? { moisturePercent: reestimatedLayers.every(layer => layer.moisturePercent === reestimatedMoisture) ? reestimatedMoisture : null,
        layers: reestimatedLayers, stayWetKg: estimateAfter.wetKg, staySolidsKg: afterSolidsKg,
        stayDryKg: beforeDryKg - Number(plan!.drawnDryKg) } : null,
    moistureReset, stockMode,
    calculatedWithout: await calculatedWithout(),
    discrepancySolidsKg: plan ? rationalNumber(plan.discrepancySolidsKg) : 0,
    allocations: plan?.allocations.map((a, i) => ({ layerId: a.layerId, code: codeMap.get(a.layerId) ?? a.layerId,
      dryMassKg: Number(a.dryKg), wetMassKg: wetShares[i] === null ? null : Number(wetShares[i]),
      runs: a.runs.map(r => ({ productionRunId: r.productionRunId, code: runMap.get(r.productionRunId) ?? r.productionRunId, dryMassKg: Number(r.dryKg) })) })) ?? [], blockingMessage,
  };
  // A single-draw preview can still authorize the same exact allocations under the original bin basis.
  const matchingBinFingerprint = !correction && plan && (!preceding.length || standaloneAllocationDigest === requestFingerprint(plan.allocations))
    ? binFingerprint : undefined;
  return { input, bin, lane, layers, plan, matchingBinFingerprint, preview, blocking, correctionBlockingMessage, correction, sources, readings, policy };
}

const REMOVAL_KINDS: ReadonlySet<string> = new Set(['delivery', 'loss', 'count', 'production_draw', 'product_draw', 'replacement']);
const CODED_REASON_KINDS: ReadonlySet<string> = new Set(['delivery', 'production_draw']);

/** A delivery replacement stays on the same side of every live draw, loss and count in its bin. */
async function deliveryTimeCrossingMessage(ctx: OrgContext, input: OutputStockPreviewInput,
  original: typeof binMovements.$inferSelect,
  events: readonly { id: string; kind: string | null; sequence: bigint; occurredAt: Date | null; reason: string; correctsMovementId: string | null }[],
  reader: Reader, siblingMovementIds?: Set<string>): Promise<string | null> {
  requireOrgScope(ctx);
  const movements = events.map(event => ({ ...event, outputKind: event.kind }));
  const isLive = liveOutputMovementPredicate(movements);
  const originalTime = original.occurredAt!.getTime();
  const replacementTime = new Date(input.occurredAt).getTime();
  // A correction that keeps the time (mass or moisture only) moves nothing; real dependencies are refused elsewhere.
  if (replacementTime === originalTime) return null;
  const crossed = movements.find(event => {
    if (event.id === original.id || siblingMovementIds?.has(event.id) || !event.kind || !REMOVAL_KINDS.has(event.kind) || !event.occurredAt || !isLive(event)) return false;
    const time = event.occurredAt.getTime();
    const beforeOriginal = time < originalTime || (time === originalTime && event.sequence < original.postingSequence);
    // The new posting sequence sorts after every existing entry at this instant.
    const beforeReplacement = time <= replacementTime;
    return beforeOriginal !== beforeReplacement;
  });
  if (!crossed) return null;
  const at = formatFacilityDateTime(crossed.occurredAt!, await getOutputStockFacilityTimezone(ctx, input.facilityId, reader));
  const label = CODED_REASON_KINDS.has(crossed.kind!) && crossed.reason ? crossed.reason : outputStockEventLabel(crossed.kind!);
  return `This time moves the delivery past ${label} (${at}). Choose a time on the same side of that entry.`;
}

/**
 * Posted mix-pile removals timed after this entry. Their saved shares were
 * calculated without it and stay as posted (ADR 0030); the operator is told
 * which ones. A reversed removal and the entry being corrected no longer count.
 */
function laterMixRemovals(events: readonly { id: string; kind: string | null; occurredAt: Date | null; reason: string; correctsMovementId: string | null }[],
  input: OutputStockPreviewInput, mode: OutputStockMode, changes: readonly StockModeChange[]): { id: string; label: string; occurredAt: string }[] {
  const reversed = new Set(events.filter(e => e.kind === 'reversal').map(e => e.correctsMovementId));
  return events.filter(e => e.kind && REMOVAL_KINDS.has(e.kind) && e.occurredAt && e.id !== input.correctsMovementId && !reversed.has(e.id))
    .map(e => ({ id: e.id, kind: e.kind!, reason: e.reason, occurredAt: e.occurredAt!.toISOString() }))
    .filter(e => e.occurredAt > input.occurredAt && stockModeAt(mode, changes, e.occurredAt) === 'mix')
    // Deliveries and product draws name their record ("Delivery D-0012"); other reasons are free text.
    .map(e => ({ id: e.id, label: CODED_REASON_KINDS.has(e.kind) && e.reason ? e.reason : outputStockEventLabel(e.kind), occurredAt: e.occurredAt }));
}

/** One layer's wet stock, wet in minus wet out, or null when its wet mass is unknown. */
function layerWetKg(bases: readonly LayerMoistureBasis[], layer: OutputStockLayer, at: string): number | null {
  const basis = bases.find(b => b.layerId === layer.id);
  return basis ? estimateStock(bases, at, new Set([basis.layerId])).wetKg : null;
}

/**
 * The stock a movement's readings reset, before and after: the same remaining
 * solids at their previous estimate, then at the reading. Null when nothing
 * the readings describe is left in the bin, or when the reading matches the
 * estimate as shown: the reading is still saved, but an unchanged pair is noise.
 */
function resetChange(drawn: readonly LayerMoistureBasis[], after: readonly LayerMoistureBasis[], readings: readonly PlannedReading[], at: string, codes: Map<string, string>, pileName: string | null): OutputStockPreview['moistureReset'] {
  const ids = new Set(readings.map(reading => reading.layerId));
  if (!ids.size) return null;
  const previous = estimateStock(drawn, at, ids);
  const next = estimateStock(after, at, ids);
  if (previous.moisturePercent !== null && formatMoisturePercent(previous.moisturePercent) === formatMoisturePercent(next.moisturePercent)) return null;
  return {
    layerCodes: pileName ? [pileName] : [...ids].map(id => codes.get(id) ?? id),
    before: { moisturePercent: previous.moisturePercent, wetKg: previous.wetKg },
    after: { moisturePercent: next.moisturePercent, wetKg: next.wetKg },
  };
}

const STORED_PERCENT_PRECISION = 1 / STORED_PERCENT_INPUT_STEP;

/** A derived overall moisture at the precision a stored percent keeps. */
export function storedOverallMoisture(preview: OutputStockPreview): number | null {
  const moisture = preview.movementMoisturePercent;
  return moisture == null ? null : Math.round(moisture * STORED_PERCENT_PRECISION) / STORED_PERCENT_PRECISION;
}

/** The moisture a posting saves: the reading, or a split draw's overall 1 − solids ÷ wet across its sub-bins. */
export function postedMoisturePercent(prepared: { sources?: unknown; input: { moisturePercent?: number | null }; preview: OutputStockPreview }): number | null {
  return prepared.sources ? storedOverallMoisture(prepared.preview) : prepared.input.moisturePercent ?? null;
}

/** The order and readings an ordered draw was posted with, or undefined for a FIFO draw. */
export function savedSources(inputSnapshot: Record<string, unknown> | null) {
  const parsed = orderedSourcesSchema.safeParse(inputSnapshot?.sources);
  return parsed.success ? parsed.data : undefined;
}

/** Split-bin refusals name the sub-bin the operator has to act on. */
function subBinMessage(error: RangeError, codes: Map<string, string>): string | null {
  if (error instanceof UntickSubBinError) {
    const code = codes.get(error.layerId) ?? error.layerId;
    return `This load is used up before it reaches ${code}. Untick ${code}.`;
  }
  if (error instanceof SubBinOverdrawError) {
    const code = codes.get(error.layerId) ?? error.layerId;
    return `This load holds more dry solids than ${code} holds by the records. Check the mass and moisture in the source record.`;
  }
  return null;
}
export async function previewOutputStock(ctx: OrgContext, input: OutputStockPreviewInput, requestedLines?: readonly CorrectionLine[], targetPosition?: number, restoreMovementId?: string): Promise<OutputStockPreview> {
  requireOrgScope(ctx);
  try {
    return await db.transaction(async tx => {
      const prepared = await prepareOutputStock(ctx, input, tx, 'preview', requestedLines, targetPosition, restoreMovementId);
      if (prepared.correction && prepared.plan) {
        // The same layers the posting guards (decision 51), readings included.
        const targets = (await changedOutputLayerIds(ctx, tx, prepared)).map(layerId => outputLayerTarget(prepared.lane, layerId));
        const lineage = (await Promise.all(targets.map(target => getCertifiedLineage(ctx, tx, target)))).flat();
        if (prepared.correction.deliveryId) lineage.push(...await getCertifiedLineage(ctx, tx, { entityType: 'delivery', entityId: prepared.correction.deliveryId }));
        const blockers = lineage.filter(isSubmittedLineageRow).map(row => {
          const statement = row.recordLockRemoval.statements.find(statement => !isReturnedStatement(statement));
          return { entity: statement ? 'ghgStatement' : 'removal', id: statement?.id ?? row.removalId, code: statement ? 'GHG Statement' : 'Removal' };
        });
        if (blockers.length) return { ...prepared.preview, blockingMessage: 'Correction blocked by certification. Open the linked artifact to review its dependencies.', blockers: [...new Map(blockers.map(b => [b.id, b])).values()] };
      }
      return prepared.preview;
    }, { isolationLevel: "repeatable read" });
  } catch (error) {
    if (!(error instanceof ActionConflictError) && !(error instanceof DomainError && error.code === "certification_locked")) throw error;
    // Only the current balance is shown. A correction that replays saved
    // readings carries none of its own, so its balance is read as a zero count.
    const balanceInput = input.moisturePercent == null ? { ...input, sources: undefined, kind: 'count' as const, wetMassKg: 0 } : { ...input, sources: undefined };
    const preview = (await prepareOutputStock(ctx, { ...balanceInput, correctsMovementId: undefined })).preview;
    return { ...preview, discrepancySolidsKg: 0, moistureReset: null, reestimate: null, afterDryKg: preview.beforeDryKg, afterSolidsKg: preview.beforeSolidsKg, afterEstimatedWetKg: preview.beforeEstimatedWetKg, afterAllocations: preview.beforeAllocations, allocations: [], removedSolidsKg: 0, removedDryKg: 0, removedWetKg: null, blockingMessage: error instanceof DomainError && error.code === "certification_locked" ? error.message : `${error.message} Replacement balances are unavailable until this dependency is resolved.`, blockers: error.blockers ?? (error.conflict ? [error.conflict] : []) };
  }
}
export async function getMatchingOutputBins(ctx: OrgContext, input: { facilityId: string; formulationId: string }): Promise<MatchingOutputBin[]> {
  requireOrgScope(ctx);
  const [formulation] = await db.select({ id: formulations.id }).from(formulations).where(and(eq(formulations.organizationId, ctx.organizationId), eq(formulations.id, input.formulationId)));
  if (!formulation) throw new SafeError('Formulation not found');
  const bins = await db.select().from(storageLocations).where(and(eq(storageLocations.organizationId, ctx.organizationId), eq(storageLocations.facilityId, input.facilityId), eq(storageLocations.type, 'product_bin'), eq(storageLocations.formulationId, input.formulationId), isNull(storageLocations.archivedAt))).orderBy(asc(storageLocations.code));
  // Orders carry no departure moisture, so wet availability is the bin's
  // wet stock, each batch's wet in less wet out, as the bin selectors show it.
  // A bin whose layers do not resolve reads null instead of failing the list.
  const stocks = await getOutputBinStocks(ctx, bins.map(bin => bin.id));
  return bins.map(bin => {
    const stock = stocks.get(bin.id);
    return { id: bin.id, code: bin.code, name: bin.name, dryMassKg: stock?.availableDryKg ?? null, estimatedWetMassKg: stock?.estimatedWetMassKg ?? null };
  });
}
export { getOutputStockHistory } from './output-stock-history';
