// @vitest-environment jsdom
/**
 * Pins what Traceability shows for every record's details: the Flow sheet's
 * key figure and rows, the Map panel's figures, the stage list summary and the
 * map popup, over the fixtures of the other chain-of-custody suites. A change
 * that moves any of it fails here, so a refactor of how details are built is
 * proven to show the same thing. `shown` is the one place that turns a detail
 * row into its display text.
 */
import { describe, expect, it, vi } from "vitest";
import type { Node } from "@xyflow/react";
import { UNKNOWN_FACILITY_TIMEZONE } from "@/lib/date-utils";
import { BIN_NODE, binLineage, binRollForward } from "@/lib/chain-of-custody/bin-test-fixtures";
import { massTotalsLineage } from "@/lib/chain-of-custody/lineage-mass-totals-test-fixtures";
import type { ChainNodeData } from "./chain-node";
import { detailText, type LineageDetail } from "./lineage-detail";
import { binFlowRows, detailRows, keyFigure, recordLinks, restatedLinkIds } from "./chain-record-links";
import { mapGraphOf } from "./chain-graph-bins";
import { buildTraceModel } from "./map/trace-model";
import { batchGeo } from "./map/trace-fixtures";
import { figures, recordSummary } from "./map/trace-record-values";
import { createPopupCardElement } from "./map/viewer-elements";
// Aliased: they are plain builders, not hooks.
import { buildLineageNodes, useBatchChainGraph as batchGraph, useChainGraph as lineageGraph } from "./use-chain-graph";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

const options = { timeZone: UNKNOWN_FACILITY_TIMEZONE };

/** The display text of a detail row: the only line that knows how a row is stored. */
const shown = (row: LineageDetail) => ({ label: row.label, value: detailText(row) });

type Graph = ReturnType<typeof lineageGraph>;

function flowSheet(graph: Graph) {
  return Object.fromEntries(graph.nodes.map((node) => {
    const data = node.data as unknown as ChainNodeData;
    const links = recordLinks(node.id, graph.nodes, graph.edges);
    const figure = data.bin ? null : keyFigure(data);
    return [node.id, {
      rows: data.details.map(shown),
      keyFigure: figure,
      detailsWithoutLinks: detailRows(data, figure).map(shown),
      details: detailRows(data, figure, links).map(shown),
      binFlow: data.bin ? binFlowRows(data).map(shown) : undefined,
      restated: [...restatedLinkIds(data, figure, links)].sort(),
    }];
  }));
}

function mapSide(graph: Graph) {
  const collapsed = mapGraphOf(graph.nodes, graph.edges);
  const geo = batchGeo({ nodes: [], legs: [] });
  const model = buildTraceModel(collapsed.nodes as Node[], collapsed.edges, geo);
  return Object.fromEntries([...model.records.values()].map((record) => {
    const card = createPopupCardElement({ kind: "supplier", typeLabel: record.label, code: record.code, status: null, details: record.details });
    return [record.id, {
      rows: record.details.map(shown),
      panel: figures(model, record),
      summary: recordSummary(model, record),
      popup: [...card.querySelectorAll(".cvm-card-dr")].map((row) => [row.children[0]!.textContent, row.children[1]!.textContent]),
    }];
  }));
}

function popupNodes(data: Parameters<typeof buildLineageNodes>[0]) {
  return Object.fromEntries(buildLineageNodes(data, options.timeZone).map((node) => [node.id, node.details.map(shown)]));
}

const reactor = { id: "reactor-1", code: "RX-1", identifier: "Kiln A", reactorType: "Retort", href: "/reactors" };
const withReactor = () => {
  const lineage = binLineage(1, undefined, { bins: [] });
  return { ...lineage, sources: [{ ...lineage.sources![0]!, reactor }] };
};

const scenarios: Record<string, () => Graph> = {
  "two lineages and a roll-forward through bins": () => batchGraph([binLineage(1), binLineage(2, { wet: 80, dry: 60 })], [binRollForward()], options),
  "recorded lineage with a roll-forward": () => batchGraph([binLineage(1, undefined, { recorded: true })], [binRollForward()], options),
  "roll-forward only": () => batchGraph([], [binRollForward()], options),
  "lineage without bins, with a reactor": () => lineageGraph(withReactor(), options),
  "one wet side missing": () => batchGraph([massTotalsLineage(120, null)], undefined, options),
  "one dry side missing": () => lineageGraph(massTotalsLineage(null, 90), options),
  "merged wet and dry from two lineages": () => batchGraph([massTotalsLineage(120, null), massTotalsLineage(null, 90)], undefined, options),
};

describe("traceability detail output", () => {
  for (const [name, build] of Object.entries(scenarios)) {
    it(`flow sheet: ${name}`, () => {
      expect(flowSheet(build())).toMatchSnapshot();
    });
    it(`map panel, summary and popup: ${name}`, () => {
      expect(mapSide(build())).toMatchSnapshot();
    });
  }

  it("popup nodes built straight from a lineage", () => {
    expect(popupNodes(binLineage(1))).toMatchSnapshot();
    expect(popupNodes(massTotalsLineage(null, 90))).toMatchSnapshot();
  });

  it("covers every trap row: an order, a pair with a missing side, a bin's stock and flow, a drawn-from-runs total", () => {
    const sheet = flowSheet(scenarios["two lineages and a roll-forward through bins"]!());
    const labels = (id: string) => sheet[id]!.rows.map((row) => row.label);
    expect(labels("order:order-1")).toEqual(["Quantity"]);
    expect(labels(BIN_NODE.biochar)).toContain("Stock now");
    expect(labels("biochar-product:product-3")).toContain("Drawn from runs");
    expect(JSON.stringify(flowSheet(scenarios["one wet side missing"]!()))).toContain("Not recorded");
  });
});
