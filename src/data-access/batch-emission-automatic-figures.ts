import { loadArchivedBatchFailedContributors } from "./archived-batch-failed-contributors";
import { formatUtcDate } from "@/lib/date-utils";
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
import { getFeedstockTransportOwnerBatches } from "@/data-access/feedstock-transport-ownership";
import { SafeError } from "@/lib/errors";

type AutomaticOptions = { useArchivedSubmission?: boolean; requireDeliveryMass?: boolean; removalId?: string | null };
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
  const failedContributors = Object.values(contributors).flatMap(batch => batch.failedContributors);
  const owners = await loadCountedFailedTransportOwners(ctx, failedContributors, executor,
    options.removalId !== undefined ? options.removalId : await loadBatchProductionRelativeRemovals(ctx, Object.values(rollups).map(({ batch }) => batch), executor));
  if (options.useArchivedSubmission) {
    const archived = Object.values(rollups).map(({ batch }) => batch).filter(batch => batch.archivedAt && batch.productionEmissionsClaimedByRemovalId);
    if (archived.length) {
      const frozen = await loadArchivedBatchFailedContributors(ctx, archived, executor);
      for (const run of frozen.runs) {
        const batch = (contributors[run.creditBatchId] ??= { materialMembers: [], failedContributors: [] });
        // A batch archived without its facility can still list the run live: count it once.
        if (batch.failedContributors.some(live => live.runId === run.runId)) continue;
        batch.failedContributors.push(run);
        for (const id of run.countedFeedstocks) if (frozen.owners.get(id) === run.runId) owners.set(id, run.runId);
      }
    }
  }
  const batches = ids.map((id) => {
    const lineage = rollups[id]?.lineageFacts;
    if (!lineage) throw new SafeError("Credit batch accounting could not be loaded");
    const deliveries = [...new Map(Object.values(lineage.runForwards ?? {}).flat()
      .flatMap(product => product.deliveries.map(delivery => [delivery.id, delivery] as const))).values()];
    const emissionRuns = [...lineage.runs, ...(contributors[id]?.failedContributors ?? [])
      .map(run => ({ id: run.runId, feedstocks: run.feedstockIds.map(feedstockId => ({ id: feedstockId, ownsTransport: owners.get(feedstockId) === run.runId })) }))];
    return { id, lineage, deliveries, emissionRuns };
  });
  const runIds = unique(batches.flatMap(({ emissionRuns }) => emissionRuns.map((run) => run.id)));
  const feedstockIds = unique(batches.flatMap(({ emissionRuns }) =>
    ownedTransportFeedstockIds(emissionRuns),
  ));
  const { carriers, awaiting, notHeld, noEligibleRemoval } = await loadBatchDeliveryCarriers(ctx, unique(batches.flatMap(batch => batch.deliveries.map(delivery => delivery.id))), executor);
  const removalByDelivery = new Map([...carriers].filter(([, carrier]) => ids.includes(carrier.creditBatchId))
    .map(([deliveryId, carrier]) => [deliveryId, carrier.removalId]));
  const [runs, feedstock, biochar] = await Promise.all([
    getProductionRunsForCertification(ctx, runIds, executor),
    getTransportLegsForEntities(ctx, "feedstock", feedstockIds, executor),
    loadBiocharDeliveryTransportLegs(ctx, { removalByDelivery }, executor),
  ]);
  const linkedFeedstockIds = unique(batches.flatMap(({ emissionRuns }) => linkedFeedstockIdsOwnedElsewhere(emissionRuns)));
  const ownerBatches = await getFeedstockTransportOwnerBatches(ctx, linkedFeedstockIds, executor);
  const linkedLegs = ownerBatches.size ? await listLinkedFeedstockTrips(ctx, [...ownerBatches.keys()], executor) : [];
  const tripByFeedstock = new Map(linkedLegs.map(trip => [trip.feedstockId, trip]));
  const exact = await getEmissionAutomaticMasses(ctx, runIds, feedstock.map((leg) => leg.id), executor);
  return Object.fromEntries(batches.map(({ id, lineage, deliveries, emissionRuns }) => {
    const memberRuns = new Set(lineage.runs.map((run) => run.id));
    const memberFeedstocks = new Set(ownedTransportFeedstockIds(emissionRuns));
    const carried = deliveries.filter(delivery => carriers.get(delivery.id)?.creditBatchId === id);
    const missing = carried.find(delivery => delivery.deliveredWetMassKg === null);
    if (missing && options.requireDeliveryMass) throw new SafeError(`Delivery ${missing.code} has no load mass. Add it before submitting.`);
    const deliveryNotHeld = deliveries.filter(delivery => notHeld.has(delivery.id)).map(delivery => delivery.id);
    const deliveryAwaitingFirstSend = deliveries.filter(delivery => awaiting.has(delivery.id)).map(delivery => delivery.id);
    const deliveryTransportCountedOn = deliveries.flatMap(delivery => {
      const carrier = carriers.get(delivery.id);
      return carrier && carrier.creditBatchId !== id ? [{ key: delivery.id, recordKind: "delivery" as const, recordId: delivery.id, label: delivery.code, date: carrier.date, figure: zeroFigure("delivery-transport"), deliveryId: delivery.id, creditBatchId: carrier.creditBatchId, code: carrier.code }] : [];
    });
    const batchRuns = runs.filter((run) => memberRuns.has(run.id));
    const legs = {
      feedstockTransportOwnedElsewhere: memberFeedstocks.size === 0 && linkedFeedstockIdsOwnedElsewhere(emissionRuns).length > 0,
      feedstock: feedstock.filter((leg) => memberFeedstocks.has(leg.entityId)),
      biochar: biochar.filter((leg) => carriers.get(leg.id)?.creditBatchId === id),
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
    const held = (lineage.applications ?? []).filter(application => application.removalId != null);
    const automatic = batchAutomaticFigures(batchRuns, legs, exact, runs.filter(run => contributors[id]?.failedContributors.some(contributor => contributor.runId === run.id)),
      held.map(application => application.sourceAllocation?.allocatedDryMassKg ?? null));
    if (!carried.length) automatic.automaticFigures["delivery-transport"] = deliveries.length ? zeroFigure("delivery-transport") : null;
    if (!held.length && (lineage.applications?.length || Number(automatic.producedDryMass?.magnitude) > 0)) {
      automatic.automaticFigures["safety-margin"] = zeroFigure("safety-margin");
      automatic.automaticFigures["biochar-dry-mass"] = zeroFigure("biochar-dry-mass");
    }
    if (missingFeedstockTransportIds([...memberFeedstocks], legs.feedstock).length > 0) {
      automatic.automaticSourcesWithMissingReadings.push("feedstock-transport");
    }
    // Unknown load mass makes the whole delivery figure unknown, never a partial sum.
    if (missing) automatic.automaticFigures["delivery-transport"] = null;
    const count = emissionRuns.length;
    const heldApplicationCount = new Set(held.map(application => application.id)).size;
    const applicationCount = new Set(lineage.applications?.map((application) => application.id) ?? []).size;
    return [id, {
      ...automatic, applicationNotHeld: unique((lineage.applications ?? []).filter(app => app.removalId == null).map(app => app.id)),
      deliveryNoEligibleRemoval: deliveries.filter(delivery => noEligibleRemoval.has(delivery.id)).map(delivery => delivery.id),
      deliveryNotHeld, deliveryAwaitingFirstSend, deliveryTransportCountedOn, feedstockTripsCountedOn,
      ...(countedOn.length ? { feedstockTransportCountedOn: countedOn } : {}),
      automaticRecordCounts: {
        "run-electricity": count, "run-genset-diesel": count, "run-startup-diesel": count,
        "feedstock-dry-mass": count, "biochar-dry-mass": heldApplicationCount, "safety-margin": heldApplicationCount,
        "feedstock-transport": legs.feedstock.length, "sample-transport": legs.sample.length,
        "delivery-transport": carried.length,
        sequestration: applicationCount,
      },
    }];
  }));
}
