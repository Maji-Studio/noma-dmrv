// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { SubBinTake } from "@/lib/output-stock/sub-bin-draw";
import { useSubBinDraw } from "./use-sub-bin-draw";

const subBin = (layerId: string, code: string) => ({
  layerId, code, placedAt: "2026-09-12T12:00:00.000Z", dryMassKg: 1000, solidsKg: 1000,
  wetEstimateKg: 1250, moisturePercent: 20, basis: null, recentMovements: [], ingredients: [],
});
vi.mock("./use-output-stock", () => ({
  useOutputSubBins: () => ({ data: { stockMode: "split", drawOrder: "oldest_first", subBins: [subBin("p1", "P1"), subBin("p2", "P2")] } }),
}));

it("drops a ticked sub-bin that an earlier order on the save empties, and drains the bin's order when none is left", () => {
  const options = { bin: { storageLocationId: "bin", facilityId: "facility" }, occurredAt: "2026-10-01T12:00:00Z", wetKg: 100 };
  const { result, rerender } = renderHook(({ drawsBefore }: { drawsBefore?: Record<string, SubBinTake>[] }) => useSubBinDraw({ ...options, drawsBefore }), { initialProps: {} });
  act(() => result.current.setOrder(["p1"]));
  expect(result.current.order).toEqual(["p1"]);
  // The order above now takes all of P1: the tick on it cannot be drawn, so it is not sent as a stale layer.
  rerender({ drawsBefore: [{ p1: { solidsKg: 1000, wetKg: 1250, moisturePercent: 20 } }] });
  expect(result.current.order).toBeNull();
  expect(result.current.untickCode).toBeNull();
  expect(result.current.needsTick).toBe(false);
});
