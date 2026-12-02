// @vitest-environment jsdom
/**
 * Split: a record sheet opened before the map loaded still moves the walk
 * once it has, because its neighbour rows ask the walk as it is now.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { TraceabilityPage } from "./traceability-page";

const RUN = "production-run:run-1";
const BIN = "storage-bin:bb-1";
const state = vi.hoisted(() => ({ geoLoaded: false, picked: [] as string[] }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/traceability",
  useSearchParams: () => new URLSearchParams({ application: "app-1", view: "split" }),
}));
vi.mock("@/hooks/use-facility-context", () => ({
  useFacilityContext: () => ({ facilityId: "facility-1" }),
  useFacilityClock: () => ({ timeZone: "UTC" }),
}));
vi.mock("@/hooks/use-chain-of-custody", () => ({
  useChainOfCustody: () => ({ data: { facility: { id: "facility-1" }, warnings: [] } }),
  useCreditBatchChain: () => ({}),
}));
vi.mock("./use-credit-batch-card-selection", () => ({
  useCreditBatchCardSelection: () => ({ validSelectedBatchId: null, batches: [] }),
}));
vi.mock("./use-chain-graph", () => ({
  useChainGraph: () => ({ nodes: [], edges: [] }),
  useBatchChainGraph: () => ({ nodes: [], edges: [] }),
}));
vi.mock("./chain-graph-bins", () => ({ mapGraphOf: () => ({ nodes: [], edges: [] }) }));
vi.mock("@/components/activity", () => ({ CreditBatchActivityView: () => null }));
vi.mock("./chain-flow-graph", () => ({
  ChainFlowGraph: ({ onNodeClick }: { onNodeClick: (node: { id: string }) => void }) => (
    <button type="button" onClick={() => onNodeClick({ id: BIN })}>Bin on the chart</button>
  ),
}));
vi.mock("./chain-record-sheet", () => ({
  ChainRecordSheet: ({ nodeId, onOpenNode }: { nodeId: string | null; onOpenNode: (id: string) => void }) =>
    nodeId ? (
      <div data-testid="sheet" data-node={nodeId}>
        <button type="button" onClick={() => onOpenNode(RUN)}>Run row</button>
      </div>
    ) : null,
}));
vi.mock("./map", () => ({
  TraceMap: () => null,
  // The walk owner: its pick knows the walk only once the map has loaded, as
  // the real one closes over its model and walk at each render.
  ApplicationTraceMap: ({ renderFlow }: { renderFlow: (ids: null, pick: (id: string) => boolean) => ReactNode }) => {
    const loaded = state.geoLoaded;
    return renderFlow(null, (id) => {
      if (!loaded || id !== RUN) return false;
      state.picked.push(id);
      return true;
    });
  },
}));
vi.mock("./sankey", () => ({ BatchSankey: () => null, SankeyEmpty: () => null }));
vi.mock("./sankey/co2e-sankey", () => ({ Co2eSankey: () => null }));
vi.mock("./traceability-header", () => ({ TraceabilityHeader: () => null }));
vi.mock("./trail", () => ({ ApplicationTrail: () => null }));
afterEach(cleanup);

it("moves the walk from a sheet opened before the map loaded", () => {
  const { rerender } = render(<TraceabilityPage />);
  fireEvent.click(screen.getByRole("button", { name: "Bin on the chart" }));
  expect(screen.getByTestId("sheet").getAttribute("data-node")).toBe(BIN);

  // The map loads; the bin's sheet is still open.
  state.geoLoaded = true;
  rerender(<TraceabilityPage />);
  fireEvent.click(screen.getByRole("button", { name: "Run row" }));

  expect(state.picked).toEqual([RUN]);
  expect(screen.queryByTestId("sheet")).toBeNull();
});
