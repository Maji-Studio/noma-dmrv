import { ownValue } from "@/lib/isometric/semantic-binding-catalog";
import { batchTransportFigure } from "./emission-figures";
import { hasDeliveryVehicleOwner, normalizeVehicleTypes } from "./delivery-vehicle-types";
import { transportMassDistanceAvailable, type TransportLegsByCategory } from "@/lib/isometric/utils/aggregation";
import { effectiveContract, type LineContract, type LineSources } from "@/lib/isometric/template-observations/line-sources";

export interface DeliveryComponentFigure { magnitude: string | null; count: number }
export type DeliveryComponentFigures = Record<string, DeliveryComponentFigure>;

export function deliveryFilterKey(types: readonly string[]) {
  return JSON.stringify(normalizeVehicleTypes(types));
}

type DeliveryLeg = TransportLegsByCategory["biochar"][number];

function tripsForComponent(id: string, contract: LineContract, legs: DeliveryLeg[]) {
  return legs.filter(leg => leg.countedComponentId === undefined
    ? contract.automaticSource === "delivery-transport" && hasDeliveryVehicleOwner([contract.vehicleTypes], leg.vehicleType)
    : leg.countedComponentId === id);
}

export function deliveryComponentTrips(sources: LineSources, legs: DeliveryLeg[]) {
  return Object.entries(sources).flatMap(([componentId, stored]) => {
    const contract = effectiveContract(stored);
    if (contract.automaticSource !== "delivery-transport" && !contract.vehicleMappingEntry) return [];
    return tripsForComponent(componentId, contract, legs).map(leg => ({
      deliveryId: leg.id, componentId, vehicleType: leg.vehicleType, loadMassKg: leg.loadMassKg, distanceKm: leg.distanceKm,
    }));
  }).sort((left, right) => left.deliveryId.localeCompare(right.deliveryId));
}

export function deliveryComponentLegs(sources: LineSources, legs: DeliveryLeg[]) {
  const groups = new Map<string, DeliveryLeg[]>();
  for (const [id, stored] of Object.entries(sources)) {
    const contract = effectiveContract(stored);
    const filtered = contract.automaticSource === "delivery-transport" && contract.vehicleTypes;
    if (contract.automaticSource !== "delivery-transport" && !contract.vehicleMappingEntry) continue;
    const selected = tripsForComponent(id, contract, legs);
    if (contract.vehicleMappingEntry && !selected.length) continue;
    // An unfiltered owner's ordinary total applies when it owns every trip.
    if (!filtered && !contract.vehicleMappingEntry && selected.length === legs.length) continue;
    groups.set(filtered ? deliveryFilterKey(filtered) : id, selected);
  }
  return groups;
}

/** Submission aggregates whole trips. Batch figures use their exact allocated load. */
export function deliveryComponentFigures(sources: LineSources, legs: DeliveryLeg[]): DeliveryComponentFigures {
  return Object.fromEntries([...deliveryComponentLegs(sources, legs)].map(([key, selected]) => [key, {
    count: selected.length,
    magnitude: componentTransportMagnitude(selected),
  }]));
}

export function componentTransportMagnitude(legs: DeliveryLeg[], exact?: Record<string, string | null>) {
  if (!legs.length) return "0";
  if (!transportMassDistanceAvailable(legs, true)) return null;
  return batchTransportFigure(legs, "delivery-transport", exact)?.magnitude ?? null;
}

export function deliveryFigureFor<T>(figures: Record<string, T> | undefined, componentId: string, stored?: LineContract) {
  if (!stored || !figures) return undefined;
  const contract = effectiveContract(stored);
  if (contract.vehicleMappingEntry) return ownValue(figures, componentId);
  if (contract.automaticSource === "delivery-transport") {
    return ownValue(figures, componentId) ?? (contract.vehicleTypes ? ownValue(figures, deliveryFilterKey(contract.vehicleTypes)) : undefined);
  }
}

// A manual line can still supply the automatic part of a trip it previously counted.
export function deliveryContractForFigure(stored: LineContract | undefined, figure: unknown): LineContract | undefined {
  return stored?.vehicleMappingEntry && figure ? { ...stored, automaticSource: "delivery-transport" } : stored;
}
