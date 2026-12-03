import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { NO_LINEAGE_FOR_SELECTED_RUN } from "@/lib/chain-of-custody/copy";
import { TraceabilityPage } from "./traceability-page";

const state = vi.hoisted(() => ({ measure: "co2e", rollForwards: [{ source: { productionRun: { id: "run-1", code: "RUN-1" } } }] as unknown[] }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({}),
  usePathname: () => "/traceability",
  useSearchParams: () => new URLSearchParams({ view: "sankey", measure: state.measure, run: "stale-run" }),
}));
vi.mock("@/hooks/use-facility-context", () => ({
  useFacilityContext: () => ({ facilityId: "facility-1" }),
  useFacilityClock: () => ({ timeZone: "UTC" }),
}));
vi.mock("@/hooks/use-chain-of-custody", () => ({
  useChainOfCustody: () => ({}),
  useCreditBatchChain: () => ({
    data: {
      facility: { id: "facility-1" },
      lineages: [],
      rollForwards: state.rollForwards,
    },
  }),
}));
vi.mock("./use-credit-batch-card-selection", () => ({
  useCreditBatchCardSelection: () => ({ validSelectedBatchId: "batch-1", batches: [] }),
}));
vi.mock("./use-chain-graph", () => ({
  useChainGraph: () => ({ nodes: [], edges: [] }),
  useBatchChainGraph: () => ({ nodes: [], edges: [] }),
}));
vi.mock("@/components/activity", () => ({ CreditBatchActivityView: () => null }));
vi.mock("./chain-flow-graph", () => ({ ChainFlowGraph: () => null }));
vi.mock("./chain-record-sheet", () => ({ ChainRecordSheet: () => null }));
vi.mock("./map", () => ({ ApplicationTraceMap: () => null, TraceMap: () => null }));
vi.mock("./sankey", () => ({ BatchSankey: () => null, SankeyEmpty: () => null }));
vi.mock("./sankey/co2e-sankey", () => ({ Co2eSankey: () => <div>Batch CO₂e view</div> }));
vi.mock("./traceability-header", () => ({ TraceabilityHeader: () => null }));
vi.mock("./trail", () => ({ ApplicationTrail: () => null }));

describe("TraceabilityPage", () => {
  it("ignores a stale run link in the CO₂e view", () => {
    state.measure = "co2e";
    const html = renderToStaticMarkup(<TraceabilityPage />);
    expect(html).toContain("Batch CO₂e view");
    expect(html).not.toContain(NO_LINEAGE_FOR_SELECTED_RUN);
  });

  it("opens the CO₂e view for a batch without member runs", () => {
    state.measure = "co2e";
    state.rollForwards = [];
    expect(renderToStaticMarkup(<TraceabilityPage />)).toContain("Batch CO₂e view");
    state.measure = "mass";
    expect(renderToStaticMarkup(<TraceabilityPage />)).toContain("no member production runs");
    state.rollForwards = [{ source: { productionRun: { id: "run-1", code: "RUN-1" } } }];
  });

  it("shows the selected-run empty state in the mass view", () => {
    state.measure = "mass";
    expect(renderToStaticMarkup(<TraceabilityPage />)).toContain(NO_LINEAGE_FOR_SELECTED_RUN);
  });
});
