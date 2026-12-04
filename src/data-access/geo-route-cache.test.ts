import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { ORS_ROUTING_PROFILE } from "@/config/geo";
import { db } from "@/db";
import { geoRouteCache } from "@/db/schema";
import { routeGeometry, type RouteGeometry } from "@/lib/geo";
import { TransientGeoError } from "@/lib/geo/types";
import { makeTestOrgContext } from "../../tests/helpers/test-org";
import { getRouteGeometries, type RouteGeometryRequest } from "./geo-route-cache";

vi.mock("@/lib/geo", () => ({
  isRoutingConfigured: () => true,
  routeGeometry: vi.fn(),
}));

const ctx = makeTestOrgContext();
const routeGeometryMock = vi.mocked(routeGeometry);
const FIXTURE_DISTANCE_KM = 4.25;
const ATTEMPTS_WITH_RETRY = 2;
const RETRIED_ROUTE = {
  id: "retried-route",
  origin: { lat: 11.12345, lng: 12.12345 },
  destination: { lat: 11.15345, lng: 12.14345 },
} satisfies RouteGeometryRequest;
const FAILED_ROUTE = {
  id: "failed-route",
  origin: { lat: 21.12345, lng: 22.12345 },
  destination: { lat: 21.15345, lng: 22.14345 },
} satisfies RouteGeometryRequest;
const CACHED_ROUTE = {
  id: "cached-route",
  origin: { lat: 31.12345, lng: 32.12345 },
  destination: { lat: 31.15345, lng: 32.14345 },
} satisfies RouteGeometryRequest;

function cacheRowWithCleanup({ origin, destination }: RouteGeometryRequest) {
  const condition = and(
    eq(geoRouteCache.profile, ORS_ROUTING_PROFILE),
    eq(geoRouteCache.originLat, origin.lat),
    eq(geoRouteCache.originLng, origin.lng),
    eq(geoRouteCache.destinationLat, destination.lat),
    eq(geoRouteCache.destinationLng, destination.lng)
  )!;

  onTestFinished(async () => {
    await db.delete(geoRouteCache).where(condition);
  });
  return condition;
}

function geometryFor({ origin, destination }: RouteGeometryRequest): RouteGeometry {
  return {
    coordinates: [[origin.lng, origin.lat], [destination.lng, destination.lat]],
    distanceKm: FIXTURE_DISTANCE_KM,
  };
}

describe("getRouteGeometries", () => {
  beforeEach(() => {
    routeGeometryMock.mockReset();
  });

  it("returns and caches a route that succeeds on retry", async () => {
    const row = cacheRowWithCleanup(RETRIED_ROUTE);
    const geometry = geometryFor(RETRIED_ROUTE);
    routeGeometryMock
      .mockRejectedValueOnce(new TransientGeoError("Fixture routing failure"))
      .mockResolvedValueOnce(geometry);

    expect(await getRouteGeometries(ctx, [RETRIED_ROUTE])).toEqual({
      [RETRIED_ROUTE.id]: geometry,
    });
    expect(routeGeometryMock).toHaveBeenCalledTimes(ATTEMPTS_WITH_RETRY);
    expect(await db.select().from(geoRouteCache).where(row)).toEqual([
      expect.objectContaining(geometry),
    ]);
  });

  it("returns null and leaves the cache empty when both attempts fail", async () => {
    const row = cacheRowWithCleanup(FAILED_ROUTE);
    routeGeometryMock.mockRejectedValue(new TransientGeoError("Fixture routing failure"));

    expect(await getRouteGeometries(ctx, [FAILED_ROUTE])).toEqual({
      [FAILED_ROUTE.id]: null,
    });
    expect(routeGeometryMock).toHaveBeenCalledTimes(ATTEMPTS_WITH_RETRY);
    expect(await db.select().from(geoRouteCache).where(row)).toEqual([]);
  });

  it("uses the cache on the second call without calling the provider", async () => {
    cacheRowWithCleanup(CACHED_ROUTE);
    const geometry = geometryFor(CACHED_ROUTE);
    routeGeometryMock.mockResolvedValueOnce(geometry);

    expect(await getRouteGeometries(ctx, [CACHED_ROUTE])).toEqual({ [CACHED_ROUTE.id]: geometry });
    expect(routeGeometryMock).toHaveBeenCalledOnce();
    routeGeometryMock.mockClear();

    expect(await getRouteGeometries(ctx, [CACHED_ROUTE])).toEqual({ [CACHED_ROUTE.id]: geometry });
    expect(routeGeometryMock).not.toHaveBeenCalled();
  });
});
