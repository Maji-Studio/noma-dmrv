import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ORS_REQUEST_TIMEOUT_MS, ORS_ROUTE_GEOMETRY_TIMEOUT_MS } from "@/config/geo";
import { orsProvider } from "./ors";
import { TransientGeoError } from "./types";

const env = vi.hoisted(() => ({ OPENROUTESERVICE_API_KEY: "fixture-key" as string | undefined }));
vi.mock("@/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/config/env")>()),
  env,
}));
vi.mock("@/lib/log", () => ({
  logger: { child: () => ({ debug: vi.fn(), error: vi.fn() }) },
}));

const ORIGIN = { lat: 1, lng: 2 };
const DESTINATION = { lat: 3, lng: 4 };
const GEOMETRY_RESPONSE = {
  features: [{
    geometry: { coordinates: [[ORIGIN.lng, ORIGIN.lat], [DESTINATION.lng, DESTINATION.lat]] },
    properties: { summary: { distance: 1_000 } },
  }],
};
const TIMEOUT_MESSAGE =
  "The routing service did not respond in time. Try again, or enter the distance manually.";
const NETWORK_ERROR_MESSAGE = "Could not reach the routing service. Try again.";
const HTTP_ERROR_MESSAGE = "The routing service returned an error. Try again.";
const KEY_REJECTED_MESSAGE = "The routing service rejected the configured key.";
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  env.OPENROUTESERVICE_API_KEY = "fixture-key";
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ORS request timeouts", () => {
  it("gives route geometry a longer timeout than geocoding and CALC", async () => {
    const signal = new AbortController().signal;
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(signal);
    fetchMock
      .mockResolvedValueOnce(Response.json(GEOMETRY_RESPONSE))
      .mockResolvedValueOnce(Response.json({ features: [] }))
      .mockResolvedValueOnce(Response.json({ features: [] }))
      .mockResolvedValueOnce(Response.json({ routes: [{ summary: { distance: 1_000 } }] }));

    await orsProvider.routeGeometry(ORIGIN, DESTINATION);
    await orsProvider.geocode("Fixture address");
    await orsProvider.reverseGeocode(ORIGIN);
    await orsProvider.routeDistanceKm(ORIGIN, DESTINATION);

    expect(ORS_ROUTE_GEOMETRY_TIMEOUT_MS).toBeGreaterThan(ORS_REQUEST_TIMEOUT_MS);
    expect(timeout.mock.calls).toEqual([
      [ORS_ROUTE_GEOMETRY_TIMEOUT_MS],
      [ORS_REQUEST_TIMEOUT_MS],
      [ORS_REQUEST_TIMEOUT_MS],
      [ORS_REQUEST_TIMEOUT_MS],
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    for (const [, init] of fetchMock.mock.calls) {
      expect(init?.signal).toBe(signal);
    }
  });
});

describe("ORS route geometry errors", () => {
  it.each([
    [new DOMException("fixture timeout", "TimeoutError"), TIMEOUT_MESSAGE],
    [new TypeError("fixture network failure"), NETWORK_ERROR_MESSAGE],
  ])("classifies a transport failure as transient", async (error, message) => {
    fetchMock.mockRejectedValue(error);

    await expect(orsProvider.routeGeometry(ORIGIN, DESTINATION)).rejects.toMatchObject({
      name: "TransientGeoError",
      message,
    });
  });

  it("classifies a timeout after headers have arrived as transient", async () => {
    const controller = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal);
    fetchMock.mockImplementation(async () => new Response(new ReadableStream({
      start(stream) {
        controller.signal.addEventListener("abort", () => {
          stream.error(new DOMException("fixture body abort", "AbortError"));
        }, { once: true });
      },
    })));

    const result = orsProvider.routeGeometry(ORIGIN, DESTINATION);
    await Promise.resolve();
    controller.abort(new DOMException("fixture timeout", "TimeoutError"));

    await expect(result).rejects.toMatchObject({ name: "TransientGeoError", message: TIMEOUT_MESSAGE });
  });

  it("classifies a body stream failure without an abort as transient", async () => {
    const signal = new AbortController().signal;
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(signal);
    const body = new ReadableStream({
      pull(stream) {
        stream.error(new TypeError("fixture body network failure"));
      },
    });
    fetchMock.mockResolvedValue(new Response(body));

    const result = orsProvider.routeGeometry(ORIGIN, DESTINATION);
    await expect(result).rejects.toBeInstanceOf(TransientGeoError);
    await expect(result).rejects.toThrow(NETWORK_ERROR_MESSAGE);
    expect(signal.aborted).toBe(false);
  });

  it.each([
    [400, "SafeError", HTTP_ERROR_MESSAGE],
    [401, "SafeError", KEY_REJECTED_MESSAGE],
    [403, "SafeError", KEY_REJECTED_MESSAGE],
    [404, "SafeError", HTTP_ERROR_MESSAGE],
    [408, "SafeError", HTTP_ERROR_MESSAGE],
    [429, "SafeError", "Routing service rate limit reached. Try again shortly."],
    [500, "TransientGeoError", HTTP_ERROR_MESSAGE],
    [503, "TransientGeoError", HTTP_ERROR_MESSAGE],
    [599, "TransientGeoError", HTTP_ERROR_MESSAGE],
  ] as const)("classifies HTTP %i without changing its message", async (status, name, message) => {
    fetchMock.mockResolvedValue(new Response(null, { status }));

    await expect(orsProvider.routeGeometry(ORIGIN, DESTINATION)).rejects.toMatchObject({ name, message });
  });

  it("treats malformed JSON as non-transient", async () => {
    fetchMock.mockResolvedValue(new Response("{ malformed JSON"));

    await expect(orsProvider.routeGeometry(ORIGIN, DESTINATION)).rejects.toBeInstanceOf(SyntaxError);
  });

  it("treats an unroutable pair as non-transient", async () => {
    fetchMock.mockResolvedValue(Response.json({ features: [] }));

    await expect(orsProvider.routeGeometry(ORIGIN, DESTINATION)).rejects.toMatchObject({
      name: "SafeError",
      message: "No road route found between these points.",
    });
  });

  it("treats missing routing configuration as non-transient", async () => {
    env.OPENROUTESERVICE_API_KEY = undefined;

    await expect(orsProvider.routeGeometry(ORIGIN, DESTINATION)).rejects.toMatchObject({
      name: "SafeError",
      message: "Map search and routes are not configured. Ask a Platform Admin to configure the mapping service.",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
