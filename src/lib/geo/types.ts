/**
 * Provider-agnostic geo interface (ADR 0009). Server-only by contract —
 * import only from `fn/`, `data-access/`, and lib server code; never from a
 * client component. The active adapter is selected in `./index.ts` via
 * `GEO_PROVIDER` (ors | stub).
 */

import { SafeError } from "@/lib/errors";

/** A provider failure that can succeed on a later attempt. */
export class TransientGeoError extends SafeError {
  constructor(message: string) {
    super(message);
    this.name = "TransientGeoError";
  }
}

export interface GeoPoint {
  lat: number;
  lng: number;
}

export interface GeocodeResult {
  /** Human-readable place label (e.g. "Dodoma, Tanzania"). */
  label: string;
  lat: number;
  lng: number;
}

export interface GeoCapabilities {
  /** True when geocoding + CALC routing can succeed (key present or stub). */
  routingConfigured: boolean;
}

/**
 * Road route polyline (map-integration Phase 2). Illustrative only — the
 * carbon number stays the leg's stored `distanceKm`; this geometry is never
 * written onto a transport leg.
 */
export interface RouteGeometry {
  /** Polyline as [lng, lat] pairs (GeoJSON order, MapLibre-ready). */
  coordinates: [number, number][];
  /** Routed distance of THIS polyline, km (not the leg's stored distance). */
  distanceKm: number;
}

export interface GeoProvider {
  /** Forward-geocode a free-text address into candidate positions. */
  geocode(address: string): Promise<GeocodeResult[]>;
  /**
   * Reverse-geocode a point into a display label (read-only confirmation —
   * never written back into an entity's `address` field). Null when the
   * provider has no answer.
   */
  reverseGeocode(point: GeoPoint): Promise<string | null>;
  /** Road distance in km between two points (routed estimate, not measured). */
  routeDistanceKm(origin: GeoPoint, destination: GeoPoint): Promise<number>;
  /** Road route polyline (viewer-time, cacheable). Transient failures throw TransientGeoError. */
  routeGeometry(origin: GeoPoint, destination: GeoPoint): Promise<RouteGeometry>;
}
