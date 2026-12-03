import { deliveryComponentFigures } from "@/lib/certification/delivery-component-figures";
import type { LineSources } from "@/lib/isometric/template-observations/line-sources";
import { loadAppliedDeliveryMemberships } from "./emission-allocation-removals";
import { loadBatchProductionRelativeRemovals } from "./batch-production-relative-removals";
import { linkedFeedstockIdsOwnedElsewhere, ownedTransportFeedstockIds } from "@/lib/certification/feedstock-transport-ownership";
import { db, type DbTransaction } from "@/db";
import { emissionDeliveryShares } from "@/lib/certification/emission-delivery-shares";
import { requireOrgScope } from "@/data-access/utils";
import { getEmissionAutomaticMasses } from "@/data-access/emission-automatic-masses";
import { batchAutomaticFigures } from "@/lib/certification/batch-automatic-figures";
import type { BatchEmissionLineFacts } from "@/lib/certification/emission-lines";
import { missingFeedstockTransportIds } from "@/lib/certification/submission-readiness";
import type { OrgContext } from "@/lib/auth/server";
import { loadCreditBatchRollups } from "@/data-access/credit-batch-accounting";
import { getProductionRunsForCertification } from "@/data-access/production-runs";
import { getTransportLegsForEntities } from "@/data-access/transport-legs";
import { deliveryTripCountsForRemoval } from "@/lib/certification/delivery-vehicle-types";
import { loadBiocharDeliveryTransportLegs } from "@/data-access/biochar-delivery-transport";
import { loadBatchEmissionContributors } from "./credit-batch-emission-contributors";
import { loadCountedFailedTransportOwners } from "./production-source-manifest";
import { getFeedstockTransportOwnerBatches } from "@/data-access/feedstock-transport-ownership";
import { SafeError } from "@/lib/errors";

type AutomaticFacts = Pick<BatchEmissionLineFacts, "deliveryComponentFigures" | "automaticFigures" | "automaticSourcesWithMissingReadings" | "automaticRecordCounts" | "feedstockTransportCountedOn">;
type AutomaticOptions = { sourcesByBatch?: Record<string, LineSources>; requireDeliveryMass?: boolean; removalId?: string | null };
const unique = (ids: string[]) => [...new Set(ids)];

/** Set-based reads for all batches, including shipments not yet applied. */
export async function loadBatchesEmissionAutomaticFacts(
  ctx: OrgContext, creditBatchIds: string[], options: AutomaticOptions = {}, executor: DbTransaction | typeof db = db,
): Promise<Record<string, AutomaticFacts>> {
  requireOrgScope(ctx);
  const ids = unique(creditBatchIds);
  if (!ids.length) return {};
  const splitIds = ids.filter(id => Object.values(options.sourcesByBatch?.[id] ?? {}).some(contract => contract.vehicleTypes || contract.vehicleMappingEntry));
  const memberships = (await loadAppliedDeliveryMemberships(ctx, splitIds, executor))
    .filter(row => !options.removalId || row.removalId === options.removalId);
  const wholeTrips = memberships.length ? await loadBiocharDeliveryTransportLegs(ctx, {
    deliveryIds: unique(memberships.flatMap(row => row.deliveryId ?? [])), allClaims: true,
  }, executor) : [];
  const byDelivery = new Map(wholeTrips.map(leg => [leg.id, leg]));
  const tripsByBatch = new Map<string, Set<typeof wholeTrips[number]>>();
  for (const { creditBatchId, deliveryId, removalId } of memberships) {
    const leg = deliveryId && byDelivery.get(deliveryId);
    if (!leg || !deliveryTripCountsForRemoval(leg.claimedByRemovalId ?? null, removalId)) continue;
    const trips = tripsByBatch.get(creditBatchId) ?? new Set();
    trips.add(leg);
    tripsByBatch.set(creditBatchId, trips);
  }
  const splitFigures = new Map(splitIds.map(id => [id,
    deliveryComponentFigures(options.sourcesByBatch![id], [...(tripsByBatch.get(id) ?? [])]),
  ]));
  const rollups = await loadCreditBatchRollups(ctx, ids, { includeRunForwards: true }, executor);
  const contributors = await loadBatchEmissionContributors(ctx, ids, executor, { failedOnly: true, includeArchived: true });
  const failedContributors = Object.values(contributors).flatMap(batch => batch.failedContributors);
  const owners = await loadCountedFailedTransportOwners(ctx, failedContributors, executor,
    options.removalId !== undefined ? options.removalId : await loadBatchProductionRelativeRemovals(ctx, Object.values(rollups).map(({ batch }) => batch), executor));
  const batches = ids.map((id) => {
    const lineage = rollups[id]?.lineageFacts;
    if (!lineage) throw new SafeError("Credit batch accounting could not be loaded");
    const deliveries = emissionDeliveryShares(lineage.runForwards);
    const missing = deliveries.find((delivery) => delivery.exactWetMassKg == null);
    if (missing && options.requireDeliveryMass)
      throw new SafeError(`Delivery ${missing.code} has no load mass. Add it before submitting.`);
    const emissionRuns = [...lineage.runs, ...(contributors[id]?.failedContributors ?? [])
      .map(run => ({ id: run.runId, feedstocks: run.feedstockIds.map(feedstockId => ({ id: feedstockId, ownsTransport: owners.get(feedstockId) === run.runId })) }))];
    return { id, lineage, deliveries, missing, emissionRuns };
  });
  const runIds = unique(batches.flatMap(({ emissionRuns }) => emissionRuns.map((run) => run.id)));
  const feedstockIds = unique(batches.flatMap(({ emissionRuns }) =>
    ownedTransportFeedstockIds(emissionRuns),
  ));
  const deliveryById = new Map(batches.flatMap(({ deliveries }) =>
    deliveries.filter((delivery) => delivery.exactWetMassKg != null).map((delivery) => [delivery.id, delivery] as const),
  ));
  const [runs, feedstock, biochar] = await Promise.all([
    getProductionRunsForCertification(ctx, runIds, executor),
    getTransportLegsForEntities(ctx, "feedstock", feedstockIds, executor),
    loadBiocharDeliveryTransportLegs(ctx, [...deliveryById.values()].map((delivery) => ({
      deliveryId: delivery.id, loadMassKg: Number(delivery.exactWetMassKg!),
    })), executor),
  ]);
  const linkedFeedstockIds = unique(batches.flatMap(({ emissionRuns }) => linkedFeedstockIdsOwnedElsewhere(emissionRuns)));
  const ownerBatches = await getFeedstockTransportOwnerBatches(ctx, linkedFeedstockIds, executor);
  const exact = await getEmissionAutomaticMasses(ctx, runIds, feedstock.map((leg) => leg.id), executor);
  return Object.fromEntries(batches.map(({ id, lineage, deliveries, missing, emissionRuns }) => {
    const memberRuns = new Set(lineage.runs.map((run) => run.id));
    const memberFeedstocks = new Set(ownedTransportFeedstockIds(emissionRuns));
    const memberDeliveries = new Set(deliveries.map((delivery) => delivery.id));
    const batchRuns = runs.filter((run) => memberRuns.has(run.id));
    const legs = {
      feedstockTransportOwnedElsewhere: linkedFeedstockIdsOwnedElsewhere(emissionRuns).length > 0,
      feedstock: feedstock.filter((leg) => memberFeedstocks.has(leg.entityId)),
      biochar: biochar.filter((leg) => memberDeliveries.has(leg.id)),
      sample: [],
    };
    // A delivery can contain several batches. Retain each batch's exact load share.
    const masses = { runs: exact.runs, legs: { ...exact.legs } };
    for (const delivery of deliveries) masses.legs[delivery.id] = delivery.exactWetMassKg;
    const countedOn = legs.feedstockTransportOwnedElsewhere
      ? [...new Map(emissionRuns.flatMap((run) => run.feedstocks.flatMap((f) => ownerBatches.get(f.id) ?? []))
        .filter((owner) => owner.creditBatchId !== id).map((owner) => [owner.creditBatchId, owner] as const)).values()]
        .sort((a, b) => a.code.localeCompare(b.code))
      : [];
    const automatic = batchAutomaticFigures(batchRuns, legs, masses, runs.filter(run => contributors[id]?.failedContributors.some(contributor => contributor.runId === run.id)),
      (lineage.applications ?? []).map(application => application.sourceAllocation?.allocatedDryMassKg ?? null));
    if (missingFeedstockTransportIds([...memberFeedstocks], legs.feedstock).length > 0) {
      automatic.automaticSourcesWithMissingReadings.push("feedstock-transport");
    }
    // Unknown load mass makes the whole delivery figure unknown, never a partial sum.
    if (missing) automatic.automaticFigures["delivery-transport"] = null;
    const count = emissionRuns.length;
    const applicationCount = new Set(lineage.applications?.map((application) => application.id) ?? []).size;
    return [id, {
      ...automatic,
      deliveryComponentFigures: splitFigures.get(id),
      ...(countedOn.length ? { feedstockTransportCountedOn: countedOn } : {}),
      automaticRecordCounts: {
        "run-electricity": count, "run-genset-diesel": count, "run-startup-diesel": count,
        "feedstock-dry-mass": count, "biochar-dry-mass": memberDeliveries.size, "safety-margin": applicationCount,
        "feedstock-transport": legs.feedstock.length, "sample-transport": legs.sample.length,
        "delivery-transport": memberDeliveries.size,
        sequestration: applicationCount,
      },
    }];
  }));
}
