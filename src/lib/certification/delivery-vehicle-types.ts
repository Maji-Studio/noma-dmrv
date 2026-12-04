import type { LineContract } from "@/lib/isometric/template-observations/line-sources";

export function normalizeVehicleTypes(types: readonly string[]): string[] {
  return [...new Set(types.map(type => type.trim().toLowerCase()).filter(Boolean))].sort();
}

export function acceptsDeliveryVehicle(types: readonly string[] | undefined, vehicleType: string | null) {
  return !types || (vehicleType != null && normalizeVehicleTypes(types).includes(vehicleType.trim().toLowerCase()));
}

/** A draft can count a trip only when its recorded vehicle type has an owner. */
export function hasDeliveryVehicleOwner(filters: readonly (readonly string[] | undefined)[], vehicleType: string | null) {
  return !!vehicleType?.trim() && filters.some(types => acceptsDeliveryVehicle(types, vehicleType));
}

export function unownedDeliveryTrips<T extends { vehicleType: string | null; countedComponentId?: string }>(
  contracts: readonly LineContract[], legs: readonly T[],
): T[] {
  const owners = contracts.filter(contract => contract.automaticSource === "delivery-transport");
  if (!owners.length && !contracts.some(contract => contract.vehicleMappingEntry)) return [];
  const filters = owners.map(contract => contract.vehicleTypes);
  return legs.filter(leg => !leg.countedComponentId && !hasDeliveryVehicleOwner(filters, leg.vehicleType));
}

export interface UnownedDeliveryCounts {
  missingVehicle: number;
  unmappedType: number;
}

export function countUnownedDeliveryTrips(contracts: readonly LineContract[], legs: readonly { vehicleType: string | null; countedComponentId?: string }[]): UnownedDeliveryCounts {
  const unowned = unownedDeliveryTrips(contracts, legs);
  const missingVehicle = unowned.filter(leg => !leg.vehicleType?.trim()).length;
  return { missingVehicle, unmappedType: unowned.length - missingVehicle };
}

export function disjointDeliveryOwners(owners: readonly { vehicleTypes?: string[] }[]) {
  if (!owners.length) return false;
  const used = new Set<string>();
  for (const owner of owners) {
    const types = normalizeVehicleTypes(owner.vehicleTypes ?? []);
    if (!types.length || types.some(type => used.has(type))) return false;
    for (const type of types) used.add(type);
  }
  return true;
}

export function deliveryTripCountsForRemoval(claimedBy: string | null, removalId: string | null) {
  return claimedBy == null || claimedBy === removalId;
}
