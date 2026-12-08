import { ownValue } from "@/lib/isometric/semantic-binding-catalog";
import { batchTransportFigure } from "./emission-figures";
import { hasDeliveryVehicleOwner, normalizeVehicleTypes } from "./delivery-vehicle-types";
import { transportMassDistanceAvailable, type TransportLegsByCategory } from "@/lib/isometric/utils/aggregation";
import { effectiveContract, type LineContract, type LineSources } from "@/lib/isometric/template-observations/line-sources";

export interface DeliveryComponentFigure { magnitude: string | null; count: number }
export type DeliveryComponentFigures = Record<string, DeliveryComponentFigure>;

function deliveryFilterKey(types: readonly string[]) {
  return JSON.stringify(normalizeVehicleTypes(types));
}

type DeliveryLeg = TransportLegsByCategory["biochar"][number];

type DeliveryFigureInput = { figures?: DeliveryComponentFigures } | {
  legs: readonly DeliveryLeg[];
  figureTripIds?: ReadonlySet<string>;
};

export function lookupDeliveryComponent(componentId: string, stored: LineContract | undefined, input: DeliveryFigureInput = {}) {
  const effective = stored && effectiveContract(stored);
  const automatic = effective?.automaticSource === "delivery-transport";
  const manual = !!effective?.vehicleMappingEntry;
  const carriesDeliveryTrips = automatic || manual;
  const filterKey = automatic && effective.vehicleTypes ? deliveryFilterKey(effective.vehicleTypes) : undefined;
  const legs = "legs" in input ? input.legs : [];
  const trips = carriesDeliveryTrips ? legs.filter(leg => leg.countedComponentId === undefined
    ? automatic && hasDeliveryVehicleOwner([effective?.vehicleTypes], leg.vehicleType)
    : leg.countedComponentId === componentId) : [];
  // An unfiltered owner's ordinary total applies when it owns every trip.
  const needsFigure = manual ? trips.length > 0 : filterKey !== undefined || trips.length !== legs.length;
  const figureKey = "legs" in input && carriesDeliveryTrips && needsFigure
    ? filterKey ?? componentId : undefined;
  const figures = "figures" in input ? input.figures : undefined;
  const storedFigure = figures && carriesDeliveryTrips
    ? ownValue(figures, componentId) ?? (!manual && filterKey ? ownValue(figures, filterKey) : undefined)
    : undefined;
  // A manual line can still supply the automatic part of a trip it previously counted.
  const contract: LineContract | undefined = stored?.vehicleMappingEntry && (storedFigure || figureKey !== undefined)
    ? { ...stored, automaticSource: "delivery-transport" } : stored;

  return {
    carriesDeliveryTrips, contract, trips, figureKey,
    // Trip-only readers do not need mass-distance arithmetic.
    get figure(): DeliveryComponentFigure | undefined {
      if (figureKey === undefined) return storedFigure;
      const ids = "legs" in input ? input.figureTripIds : undefined;
      const selected = ids ? trips.filter(leg => ids.has(leg.id)) : trips;
      return { count: selected.length, magnitude: componentTransportMagnitude(selected) };
    },
  };
}

export function deliveryComponentTrips(sources: LineSources, legs: DeliveryLeg[]) {
  return Object.entries(sources).flatMap(([componentId, stored]) => {
    return lookupDeliveryComponent(componentId, stored, { legs }).trips.map(leg => ({
      deliveryId: leg.id, componentId, vehicleType: leg.vehicleType, loadMassKg: leg.loadMassKg, distanceKm: leg.distanceKm,
    }));
  }).sort((left, right) => left.deliveryId.localeCompare(right.deliveryId));
}

/** Sum the whole delivery trips assigned to each Removal component. */
export function deliveryComponentFigures(sources: LineSources, legs: DeliveryLeg[], figureTripIds?: ReadonlySet<string>): DeliveryComponentFigures {
  const groups = new Map<string, ReturnType<typeof lookupDeliveryComponent>>();
  for (const [id, stored] of Object.entries(sources)) {
    const delivery = lookupDeliveryComponent(id, stored, { legs, figureTripIds });
    if (delivery.figureKey !== undefined) groups.set(delivery.figureKey, delivery);
  }
  return Object.fromEntries([...groups].map(([key, delivery]) => [key, delivery.figure!]));
}

function componentTransportMagnitude(legs: DeliveryLeg[]) {
  if (!legs.length) return "0";
  if (!transportMassDistanceAvailable(legs, true)) return null;
  return batchTransportFigure(legs, "delivery-transport")?.magnitude ?? null;
}
