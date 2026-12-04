import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ROUTE_GEOMETRY_CONCURRENCY, ROUTE_GEOMETRY_RETRY_DELAY_MS } from "@/config/geo";
import { SafeError } from "@/lib/errors";
import { fetchRouteGeometryBatch } from "./route-geometry-batch";
import { TransientGeoError, type GeoProvider, type RouteGeometry } from "./types";

const origin = { lat: 1, lng: 2 };
const destination = { lat: 3, lng: 4 };
const pair = { origin, destination };
const geometry: RouteGeometry = { coordinates: [[2, 1], [4, 3]], distanceKm: 5 };
const FETCH_LATENCY_MS = 10;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("fetchRouteGeometryBatch", () => {
  it("returns a route that succeeds after the retry delay and counts the retry", async () => {
    const fetchGeometry = vi.fn<GeoProvider["routeGeometry"]>()
      .mockRejectedValueOnce(new TransientGeoError("Slow provider"))
      .mockResolvedValueOnce(geometry);

    const result = fetchRouteGeometryBatch([pair], fetchGeometry);
    await vi.advanceTimersByTimeAsync(ROUTE_GEOMETRY_RETRY_DELAY_MS - 1);
    expect(fetchGeometry).toHaveBeenCalledExactlyOnceWith(origin, destination);

    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toEqual({ geometries: [geometry], retries: 1 });
    expect(fetchGeometry).toHaveBeenCalledTimes(2);
    expect(fetchGeometry).toHaveBeenNthCalledWith(2, origin, destination);
  });

  it("returns null immediately for a non-transient failure", async () => {
    const fetchGeometry = vi.fn<GeoProvider["routeGeometry"]>()
      .mockRejectedValue(new SafeError("No road route found between these points."));

    const result = fetchRouteGeometryBatch([pair], fetchGeometry);
    await vi.runAllTimersAsync();
    await expect(result).resolves.toEqual({ geometries: [null], retries: 0 });
    expect(fetchGeometry).toHaveBeenCalledOnce();
  });

  it("returns null after one retry if the provider is still unavailable", async () => {
    const fetchGeometry = vi.fn<GeoProvider["routeGeometry"]>()
      .mockRejectedValue(new TransientGeoError("Slow provider"));

    const result = fetchRouteGeometryBatch([pair], fetchGeometry);
    await vi.runAllTimersAsync();
    await expect(result).resolves.toEqual({ geometries: [null], retries: 1 });
    expect(fetchGeometry).toHaveBeenCalledTimes(2);
  });

  it("fetches concurrently up to the cap and returns results in input order", async () => {
    const pairCount = ROUTE_GEOMETRY_CONCURRENCY + 2;
    const pairs = Array.from({ length: pairCount }, (_, index) => ({
      origin: { ...origin, lat: index },
      destination,
    }));
    let inFlight = 0;
    let peakInFlight = 0;
    const fetchGeometry = vi.fn<GeoProvider["routeGeometry"]>(async (point) => {
      inFlight++;
      peakInFlight = Math.max(peakInFlight, inFlight);
      // Finish higher-index requests sooner so completion order differs from input order.
      await new Promise<void>((resolve) => setTimeout(resolve, FETCH_LATENCY_MS * (pairCount - point.lat)));
      inFlight--;
      return { ...geometry, distanceKm: point.lat };
    });

    const result = fetchRouteGeometryBatch(pairs, fetchGeometry);
    expect(fetchGeometry).toHaveBeenCalledTimes(ROUTE_GEOMETRY_CONCURRENCY);
    await vi.runAllTimersAsync();

    expect(peakInFlight).toBe(ROUTE_GEOMETRY_CONCURRENCY);
    expect(fetchGeometry).toHaveBeenCalledTimes(pairCount);
    await expect(result).resolves.toEqual({
      geometries: pairs.map(({ origin }) => ({ ...geometry, distanceKm: origin.lat })),
      retries: 0,
    });
  });
});
