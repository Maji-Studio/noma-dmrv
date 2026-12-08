/** Preserve each source bin's digest so a combined precondition can identify a stale bin. */
export function deliveryStockBasis(byBin: Record<string, string>): string {
  const ids = Object.keys(byBin).sort();
  if (ids.length === 1) return byBin[ids[0]];
  return ids.map(id => `${id}=${byBin[id]}`).join(".");
}

export function changedDeliveryBin(previousBasis: string, current: Record<string, string>): string | undefined {
  const ids = Object.keys(current);
  if (ids.length === 1) return ids[0];
  const previous = new Map(previousBasis.split(".").map(entry => {
    const [id, digest] = entry.split("=");
    return [id, digest];
  }));
  return ids.find(id => previous.has(id) && previous.get(id) !== current[id]);
}
