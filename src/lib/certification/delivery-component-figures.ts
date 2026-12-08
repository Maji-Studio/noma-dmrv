import { ownValue } from "@/lib/isometric/semantic-binding-catalog";
import { batchTransportFigure } from "./emission-figures";
import { hasDeliveryVehicleOwner, normalizeVehicleTypes } from "./delivery-vehicle-types";
import { transportMassDistanceAvailable, type TransportLegsByCategory } from "@/lib/isometric/utils/aggregation";
import { effectiveContract, type LineContract, type LineSources } from "@/lib/isometric/template-observations/line-sources";

export interface DeliveryComponentFigure { magnitude: string | null; count: number }
export type DeliveryComponentFigures = Record<string, DeliveryComponentFigure>;

type DeliveryLeg = TransportLegsByCategory["biochar"][number];

/** Which trips a component carries, and the keys its figure is written and read under. */
function deliveryTripRules(effective: LineContract | undefined, componentId = "") {
  const automatic = effective?.automaticSource === "delivery-transport";
  const manual = !!effective?.vehicleMappingEntry;
  const carriesDeliveryTrips = automatic || manual;
  const filterKey = automatic && effective.vehicleTypes
    ? JSON.stringify(normalizeVehicleTypes(effective.vehicleTypes)) : undefined;
  // Owners sharing a vehicle filter share one figure; a manual line reads only its own.
  const figureKey = filterKey ?? componentId;
  const figureReadKeys = manual || !filterKey ? [componentId] : [componentId, filterKey];
  return { automatic, manual, carriesDeliveryTrips, filterKey, figureKey, figureReadKeys };
}

export function carriesDeliveryTrips(stored: LineContract | undefined): boolean {
  return deliveryTripRules(stored && effectiveContract(stored)).carriesDeliveryTrips;
}

function contractForDeliveryFigure(stored: LineContract | undefined, hasFigure: boolean): LineContract | undefined {
  // A manual line can still supply the automatic part of a trip it previously counted.
  return stored?.vehicleMappingEntry && hasFigure
    ? { ...stored, automaticSource: "delivery-transport" } : stored;
}

export function lookupDeliveryComponentFromLegs(
  componentId: string, stored: LineContract | undefined, legs: readonly DeliveryLeg[], figureTripIds?: ReadonlySet<string>,
) {
  const effective = stored && effectiveContract(stored);
  const rules = deliveryTripRules(effective, componentId);
  const { automatic, manual, carriesDeliveryTrips, filterKey } = rules;
  const trips = carriesDeliveryTrips ? legs.filter(leg => leg.countedComponentId === undefined
    ? automatic && hasDeliveryVehicleOwner([effective?.vehicleTypes], leg.vehicleType)
    : leg.countedComponentId === componentId) : [];
  // An unfiltered owner's ordinary total applies when it owns every trip.
  const needsFigure = manual ? trips.length > 0 : filterKey !== undefined || trips.length !== legs.length;
  const figureKey = carriesDeliveryTrips && needsFigure ? rules.figureKey : undefined;

  return {
    carriesDeliveryTrips, contract: contractForDeliveryFigure(stored, figureKey !== undefined), trips, figureKey,
    // Trip-only readers do not need mass-distance arithmetic.
    get figure(): DeliveryComponentFigure | undefined {
      if (figureKey === undefined) return undefined;
      const selected = figureTripIds ? trips.filter(leg => figureTripIds.has(leg.id)) : trips;
      return { count: selected.length, magnitude: componentTransportMagnitude(selected) };
    },
  };
}

export function lookupDeliveryComponentFromFigures(
  componentId: string, stored: LineContract | undefined, figures: DeliveryComponentFigures | undefined,
) {
  const { carriesDeliveryTrips, figureReadKeys } = deliveryTripRules(stored && effectiveContract(stored), componentId);
  const figure = figures && carriesDeliveryTrips
    ? figureReadKeys.map(key => ownValue(figures, key)).find(value => value !== undefined)
    : undefined;
  return { carriesDeliveryTrips, contract: contractForDeliveryFigure(stored, !!figure), figure };
}

export function projectDeliveryComponentTrips(tripsByComponent: Readonly<Record<string, readonly DeliveryLeg[]>>) {
  return Object.entries(tripsByComponent).flatMap(([componentId, trips]) =>
    trips.map(leg => ({
      deliveryId: leg.id, componentId, vehicleType: leg.vehicleType, loadMassKg: leg.loadMassKg, distanceKm: leg.distanceKm,
    }))).sort((left, right) => left.deliveryId.localeCompare(right.deliveryId));
}

export function deliveryComponentTrips(sources: LineSources, legs: DeliveryLeg[]) {
  const tripsByComponent = Object.fromEntries(Object.entries(sources).map(([componentId, stored]) =>
    [componentId, lookupDeliveryComponentFromLegs(componentId, stored, legs).trips]));
  return projectDeliveryComponentTrips(tripsByComponent);
}

/** Sum the whole delivery trips assigned to each Removal component. */
export function deliveryComponentFigures(sources: LineSources, legs: DeliveryLeg[], figureTripIds?: ReadonlySet<string>): DeliveryComponentFigures {
  const groups = new Map<string, ReturnType<typeof lookupDeliveryComponentFromLegs>>();
  for (const [id, stored] of Object.entries(sources)) {
    const delivery = lookupDeliveryComponentFromLegs(id, stored, legs, figureTripIds);
    if (delivery.figureKey !== undefined) groups.set(delivery.figureKey, delivery);
  }
  return Object.fromEntries([...groups].map(([key, delivery]) => [key, delivery.figure!]));
}

function componentTransportMagnitude(legs: DeliveryLeg[]) {
  if (!legs.length) return "0";
  if (!transportMassDistanceAvailable(legs, true)) return null;
  return batchTransportFigure(legs, "delivery-transport")?.magnitude ?? null;
}
