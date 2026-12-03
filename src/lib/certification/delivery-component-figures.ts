import { acceptsDeliveryVehicle, normalizeVehicleTypes } from "./delivery-vehicle-types";
import { aggregateBiocharTransportMassDistance, type TransportLegsByCategory } from "@/lib/isometric/utils/aggregation";
import { effectiveContract, type LineSources } from "@/lib/isometric/template-observations/line-sources";

export interface DeliveryComponentFigure { magnitude: number | null; count: number }
export type DeliveryComponentFigures = Record<string, DeliveryComponentFigure>;

export function deliveryFilterKey(types: readonly string[]) {
  return JSON.stringify(normalizeVehicleTypes(types));
}

type DeliveryLeg = TransportLegsByCategory["biochar"][number] & { countedComponentId?: string };

function tripsForComponent(id: string, types: string[], legs: DeliveryLeg[]) {
  return legs.filter(leg => leg.countedComponentId === undefined
    ? acceptsDeliveryVehicle(types, leg.vehicleType) : leg.countedComponentId === id);
}

export function deliveryComponentTrips(sources: LineSources, legs: DeliveryLeg[]) {
  return Object.entries(sources).flatMap(([componentId, stored]) => {
    const contract = effectiveContract(stored);
    if (contract.automaticSource !== "delivery-transport" || !contract.vehicleTypes) return [];
    return tripsForComponent(componentId, contract.vehicleTypes, legs).map(leg => ({
      deliveryId: leg.id, componentId, loadMassKg: leg.loadMassKg, distanceKm: leg.distanceKm,
    }));
  }).sort((left, right) => left.deliveryId.localeCompare(right.deliveryId));
}

export function deliveryComponentLegs(sources: LineSources, legs: DeliveryLeg[]) {
  const groups = new Map<string, DeliveryLeg[]>();
  for (const [id, stored] of Object.entries(sources)) {
    const contract = effectiveContract(stored);
    const filtered = contract.automaticSource === "delivery-transport" && contract.vehicleTypes;
    if (!filtered && !contract.vehicleMappingEntry) continue;
    const selected = filtered ? tripsForComponent(id, filtered, legs) : legs.filter(leg => leg.countedComponentId === id);
    if (!filtered && !selected.length) continue;
    groups.set(filtered ? deliveryFilterKey(filtered) : id, selected);
  }
  return groups;
}

/** Submission aggregates whole trips. Batch figures use their exact allocated load. */
export function deliveryComponentFigures(sources: LineSources, legs: DeliveryLeg[]): DeliveryComponentFigures {
  return Object.fromEntries([...deliveryComponentLegs(sources, legs)].map(([key, selected]) => [key, {
    count: selected.length,
    magnitude: aggregateBiocharTransportMassDistance(selected, true).massDistanceTonneKm,
  }]));
}
