// @vitest-environment jsdom
/**
 * The record sheet as rendered: what the operator reads once the sheet has
 * said each fact once (pure parts in chain-record-links.test.ts).
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UNKNOWN_FACILITY_TIMEZONE } from "@/lib/date-utils";
import { binLineage, binRollForward, BIN_NODE } from "@/lib/chain-of-custody/bin-test-fixtures";
import { ChainRecordSheet } from "./chain-record-sheet";
import { KeyFigureBlock, StockNowBlock } from "./chain-record-sheet-parts";
import { useBatchChainGraph, useChainGraph } from "./use-chain-graph";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
afterEach(cleanup);

const INTAKE = "feedstock:feedstock-1";

/** Lineage 1 with a 0.4 kg draw through the cob pile. */
function smallDraw() {
  const lineage = binLineage(1);
  const sources = lineage.sources!.map((source) => ({
    ...source,
    feedstocks: source.feedstocks.map((feedstock) => ({ ...feedstock, wetMassUsedKg: 0.4 })),
    feedstockDraws: source.feedstockDraws!.map((draw) => ({ ...draw, wetMassKg: 0.4 })),
  }));
  return { ...lineage, sources, feedstocks: sources[0]!.feedstocks };
}

function renderSheet(nodeId: string, { nodes, edges }: ReturnType<typeof useChainGraph>) {
  render(
    <ChainRecordSheet
      nodeId={nodeId}
      nodes={nodes}
      edges={edges}
      facilityId="facility-1"
      onClose={vi.fn()}
      onOpenNode={vi.fn()}
      onViewRecord={vi.fn()}
    />,
  );
  return screen.getByRole("dialog");
}

it("keeps a 0.4 kg intake draw visible once its single link drops the repeated figure", () => {
  const sheet = renderSheet(INTAKE, useChainGraph(smallDraw(), { timeZone: UNKNOWN_FACILITY_TIMEZONE }));
  // The key figure carries the movement, under its own wet caption only...
  expect(sheet.textContent).toMatch(/0\.4\s*kg/);
  expect(within(sheet).getByText("Wet drawn into runs")).toBeTruthy();
  expect(within(sheet).queryByText("Wet", { exact: true })).toBeNull();
  expect(sheet.textContent).not.toMatch(/(^|[^.\d])0\s*kg/);
  // ...and the one Went to row stays a link to the bin, without the figure again.
  const row = within(sheet).getByRole("button", { name: /Cob pile/ });
  expect(row.textContent).not.toMatch(/kg/);
});

it("shows the bin's draw at the same precision", () => {
  const sheet = renderSheet(BIN_NODE.feedstock, useChainGraph(smallDraw(), { timeZone: UNKNOWN_FACILITY_TIMEZONE }));
  expect(sheet.textContent).toMatch(/0\.4\s*kg/);
});

describe("a bin's stock now", () => {
  const OUTPUT_BIN = {
    id: "bb-1", code: "BB-1", name: "Curing pad", binType: "biochar_bin" as const, uncarbonized: false, stockMode: "mix" as const,
    feedstockTypeName: null, formulationName: null, holds: "Biochar", archived: false, href: "/storage-bins?bin=bb-1",
    currentWetMassKg: null, currentDryMassKg: 540,
  };

  it("leaves the wet estimate out when only it is missing, as the Storage bins sheet does", () => {
    const { container } = render(<StockNowBlock bin={OUTPUT_BIN} />);
    expect(container.textContent).toContain("540 kg");
    expect(container.textContent).not.toContain("Could not be read");
    expect(container.querySelectorAll("dt")).toHaveLength(1);
  });

  it("says the stock could not be read only when the ledger is unresolved", () => {
    const { container } = render(<StockNowBlock bin={{ ...OUTPUT_BIN, currentDryMassKg: null }} />);
    // Said once: one failed balance read.
    expect(container.textContent?.match(/Could not be read/g)).toHaveLength(1);
  });
});

it("says wet once when the key figure's label already names it", () => {
  const { container } = render(
    <KeyFigureBlock figure={{ label: "Wet drawn into runs", wet: "0.4 kg", dry: null, rowIndex: 0, mass: null, wetCaption: true }} />,
  );
  expect(container.textContent).toBe("Wet drawn into runs0.4 kg");
});

/** Run 1 rolled forward with one tiny product: 0.04 kg wet, 0.03 kg dry drawn, placed and shipped. */
function tinyRollForward() {
  const forward = binRollForward();
  const [entry] = forward.products;
  const tiny = { wet: 0.04, dry: 0.03 };
  return {
    ...forward,
    products: [{
      ...entry!,
      product: { ...entry!.product, placedWetMassKg: tiny.wet, placedDryBiocharKg: tiny.dry },
      drawnWetMassKg: tiny.wet,
      drawnDryMassKg: tiny.dry,
      deliveries: entry!.deliveries.map((shipped) => ({ ...shipped, wetMassKg: tiny.wet, dryMassKg: tiny.dry })),
    }],
  };
}

it.each([
  ["biochar bin", BIN_NODE.biochar, "BP-1"],
  ["product bin", BIN_NODE.product, "DL-1"],
])("keeps a paired movement under 0.05 kg visible on a %s with one link out", (_kind, nodeId, neighbour) => {
  const sheet = renderSheet(nodeId, useBatchChainGraph([], [tinyRollForward()], { timeZone: UNKNOWN_FACILITY_TIMEZONE }));
  // The summary that replaces the single link's caption still shows both figures...
  expect(sheet.textContent).toMatch(/Wet: 0\.04\s*kg · Dry: 0\.03\s*kg/);
  expect(sheet.textContent).not.toMatch(/Wet: 0\s*kg|Dry: 0\s*kg/);
  // ...and the one Went to row stays a link to its record.
  expect(within(sheet).getByRole("button", { name: new RegExp(neighbour) })).toBeTruthy();
});

it("marks the worked-out intake row when Came from also lists the recorded reactor", () => {
  const reactor = { id: "reactor-1", code: "RX-1", identifier: "Kiln 1", reactorType: null, href: "/reactors" };
  const lineage = binLineage(1, undefined, { bins: [] });
  const withReactor = { ...lineage, reactor, sources: lineage.sources!.map((source) => ({ ...source, reactor })) };
  const sheet = renderSheet("production-run:run-1", useChainGraph(withReactor, { timeZone: UNKNOWN_FACILITY_TIMEZONE }));
  const came = within(sheet).getByRole("region", { name: "Came from" });
  const rows = within(came).getAllByRole("button").filter((row) => !row.hasAttribute("aria-haspopup"));
  const text = rows.map((row) => row.textContent ?? "");
  expect(text.filter((row) => row.includes("Worked out"))).toHaveLength(1);
  expect(text.find((row) => row.includes("Reactor used"))).not.toContain("Worked out");
});
