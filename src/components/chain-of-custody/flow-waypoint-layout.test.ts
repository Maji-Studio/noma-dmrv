import { describe, expect, it } from "vitest";
import type { Edge, Node } from "@xyflow/react";
import { UNKNOWN_FACILITY_TIMEZONE } from "@/lib/date-utils";
import { BIN_NODE, BINS, binLineage, binRollForward } from "@/lib/chain-of-custody/bin-test-fixtures";
import { flowEdgeId } from "@/lib/chain-of-custody/lineage-mass-totals";
import type { ChainStorageBinLineage } from "@/data-access/chain-of-custody";
import { FLOW_GROUP_THRESHOLD, FLOW_NODE_SIZE, LINEAGE_NODE_STYLES, type LineageNodeKind } from "./chain-constants";
import type { ChainEdgeBuildData } from "./chain-edge-mass";
import type { ChainNodeData } from "./chain-node";
import { edgePointAtX, type EdgeBend } from "./flow-edge-geometry";
import { layoutFlow } from "./flow-layout";
import {
  framedNodes,
  chipRect,
  layoutFlowWithWaypoints,
  overlaps,
  placeWaypointChips,
  WAYPOINT_NODE_TYPE,
  type WaypointChip,
} from "./flow-waypoint-layout";
import { useBatchChainGraph, useChainGraph } from "./use-chain-graph";

const options = { expandedKinds: new Set<LineageNodeKind>() };
const PAIR = "Wet: 1,000 kg · Dry: 900 kg";

function record(id: string, kind: LineageNodeKind, shortCode: string, bin?: Partial<ChainStorageBinLineage>): Node {
  const style = LINEAGE_NODE_STYLES[kind];
  return {
    id,
    type: "chainNode",
    position: { x: 0, y: 0 },
    data: {
      kind, label: style.label, code: shortCode, shortCode, icon: style.icon, accent: style.accent,
      accentInk: style.accentInk, href: null, date: null, details: [],
      bin: bin ? ({ ...BINS[1], ...bin } as ChainStorageBinLineage) : undefined,
    } satisfies ChainNodeData,
  };
}

function link(source: string, target: string, flowKeys: string[], extra: Partial<ChainEdgeBuildData> = {}): Edge {
  return {
    id: flowEdgeId(source, target),
    source,
    target,
    type: "chainEdge",
    data: {
      variant: "flow", inferred: false, mass: 900, unit: "kg", massFooting: "dry", wetKg: 1_000, dryKg: 900,
      kgLabel: PAIR, pctLabel: null, massBasis: "recorded", flowKeys, ...extra,
    } satisfies ChainEdgeBuildData,
  };
}

/** Five runs, each into its own biochar bin, each bin drawn by its own product: five bins in one gap. */
function crowdedGap(tagged: number[] = []) {
  const nodes: Node[] = [];
  const edges: Edge[] = [];
  for (let n = 1; n <= 5; n += 1) {
    const run = `production-run:run-${n}`;
    const bin = `storage-bin:bin-${n}`;
    const product = `biochar-product:product-${n}`;
    const key = `${run}>${product}`;
    nodes.push(
      record(run, "productionRun", `PR-${n}`),
      record(bin, "biocharBin", `Curing pad ${n} north`, { id: `bin-${n}`, uncarbonized: tagged.includes(n) }),
      record(product, "biocharProduct", `BP-${n}`),
    );
    edges.push(link(run, bin, [key]), link(bin, product, [key]));
  }
  return { nodes, edges };
}

/** A chip for every edge: its own label, or a wet and dry pair where the link has none. */
function allChips(edges: Edge[], fallback = PAIR): WaypointChip[] {
  return edges.map((graphEdge) => ({
    id: graphEdge.id,
    source: graphEdge.source,
    target: graphEdge.target,
    text: (graphEdge.data as ChainEdgeBuildData).kgLabel ?? fallback,
  }));
}

const columnX = (nodes: Node[], kind: LineageNodeKind) => {
  const header = nodes.find((node) => node.id === `column:${kind}`)!;
  return header.position.x + header.width! / 2;
};

describe("layoutFlowWithWaypoints", () => {
  const batch = useBatchChainGraph([binLineage(1), binLineage(2, { wet: 80, dry: 60 })], [binRollForward()], {
    timeZone: UNKNOWN_FACILITY_TIMEZONE,
  });

  it("places every record exactly where the same lineage without bins puts it, and gives bins no column", () => {
    const layout = layoutFlowWithWaypoints(batch.nodes, batch.edges, options);
    const withoutBins = useBatchChainGraph(
      [binLineage(1, undefined, { bins: [] }), binLineage(2, { wet: 80, dry: 60 }, { bins: [] })],
      [{ ...binRollForward(), bins: [] }],
      { timeZone: UNKNOWN_FACILITY_TIMEZONE },
    );
    expect(withoutBins.nodes.some((node) => node.id.startsWith("storage-bin:"))).toBe(false);
    const plain = layoutFlow(withoutBins.nodes, withoutBins.edges, options);
    expect(plain.nodes.length).toBeGreaterThan(0);
    for (const node of plain.nodes) {
      const placed = layout.nodes.find((candidate) => candidate.id === node.id)!;
      expect(placed.position).toEqual(node.position);
      expect([placed.width, placed.height]).toEqual([node.width, node.height]);
    }
    expect(layout.nodes.some((node) => node.id.startsWith("column:") && node.id.endsWith("Bin"))).toBe(false);
  });

  it("puts each bin as a waypoint in the gap between the records that fill and draw it", () => {
    const layout = layoutFlowWithWaypoints(batch.nodes, batch.edges, options);
    const x = (id: string) => layout.centres.get(id)!.x;
    const waypoints = layout.nodes.filter((node) => node.type === WAYPOINT_NODE_TYPE).map((node) => node.id).sort();
    expect(waypoints).toEqual([BIN_NODE.biochar, BIN_NODE.feedstock, BIN_NODE.product].sort());
    const gaps: Array<[string, LineageNodeKind, LineageNodeKind]> = [
      [BIN_NODE.feedstock, "feedstock", "productionRun"],
      [BIN_NODE.biochar, "productionRun", "biocharProduct"],
      [BIN_NODE.product, "biocharProduct", "delivery"],
    ];
    for (const [bin, before, after] of gaps) {
      expect(x(bin)).toBeGreaterThan(columnX(layout.nodes, before));
      expect(x(bin)).toBeLessThan(columnX(layout.nodes, after));
      // In the middle of a gap, never on a column.
      for (const column of layout.columnXs) expect(Math.abs(x(bin) - column)).toBeGreaterThanOrEqual(104);
    }
    // Every edge through a bin is drawn: record to waypoint to record.
    expect(layout.edges.map((graphEdge) => graphEdge.id)).toContain(`${BIN_NODE.biochar}->biochar-product:product-3`);
  });

  it("gives every waypoint a box of at least 44px and a name to read", () => {
    const layout = layoutFlowWithWaypoints(batch.nodes, batch.edges, options);
    for (const node of layout.nodes.filter((candidate) => candidate.type === WAYPOINT_NODE_TYPE)) {
      expect(node.width).toBeGreaterThanOrEqual(44);
      expect(node.height).toBeGreaterThanOrEqual(44);
      expect(node.ariaLabel).toMatch(/^(Feedstock|Biochar|Product) bin /);
    }
  });

  it("keeps several bins in one gap apart, and no chip on a waypoint, a record or another chip", () => {
    const { nodes, edges } = crowdedGap();
    const layout = layoutFlowWithWaypoints(nodes, edges, options);
    const boxes = layout.nodes
      .filter((node) => node.type === WAYPOINT_NODE_TYPE)
      .map((node) => ({ left: node.position.x, right: node.position.x + node.width!, top: node.position.y, bottom: node.position.y + node.height! }));
    expect(boxes).toHaveLength(5);
    boxes.forEach((box, index) => boxes.slice(index + 1).forEach((other) => expect(overlaps(box, other)).toBe(false)));

    const chips = allChips(layout.edges);
    const placed = placeWaypointChips(chips, layout);
    // A gap too tight for a chip each side keeps one per hop: every link out of a bin.
    for (const chip of chips.filter((candidate) => candidate.source.startsWith("storage-bin:"))) expect(placed.has(chip.id)).toBe(true);
    const shown = chips.filter((chip) => placed.has(chip.id));
    const rects = shown.map((chip) => chipRect(placed.get(chip.id)!, chip.text));
    for (const rect of rects) {
      for (const obstacle of layout.obstacles) expect(overlaps(rect, obstacle)).toBe(false);
    }
    rects.forEach((rect, index) => rects.slice(index + 1).forEach((other) => expect(overlaps(rect, other)).toBe(false)));
    // Chips stay in the gap, never on the run or product column.
    for (const chip of shown) {
      const { x } = placed.get(chip.id)!;
      expect(x).toBeGreaterThan(columnX(layout.nodes, "productionRun"));
      expect(x).toBeLessThan(columnX(layout.nodes, "biocharProduct"));
    }
  });

  it("marks an Uncarbonized bin in words on the chart and keeps chips off that line", () => {
    const { nodes, edges } = crowdedGap([3]);
    const layout = layoutFlowWithWaypoints(nodes, edges, options);
    const tagged = layout.nodes.find((node) => node.id === "storage-bin:bin-3")!;
    const plain = layout.nodes.find((node) => node.id === "storage-bin:bin-2")!;
    expect(tagged.ariaLabel).toBe("Biochar bin Curing pad 3 north, uncarbonized");
    expect(tagged.height).toBeGreaterThan(plain.height!);
    const placed = placeWaypointChips(allChips(layout.edges), layout);
    for (const chip of allChips(layout.edges).filter((candidate) => placed.has(candidate.id))) {
      for (const obstacle of layout.obstacles) expect(overlaps(chipRect(placed.get(chip.id)!, chip.text), obstacle)).toBe(false);
    }
  });

  it("keeps both chips of a hop when the gap holds them near their lines, one when it cannot", () => {
    const { nodes, edges } = crowdedGap();
    const one = { nodes: nodes.filter((node) => node.id.endsWith("-1")), edges: edges.filter((graphEdge) => graphEdge.id.includes("-1")) };
    const layout = layoutFlowWithWaypoints(one.nodes, one.edges, options);
    const short = layout.edges.map((graphEdge) => ({ id: graphEdge.id, source: graphEdge.source, target: graphEdge.target, text: "Wet: 300 kg · Dry: 270 kg" }));
    expect(placeWaypointChips(short, layout).size).toBe(2);
    // Wider pairs collide over the waypoint: the hop keeps the chip on its way out.
    const wide = placeWaypointChips(allChips(layout.edges, "Wet: 10,000 kg · Dry: 9,000 kg"), layout);
    expect([...wide.keys()]).toEqual(["storage-bin:bin-1->biochar-product:product-1"]);
  });

  it("routes a product bin's link to a delivery past the orders clear of every order, chip in the gap", () => {
    const order = { id: "order-1", code: "OR-1", orderDate: new Date("2026-05-18T00:00:00Z"), quantityKg: 400, href: "/orders" };
    const graph = useChainGraph({ ...binLineage(1), order }, { timeZone: UNKNOWN_FACILITY_TIMEZONE });
    const layout = layoutFlowWithWaypoints(graph.nodes, graph.edges, options);
    const binLink = layout.edges.find((graphEdge) => graphEdge.source === BIN_NODE.product && graphEdge.target.startsWith("delivery:"))!;
    const bend = (binLink.data as { bend?: EdgeBend }).bend!;
    expect(bend).toBeDefined();
    const orderX = columnX(layout.nodes, "order");
    const deliveryX = columnX(layout.nodes, "delivery");
    expect(bend.fromX).toBeGreaterThan(orderX);
    expect(bend.toX).toBeLessThan(deliveryX);
    // The drawn line never enters an order's mark or label, at any x across the order column.
    const source = layout.centres.get(binLink.source)!;
    const target = layout.centres.get(binLink.target)!;
    const orderRects = layout.obstacles.filter((rect) => rect.left < orderX && orderX < rect.right);
    expect(orderRects.length).toBeGreaterThan(0);
    for (let x = orderX - 56; x <= orderX + 56; x += 4) {
      const { y } = edgePointAtX(source.x + 10, source.y, target.x - FLOW_NODE_SIZE / 2, target.y, x, bend);
      for (const rect of orderRects.filter((candidate) => candidate.left <= x && x <= candidate.right)) {
        expect(y < rect.top || y > rect.bottom).toBe(true);
      }
    }
    const chips = allChips(layout.edges);
    const placed = placeWaypointChips(chips, layout);
    const chip = placed.get(binLink.id)!;
    expect(chip.x).toBeGreaterThan(orderX + FLOW_NODE_SIZE);
    expect(chip.x).toBeLessThan(deliveryX - FLOW_NODE_SIZE);
    const text = chips.find((candidate) => candidate.id === binLink.id)!.text;
    for (const rect of orderRects) expect(overlaps(chipRect(chip, text), rect)).toBe(false);
  });

  it("labels a grouped intakes link to a feedstock bin in wet kg only", () => {
    const nodes: Node[] = [record("storage-bin:fb", "feedstockBin", "Cob pile", { id: "fb", binType: "feedstock_bin" }), record("production-run:run", "productionRun", "PR-1")];
    const edges: Edge[] = [];
    const intakes = FLOW_GROUP_THRESHOLD + 1;
    for (let n = 1; n <= intakes; n += 1) {
      const feedstock = `feedstock:f-${n}`;
      const key = `${feedstock}>production-run:run`;
      nodes.push(record(feedstock, "feedstock", `FS-${n}`));
      edges.push(link(feedstock, "storage-bin:fb", [key], {
        inferred: true, mass: 500, massFooting: "wet", wetKg: 500, dryKg: null, kgLabel: "500 kg", wetOnly: true,
      }));
    }
    edges.push(link("storage-bin:fb", "production-run:run", ["x"], { wetKg: 6_500, dryKg: null, kgLabel: "6,500 kg", wetOnly: true }));
    const layout = layoutFlowWithWaypoints(nodes, edges, options);
    const grouped = layout.edges.find((graphEdge) => graphEdge.source === "group:feedstock")!;
    expect((grouped.data as ChainEdgeBuildData).kgLabel).toBe(`${(intakes * 500).toLocaleString()} kg`);
    expect((grouped.data as ChainEdgeBuildData).kgLabel).not.toContain("Dry");
  });
});

describe("framing", () => {
  it("fits the records and headers, never the bin waypoints", () => {
    const nodes = [
      { id: "column:run", type: "flowColumn" },
      { id: "production-run:run-1", type: "chainNode" },
      { id: "storage-bin:bb-1", type: WAYPOINT_NODE_TYPE },
    ];
    expect(framedNodes(nodes).map((node) => node.id)).toEqual(["column:run", "production-run:run-1"]);
  });
});
