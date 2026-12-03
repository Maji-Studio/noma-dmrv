export function normalizeVehicleTypes(types: readonly string[]): string[] {
  return [...new Set(types.map(type => type.trim().toLowerCase()).filter(Boolean))].sort();
}

export function acceptsDeliveryVehicle(types: readonly string[] | undefined, vehicleType: string | null) {
  return !types || (vehicleType != null && normalizeVehicleTypes(types).includes(vehicleType.trim().toLowerCase()));
}

export function disjointDeliveryOwners(owners: readonly { vehicleTypes?: string[] }[]) {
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
