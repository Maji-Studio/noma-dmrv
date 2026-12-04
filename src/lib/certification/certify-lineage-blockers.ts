import { isDeliveryTransportCandidate } from "./removal-template-setup-vehicles";
import { normalizeTemplateDefinition } from "@/lib/isometric/template-observations/normalize";
import type { GhgEntryTemplate, TemplateDefinition } from "@/lib/isometric/template-observations/types";
import { formatVehicleType } from "@/schemas/vehicles";
import { removalTemplatesSettingsHref, removalTemplateSetupHref } from "./links";
import { recordHref } from "@/lib/record-links";
import { acceptsDeliveryVehicle, unownedDeliveryTrips } from "./delivery-vehicle-types";
import { effectiveContract, type LineSources } from "@/lib/isometric/template-observations/line-sources";
import { ownValue } from "@/lib/isometric/semantic-binding-catalog";
import type { BatchLineageRunFact } from "@/data-access/credit-batch-lineage-types";
import type { ChainOfCustodyData } from "@/data-access/chain-of-custody";
import { applicationDestinationBlockerMessage, deliveryDistanceBlockerMessage, deliveryProofBlockerMessage, feedstockTransportMessage, type SubmissionLineageBlocker } from "@/lib/certification/submission-readiness";
import type { TransportCategory } from "./certify-transport-coverage";

export function collectFeedstockCodes(runs: readonly BatchLineageRunFact[]): Record<string, string> {
  return Object.fromEntries(runs.flatMap((run) =>
    run.feedstocks.map((feedstock) => [feedstock.id, feedstock.code]),
  ));
}

type DeliveryMappingLeg = { id: string; vehicleType: string | null; countedComponentId?: string };

export function deliveryRepairComponents(template: GhgEntryTemplate) {
  return repairComponentsFromDefinition(normalizeTemplateDefinition(template));
}

export function repairComponentsFromDefinition(definition: TemplateDefinition) {
  return definition.groups.flatMap(group => group.components.map(component => ({
    id: component.id, name: component.displayName, eligible: isDeliveryTransportCandidate(component, group.key),
  })));
}

interface VehicleMapping {
  sources: LineSources;
  legs: readonly DeliveryMappingLeg[];
  facilityId: string;
  templateId?: string;
  components?: ReturnType<typeof deliveryRepairComponents>;
  previousNames?: ReadonlyMap<string, string>;
}

/** A null result keeps a sent trip on its frozen component. Preview also checks its vehicle against today's filter. */
export function displacedDeliveryComponent(
  componentId: string, sources: LineSources, components?: VehicleMapping["components"], vehicleType?: string | null,
) {
  const stored = ownValue(sources, componentId);
  const owner = stored && effectiveContract(stored);
  const component = components?.find(item => item.id === componentId);
  const present = components ? !!component : !!stored;
  const eligible = component?.eligible ?? present;
  if (eligible && (owner?.automaticSource === "delivery-transport" || owner?.vehicleMappingEntry) &&
    (vehicleType === undefined || acceptsDeliveryVehicle(owner.vehicleTypes, vehicleType))) return null;
  return { component, present, eligible };
}

/** Trip codes the fact names; beyond this it gives the count, and the Certify blocker list names each trip. */
const MAX_NAMED_TRIPS = 3;

/** One statement per component: the trips sent on it, and what to do once. */
export function displacedTripCopy({ codes, name, present, eligible }: {
  codes: readonly string[]; name?: string; present: boolean; eligible: boolean;
}) {
  const label = name || "a delivery transport component";
  const tail = present ? "." : ", which the Removal template no longer has.";
  const count = codes.length;
  const trips = count === 1 ? `Delivery ${codes[0]}'s trip was`
    : `${count} delivery trips${count <= MAX_NAMED_TRIPS ? ` (${codes.join(", ")})` : ""} were`;
  const fact = `${trips} sent to Isometric on ${label}${tail}`;
  const target = name || "the component";
  const instruction = eligible ? `Map a vehicle type to ${target} in the Removal template setup.`
    : present ? `Restore the delivery transport input on ${target} in Isometric.`
    : `Add ${target} back to the template in Isometric, or ask Isometric support.`;
  return { fact, instruction };
}

export function displacedTripBlockers(
  lineages: readonly ChainOfCustodyData[],
  { sources, legs, facilityId, templateId, components, previousNames }: VehicleMapping,
): SubmissionLineageBlocker[] {
  const codes = new Map(lineages.map(({ delivery }) => [delivery.id, delivery.code]));
  return legs.flatMap(leg => {
    if (!leg.countedComponentId) return [];
    const displaced = displacedDeliveryComponent(leg.countedComponentId, sources, components);
    if (!displaced) return [];
    const { component, present, eligible } = displaced;
    const code = codes.get(leg.id) ?? leg.id;
    const { fact, instruction } = displacedTripCopy({ codes: [code], name: component?.name || previousNames?.get(leg.countedComponentId), present, eligible });
    const href = eligible ? removalTemplateSetupHref(facilityId, { step: "check", templateId }) : removalTemplatesSettingsHref(facilityId);
    return [{ kind: "deliveryVehicle", vehicleCause: "displacedTrip", fact, instruction, detail: `${fact} ${instruction}`, fixTarget: "certificationTemplates",
      record: { id: leg.id, code, href } }];
  });
}

export function buildSubmissionLineageBlockers(
  lineages: readonly ChainOfCustodyData[],
  missingFeedstockIds: readonly string[],
  feedstockCodes: Readonly<Record<string, string>>,
  requiredTransportCategories: readonly TransportCategory[],
  countedDeliveryIds?: ReadonlySet<string>,
  vehicleMapping?: VehicleMapping,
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
  if (vehicleMapping) blockers.push(...displacedTripBlockers(lineages, vehicleMapping));
  const codes = new Map(lineages.map(({ delivery }) => [delivery.id, delivery.code]));
  if (vehicleMapping) {
    const contracts = Object.values(vehicleMapping.sources).map(effectiveContract);
    for (const leg of unownedDeliveryTrips(contracts, vehicleMapping.legs)) {
      const type = leg.vehicleType?.trim();
      const code = codes.get(leg.id) ?? leg.id;
      const fact = type ? `Delivery ${code} has no component for its vehicle type (${formatVehicleType(type)}).` : `Delivery ${code} has no vehicle.`;
      const instruction = type ? "Map this vehicle type in the Removal template setup." : "Select a vehicle on the delivery.";
      blockers.push({ kind: "deliveryVehicle", vehicleCause: type ? "unmappedType" : "missingVehicle", fact, instruction, detail: `${fact} ${instruction}`, fixTarget: type ? "certificationTemplates" : "deliveries", record: { id: leg.id, code, href: type ? removalTemplateSetupHref(vehicleMapping.facilityId, { step: "check", templateId: vehicleMapping.templateId }) : recordHref("delivery", leg.id, { facilityId: vehicleMapping.facilityId, mode: "edit" }) } });
    }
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
