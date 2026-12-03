import { loadBatchProductionRelativeRemovals } from "./batch-production-relative-removals";
import { linkedFeedstockIdsOwnedElsewhere, ownedTransportFeedstockIds } from "@/lib/certification/feedstock-transport-ownership";
import { db, type DbTransaction } from "@/db";
import { loadBatchDeliveryCarriers } from "./batch-delivery-carriers";
import { requireOrgScope } from "@/data-access/utils";
import { getEmissionAutomaticMasses } from "@/data-access/emission-automatic-masses";
import { batchAutomaticFigures } from "@/lib/certification/batch-automatic-figures";
import type { BatchEmissionLineFacts } from "@/lib/certification/emission-lines";
import { missingFeedstockTransportIds } from "@/lib/certification/submission-readiness";
import type { OrgContext } from "@/lib/auth/server";
import { loadCreditBatchRollups } from "@/data-access/credit-batch-accounting";
import { getProductionRunsForCertification } from "@/data-access/production-runs";
import { getTransportLegsForEntities } from "@/data-access/transport-legs";
import { loadBiocharDeliveryTransportLegs } from "@/data-access/biochar-delivery-transport";
import { loadBatchEmissionContributors } from "./credit-batch-emission-contributors";
import { loadCountedFailedTransportOwners } from "./production-source-manifest";
import { getFeedstockTransportOwnerBatches } from "@/data-access/feedstock-transport-ownership";
import { SafeError } from "@/lib/errors";

type AutomaticFacts = Pick<BatchEmissionLineFacts, "automaticFigures" | "automaticSourcesWithMissingReadings" | "automaticRecordCounts" | "feedstockTransportCountedOn" | "deliveryTransportCountedOn" | "deliveryNotHeld" | "deliveryAwaitingFirstSend" | "applicationNotHeld" | "feedstockTripsCountedOn" | "producedDryMass">;
type AutomaticOptions = { requireDeliveryMass?: boolean; removalId?: string | null };
const unique = (ids: string[]) => [...new Set(ids)];

/** Set-based reads for all batches, including shipments not yet applied. */
export async function loadBatchesEmissionAutomaticFacts(
  ctx: OrgContext, creditBatchIds: string[], options: AutomaticOptions = {}, executor: DbTransaction | typeof db = db,
): Promise<Record<string, AutomaticFacts>> {
  requireOrgScope(ctx);
  const ids = unique(creditBatchIds);
  if (!ids.length) return {};
  const rollups = await loadCreditBatchRollups(ctx, ids, { includeRunForwards: true }, executor);
  const contributors = await loadBatchEmissionContributors(ctx, ids, executor, { failedOnly: true });
  const failedContributors = Object.values(contributors).flatMap(batch => batch.failedContributors);
  const owners = await loadCountedFailedTransportOwners(ctx, failedContributors, executor,
    options.removalId !== undefined ? options.removalId : await loadBatchProductionRelativeRemovals(ctx, Object.values(rollups).map(({ batch }) => batch), executor));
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
  const { carriers, awaiting } = await loadBatchDeliveryCarriers(ctx, unique(batches.flatMap(batch => batch.deliveries.map(delivery => delivery.id))), executor);
  const tripsByRemoval = new Map<string, string[]>();
  for (const [deliveryId, carrier] of carriers) {
    if (!ids.includes(carrier.creditBatchId)) continue;
    const trips = tripsByRemoval.get(carrier.removalId) ?? [];
    trips.push(deliveryId);
    tripsByRemoval.set(carrier.removalId, trips);
  }
  const [runs, feedstock, wholeTrips] = await Promise.all([
    getProductionRunsForCertification(ctx, runIds, executor),
    getTransportLegsForEntities(ctx, "feedstock", feedstockIds, executor),
    Promise.all([...tripsByRemoval].map(([removalId, deliveryIds]) =>
      loadBiocharDeliveryTransportLegs(ctx, { removalId, deliveryIds }, executor))),
  ]);
  const biochar = wholeTrips.flat();
  const linkedFeedstockIds = unique(batches.flatMap(({ emissionRuns }) => linkedFeedstockIdsOwnedElsewhere(emissionRuns)));
  const ownerBatches = await getFeedstockTransportOwnerBatches(ctx, linkedFeedstockIds, executor);
  const exact = await getEmissionAutomaticMasses(ctx, runIds, feedstock.map((leg) => leg.id), executor);
  return Object.fromEntries(batches.map(({ id, lineage, deliveries, emissionRuns }) => {
    const memberRuns = new Set(lineage.runs.map((run) => run.id));
    const memberFeedstocks = new Set(ownedTransportFeedstockIds(emissionRuns));
    const carried = deliveries.filter(delivery => carriers.get(delivery.id)?.creditBatchId === id);
    const missing = carried.find(delivery => delivery.deliveredWetMassKg === null);
    if (missing && options.requireDeliveryMass) throw new SafeError(`Delivery ${missing.code} has no load mass. Add it before submitting.`);
    const deliveryNotHeld = deliveries.filter(delivery => !carriers.has(delivery.id)).map(delivery => delivery.id);
    const deliveryAwaitingFirstSend = deliveryNotHeld.filter(deliveryId => awaiting.has(deliveryId));
    const deliveryTransportCountedOn = deliveries.flatMap(delivery => {
      const carrier = carriers.get(delivery.id);
      return carrier && carrier.creditBatchId !== id ? [{ deliveryId: delivery.id, creditBatchId: carrier.creditBatchId, code: carrier.code }] : [];
    });
    const batchRuns = runs.filter((run) => memberRuns.has(run.id));
    const legs = {
      feedstockTransportOwnedElsewhere: memberFeedstocks.size === 0 && linkedFeedstockIdsOwnedElsewhere(emissionRuns).length > 0,
      feedstock: feedstock.filter((leg) => memberFeedstocks.has(leg.entityId)),
      biochar: biochar.filter((leg) => carriers.get(leg.id)?.creditBatchId === id),
      sample: [],
    };
    const feedstockTripsCountedOn = linkedFeedstockIdsOwnedElsewhere(emissionRuns).flatMap(feedstockId =>
      (ownerBatches.get(feedstockId) ?? []).filter(owner => owner.creditBatchId !== id).map(owner => ({ feedstockId, ...owner })));
    const countedOn = [...new Map(feedstockTripsCountedOn.map(({ creditBatchId, code }) => [creditBatchId, { creditBatchId, code }])).values()]
      .sort((a, b) => a.code.localeCompare(b.code));
    const held = (lineage.applications ?? []).filter(application => application.removalId != null);
    const automatic = batchAutomaticFigures(batchRuns, legs, exact, runs.filter(run => contributors[id]?.failedContributors.some(contributor => contributor.runId === run.id)),
      held.map(application => application.sourceAllocation?.allocatedDryMassKg ?? null));
    if (!carried.length) automatic.automaticFigures["delivery-transport"] = { magnitude: "0", unit: "km * tonne" };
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
