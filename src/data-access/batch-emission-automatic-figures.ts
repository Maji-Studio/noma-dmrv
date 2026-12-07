import { replayArchivedBatchContributors } from "./archived-batch-failed-contributors";
import { formatUtcDate } from "@/lib/date-utils";
import { deliveryTripCountsForRemoval, countUnownedDeliveryTrips } from "@/lib/certification/delivery-vehicle-types";
import { componentTransportMagnitude, deliveryComponentLegs, deliveryComponentTrips } from "@/lib/certification/delivery-component-figures";
import { displacedDeliveryComponent, repairComponentsFromDefinition } from "@/lib/certification/certify-lineage-blockers";
import type { EntryObservation } from "@/lib/certification/emission-entry-rules";
import { effectiveContract } from "@/lib/isometric/template-observations/line-sources";
import { loadBatchProductionRelativeRemovals } from "./batch-production-relative-removals";
import { linkedFeedstockIdsOwnedElsewhere, ownedTransportFeedstockIds } from "@/lib/certification/feedstock-transport-ownership";
import { db, type DbTransaction } from "@/db";
import { loadBatchDeliveryCarriers } from "./batch-delivery-carriers";
import { requireOrgScope } from "@/data-access/utils";
import { getEmissionAutomaticMasses } from "@/data-access/emission-automatic-masses";
import { batchAutomaticFigures, zeroFigure } from "@/lib/certification/batch-automatic-figures";
import type { BatchEmissionAutomaticFacts } from "@/lib/certification/emission-lines";
import { missingFeedstockTransportIds } from "@/lib/certification/submission-readiness";
import type { OrgContext } from "@/lib/auth/server";
import { loadCreditBatchRollups } from "@/data-access/credit-batch-accounting";
import { getProductionRunsForCertification } from "@/data-access/production-runs";
import { listLinkedFeedstockTrips, getTransportLegsForEntities } from "@/data-access/transport-legs";
import { loadBiocharDeliveryTransportLegs } from "@/data-access/biochar-delivery-transport";
import { loadBatchEmissionContributors } from "./credit-batch-emission-contributors";
import { loadCountedFailedTransportOwners } from "./production-source-manifest";
import { getCompletedFeedstockTransportOwnersAtSubmission, getFeedstockTransportOwnerBatches } from "@/data-access/feedstock-transport-ownership";
import { SafeError } from "@/lib/errors";

type AutomaticOptions = {
  useArchivedSubmission?: boolean;
  applicationIdsByBatch?: Record<string, readonly string[]>;
  templatesByBatch?: Record<string, Pick<EntryObservation, "definition" | "lineSources">>;
  /** Display reads can omit displaced trips from figures while retaining them for warnings. */
  excludeDisplacedTrips?: boolean;
  requireDeliveryMass?: boolean;
  removalId?: string | null;
};
const unique = (ids: string[]) => [...new Set(ids)];

/** Set-based reads for all batches, including shipments not yet applied. */
export async function loadBatchesEmissionAutomaticFacts(
  ctx: OrgContext, creditBatchIds: string[], options: AutomaticOptions = {}, executor: DbTransaction | typeof db = db,
): Promise<Record<string, BatchEmissionAutomaticFacts>> {
  requireOrgScope(ctx);
  const ids = unique(creditBatchIds);
  if (!ids.length) return {};
  const rollups = await loadCreditBatchRollups(ctx, ids, { includeRunForwards: true }, executor);
  const contributors = await loadBatchEmissionContributors(ctx, ids, executor, { failedOnly: true });
  const batchRows = Object.values(rollups).map(({ batch }) => batch);
  const live = Object.values(contributors).flatMap(batch => batch.failedContributors);
  const replay = await replayArchivedBatchContributors(ctx, options.useArchivedSubmission ? batchRows : [], live, executor,
    options.useArchivedSubmission ? {
      facilityIds: unique(batchRows.map(batch => batch.facilityId)),
      materialIntakeIds: Object.values(rollups).flatMap(({ lineageFacts }) => lineageFacts.runs.flatMap(run => run.feedstocks.map(stock => stock.id))),
    } : undefined);
  const archivedIntakes = unique([...replay.sentTransport].flatMap(([id, sent]) =>
    rollups[id].lineageFacts.runs.flatMap(run => run.feedstocks.flatMap(stock =>
      sent.feedstockIds?.has(stock.id) === false ? [] : [stock.id]))));
  const archivedOwners = archivedIntakes.length ? await getCompletedFeedstockTransportOwnersAtSubmission(ctx, archivedIntakes,
    [...replay.sentTransport.values()].map(sent => sent.submittedAt), executor) : undefined;
  const owners = await loadCountedFailedTransportOwners(ctx, replay.liveRuns, executor,
    options.removalId !== undefined ? options.removalId : await loadBatchProductionRelativeRemovals(ctx, batchRows, executor));
  const batches = ids.map((id) => {
    const lineage = rollups[id]?.lineageFacts;
    if (!lineage) throw new SafeError("Credit batch accounting could not be loaded");
    const deliveries = [...new Map(Object.values(lineage.runForwards ?? {}).flat()
      .flatMap(product => product.deliveries.map(delivery => [delivery.id, delivery] as const))).values()];
    const sent = replay.sentTransport.get(id);
    const historicalOwners = sent && archivedOwners?.get(sent.submittedAt.getTime());
    const materialRuns = lineage.runs.map(run => ({ ...run, feedstocks: run.feedstocks.map(stock => {
      const owner = sent ? historicalOwners?.get(stock.id) : stock.ownsTransport ? run.id : undefined;
      return { id: stock.id, ownsTransport: sent?.feedstockIds?.has(stock.id) !== false &&
        replay.transportOwner(stock.id, owner) === run.id };
    }) }));
    const failed = replay.runs.filter(run => run.creditBatchId === id);
    const emissionRuns = [...materialRuns, ...failed
      .map(run => ({ id: run.runId, feedstocks: run.feedstockIds.map(feedstockId => ({ id: feedstockId, ownsTransport: replay.transportOwner(feedstockId, owners.get(feedstockId)) === run.runId })) }))];
    return { id, lineage, deliveries, emissionRuns, failed };
  });
  const runIds = unique(batches.flatMap(({ emissionRuns }) => emissionRuns.map((run) => run.id)));
  const feedstockIds = unique(batches.flatMap(({ emissionRuns }) =>
    ownedTransportFeedstockIds(emissionRuns),
  ));
  const deliveryIds = unique(batches.flatMap(batch => batch.deliveries.map(delivery => delivery.id)));
  const { carriers, awaiting, notHeld, noEligibleRemoval } = await loadBatchDeliveryCarriers(ctx, deliveryIds, executor, options.removalId);
  const removalByDelivery = new Map(deliveryIds.map(id => [id, carriers.get(id)?.removalId]));
  const [runs, feedstock, biochar] = await Promise.all([
    getProductionRunsForCertification(ctx, runIds, executor),
    getTransportLegsForEntities(ctx, "feedstock", feedstockIds, executor),
    loadBiocharDeliveryTransportLegs(ctx, { removalByDelivery }, executor),
  ]);
  const linkedFeedstockIds = unique(batches.flatMap(({ emissionRuns }) => linkedFeedstockIdsOwnedElsewhere(emissionRuns)));
  const ownerBatches = await getFeedstockTransportOwnerBatches(ctx, linkedFeedstockIds, executor);
  for (const id of linkedFeedstockIds) {
    const owner = replay.ownerBatches.get(id);
    if (owner) ownerBatches.set(id, [owner]);
  }
  const linkedLegs = ownerBatches.size ? await listLinkedFeedstockTrips(ctx, [...ownerBatches.keys()], executor) : [];
  const tripByFeedstock = new Map(linkedLegs.map(trip => [trip.feedstockId, trip]));
  const exact = await getEmissionAutomaticMasses(ctx, runIds, feedstock.map((leg) => leg.id), executor);
  const removalId = options.removalId;
  const excluded = new Set(biochar.filter(leg => removalId !== undefined &&
    !deliveryTripCountsForRemoval(leg.transportClaimedByRemovalId ?? null, removalId)).map(leg => leg.id));
  const legById = new Map(biochar.map(leg => [leg.id, leg]));
  return Object.fromEntries(batches.map(({ id, lineage, deliveries, emissionRuns, failed }) => {
    const memberRuns = new Set(lineage.runs.map((run) => run.id));
    const memberFeedstocks = new Set(ownedTransportFeedstockIds(emissionRuns));
    const batchLegs = deliveries.flatMap(delivery => {
      const leg = legById.get(delivery.id);
      if (!leg || excluded.has(leg.id)) return [];
      return [delivery.deliveredWetMassKg === null ? { ...leg, loadMassKg: null } : leg];
    });
    const carried = deliveries.filter(delivery => {
      const carrier = carriers.get(delivery.id);
      return carrier?.creditBatchId === id && !excluded.has(delivery.id) && (!removalId || carrier.removalId === removalId);
    });
    if (options.requireDeliveryMass) {
      const missing = carried.find(delivery => delivery.deliveredWetMassKg === null);
      if (missing) throw new SafeError(`Delivery ${missing.code} has no load mass. Add it before submitting.`);
    }
    const template = options.templatesByBatch?.[id];
    const sources = template?.lineSources;
    const sentDeliveryTrips = carried.flatMap(delivery => {
      const leg = legById.get(delivery.id);
      return leg?.countedComponentId ? [{ id: delivery.id, code: delivery.code, componentId: leg.countedComponentId }] : [];
    });
    const components = options.excludeDisplacedTrips && template ? repairComponentsFromDefinition(template.definition) : undefined;
    const displacedIds = new Set(sources && components ? sentDeliveryTrips.flatMap(trip =>
      displacedDeliveryComponent(trip.componentId, sources, components) ? [trip.id] : []) : []);
    const countedDeliveries = carried.filter(delivery => !displacedIds.has(delivery.id));
    const countedIds = new Set(countedDeliveries.map(delivery => delivery.id));
    const deliveryNotHeld = deliveries.filter(delivery => notHeld.has(delivery.id)).map(delivery => delivery.id);
    const deliveryAwaitingFirstSend = deliveries.filter(delivery => awaiting.has(delivery.id)).map(delivery => delivery.id);
    const deliveryTransportCountedOn = deliveries.flatMap(delivery => {
      const carrier = carriers.get(delivery.id);
      return carrier && carrier.creditBatchId !== id && !excluded.has(delivery.id) ? [{ key: delivery.id, recordKind: "delivery" as const, recordId: delivery.id, label: delivery.code, date: carrier.date, figure: zeroFigure("delivery-transport"), deliveryId: delivery.id, creditBatchId: carrier.creditBatchId, code: carrier.code }] : [];
    });
    const batchRuns = runs.filter((run) => memberRuns.has(run.id));
    const legs = {
      feedstockTransportOwnedElsewhere: memberFeedstocks.size === 0 && linkedFeedstockIdsOwnedElsewhere(emissionRuns).length > 0,
      feedstock: feedstock.filter((leg) => memberFeedstocks.has(leg.entityId)),
      biochar: batchLegs.filter(leg => countedIds.has(leg.id)),
      sample: [],
    };
    const otherFeedstocks = linkedFeedstockIdsOwnedElsewhere(emissionRuns).flatMap(feedstockId =>
      (ownerBatches.get(feedstockId) ?? []).filter(owner => owner.creditBatchId !== id).map(owner => ({ feedstockId, ...owner })));
    const feedstockTripsCountedOn = otherFeedstocks.flatMap(owner => {
      const trip = tripByFeedstock.get(owner.feedstockId);
      // Intake deliveryDate is a UTC calendar day, matching formatCalendarDate on the intake page.
      return trip ? [{ ...owner, key: `${owner.feedstockId}:${owner.creditBatchId}`, recordKind: "feedstock" as const,
        recordId: owner.feedstockId, label: trip.code, date: formatUtcDate(trip.deliveryDate), figure: zeroFigure("feedstock-transport") }] : [];
    });
    const countedOn = [...new Map(otherFeedstocks.map(({ creditBatchId, code }) => [creditBatchId, { creditBatchId, code }])).values()]
      .sort((a, b) => a.code.localeCompare(b.code));
    const applicationIds = options.applicationIdsByBatch && new Set(options.applicationIdsByBatch[id]);
    const held = (lineage.applications ?? []).filter(application =>
      application.removalId != null && (!options.removalId || application.removalId === options.removalId) &&
      (!applicationIds || applicationIds.has(application.id)));
    const automatic = batchAutomaticFigures(batchRuns, legs, exact, runs.filter(run => failed.some(contributor => contributor.runId === run.id)),
      held.map(application => application.sourceAllocation?.allocatedDryMassKg ?? null));
    if (!countedDeliveries.length) automatic.automaticFigures["delivery-transport"] = deliveries.length ? zeroFigure("delivery-transport") : null;
    if (!held.length && (lineage.applications?.length || Number(automatic.producedDryMass?.magnitude) > 0)) {
      automatic.automaticFigures["safety-margin"] = zeroFigure("safety-margin");
      automatic.automaticFigures["biochar-dry-mass"] = zeroFigure("biochar-dry-mass");
    }
    if (missingFeedstockTransportIds([...memberFeedstocks], legs.feedstock).length > 0) {
      automatic.automaticSourcesWithMissingReadings.push("feedstock-transport");
    }
    if (countedDeliveries.some(delivery => delivery.deliveredWetMassKg === null)) automatic.automaticFigures["delivery-transport"] = null;
    const linkedIds = new Set(deliveryTransportCountedOn.map(trip => trip.deliveryId));
    const displayLegs = batchLegs.filter(leg => !displacedIds.has(leg.id))
      .map(leg => linkedIds.has(leg.id) ? { ...leg, countedComponentId: undefined } : leg);
    const componentLegs = sources && deliveryComponentLegs(sources, displayLegs);
    const contracts = Object.values(sources ?? {}).map(effectiveContract);
    const removalDeliveries = applicationIds && new Set(lineage.applications
      .filter(application => applicationIds.has(application.id)).map(application => application.delivery.id));
    const unownedDeliveryCounts = countUnownedDeliveryTrips(contracts, batchLegs.filter(leg =>
      !linkedIds.has(leg.id) && (!removalDeliveries || removalDeliveries.has(leg.id))));
    const deliveryComponentFigures = componentLegs && Object.fromEntries([...componentLegs].map(([key, selected]) => {
      const local = selected.filter(leg => countedIds.has(leg.id));
      return [key, { count: local.length, magnitude: componentTransportMagnitude(local) }];
    }));
    const deliveryComponentById = sources && Object.fromEntries(deliveryComponentTrips(sources, displayLegs).map(trip => [trip.deliveryId, trip.componentId]));
    const count = emissionRuns.length;
    const heldApplicationCount = new Set(held.map(application => application.id)).size;
    const applicationCount = new Set(lineage.applications?.map((application) => application.id) ?? []).size;
    return [id, {
      ...automatic, applicationNotHeld: unique((lineage.applications ?? []).filter(app => app.removalId == null).map(app => app.id)),
      deliveryNoEligibleRemoval: deliveries.filter(delivery => noEligibleRemoval.has(delivery.id)).map(delivery => delivery.id),
      deliveryNotHeld, deliveryAwaitingFirstSend, deliveryTransportCountedOn, feedstockTripsCountedOn,
      deliveryComponentById,
      sentDeliveryTrips: sentDeliveryTrips.map(({ code, componentId }) => ({ code, componentId })),
      unownedDeliveryCounts,
      deliveryComponentFigures,
      ...(countedOn.length ? { feedstockTransportCountedOn: countedOn } : {}),
      automaticRecordCounts: {
        "run-electricity": count, "run-genset-diesel": count, "run-startup-diesel": count,
        "feedstock-dry-mass": count, "biochar-dry-mass": heldApplicationCount, "safety-margin": heldApplicationCount,
        "feedstock-transport": legs.feedstock.length, "sample-transport": legs.sample.length,
        "delivery-transport": countedDeliveries.length,
        sequestration: applicationCount,
      },
    }];
  }));
}
