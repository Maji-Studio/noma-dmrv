import type { BatchLineageRunFact } from "@/data-access/credit-batch-lineage-types";
import type { ChainOfCustodyData } from "@/data-access/chain-of-custody";
import { applicationDestinationBlockerMessage, deliveryDistanceBlockerMessage, deliveryProofBlockerMessage, feedstockTransportMessage, type SubmissionLineageBlocker } from "@/lib/certification/submission-readiness";
import type { TransportCategory } from "./certify-transport-coverage";

export function collectFeedstockCodes(runs: readonly BatchLineageRunFact[]): Record<string, string> {
  return Object.fromEntries(runs.flatMap((run) =>
    run.feedstocks.map((feedstock) => [feedstock.id, feedstock.code]),
  ));
}

export function buildSubmissionLineageBlockers(
  lineages: readonly ChainOfCustodyData[],
  missingFeedstockIds: readonly string[],
  feedstockCodes: Readonly<Record<string, string>>,
  requiredTransportCategories: readonly TransportCategory[],
  countedDeliveryIds?: ReadonlySet<string>,
): SubmissionLineageBlocker[] {
  const blockers: SubmissionLineageBlocker[] = [];
  for (const id of requiredTransportCategories.includes("feedstock") ? missingFeedstockIds : []) {
    const code = feedstockCodes[id];
    const label = code ? `Feedstock ${code}` : "A feedstock";
    const transport = feedstockTransportMessage(label);
    blockers.push({
      kind: "feedstockTransport",
      instruction: transport.instruction!,
      detail: transport.message,
      fact: transport.fact,
      fixTarget: "feedstocks",
      record: { id, code: code ?? "Feedstock" },
    });
  }
  for (const { application, delivery, order } of lineages) {
    const proof = deliveryProofBlockerMessage({
      deliveryCode: delivery.code,
      proofOfDeliveryCount: delivery.proofOfDeliveryCount,
    });
    if (proof) blockers.push({ kind: "deliveryProof", instruction: proof.instruction!, detail: proof.message, fact: proof.fact, fixTarget: "deliveryEvidence", record: { id: delivery.id, code: delivery.code } });
    const destination = applicationDestinationBlockerMessage({
      applicationCode: application.code,
      // The lineage projection resolves this from the order destination.
      customerLocationId: delivery.customerLocationId ?? null,
    });
    if (destination) blockers.push({
      kind: "applicationDestination",
      instruction: destination.instruction!,
      detail: destination.message,
      fact: destination.fact,
      fixTarget: order ? "orders" : "deliveries",
      record: { id: (order ?? delivery).id, code: (order ?? delivery).code },
    });
    const distance = requiredTransportCategories.includes("biochar") && (!countedDeliveryIds || countedDeliveryIds.has(delivery.id)) ? deliveryDistanceBlockerMessage({
      deliveryCode: delivery.code,
      deliveryStatus: delivery.status,
      distanceKmOverride: delivery.distanceKmOverride ?? null,
      recordedDistanceKm: delivery.recordedDistanceKm ?? null,
    }) : null;
    if (distance) blockers.push({ kind: "deliveryDistance", instruction: distance.instruction!, detail: distance.message, fact: distance.fact, fixTarget: "deliveryDistances", record: { id: delivery.id, code: delivery.code } });
  }
  return [...new Map(blockers.map((blocker) => [
    `${blocker.fixTarget}:${blocker.record.id}:${blocker.detail}`, blocker,
  ])).values()];
}
