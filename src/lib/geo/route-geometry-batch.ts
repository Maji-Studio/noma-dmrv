import { ROUTE_GEOMETRY_CONCURRENCY, ROUTE_GEOMETRY_RETRY_DELAY_MS } from "@/config/geo";
import { TransientGeoError, type GeoPoint, type GeoProvider, type RouteGeometry } from "./types";

interface RouteEndpoints {
  origin: GeoPoint;
  destination: GeoPoint;
}

/** Fetch distinct route misses with a shared worker pool and one retry per pair. */
export async function fetchRouteGeometryBatch(
  pairs: readonly RouteEndpoints[],
  fetchGeometry: GeoProvider["routeGeometry"]
): Promise<{ geometries: (RouteGeometry | null)[]; retries: number }> {
  const pending = pairs.entries();
  const geometries = new Array<RouteGeometry | null>(pairs.length);
  let retries = 0;

  async function fetchPair({ origin, destination }: RouteEndpoints): Promise<RouteGeometry | null> {
    try {
      return await fetchGeometry(origin, destination);
    } catch (error) {
      if (!(error instanceof TransientGeoError)) return null;
    }

    await new Promise<void>((resolve) => setTimeout(resolve, ROUTE_GEOMETRY_RETRY_DELAY_MS));
    retries++;
    try {
      return await fetchGeometry(origin, destination);
    } catch {
      return null;
    }
  }

  async function work(): Promise<void> {
    for (const [index, pair] of pending) {
      geometries[index] = await fetchPair(pair);
    }
  }

  const workerCount = Math.min(pairs.length, ROUTE_GEOMETRY_CONCURRENCY);
  await Promise.all(Array.from({ length: workerCount }, work));
  return { geometries, retries };
}
