import { describe, expect, it } from "vitest";
import type { Edge, Node } from "@xyflow/react";
import { UNKNOWN_FACILITY_TIMEZONE } from "@/lib/date-utils";
import {
  BIN_NODE,
  BINS,
  binDeliveryLine,
  binLineage,
  binRollForward,
  binSource,
} from "@/lib/chain-of-custody/bin-test-fixtures";
import { buildTraceModel } from "./map/trace-model";
import { buildChains } from "./map/trace-chains";
import type { ChainNodeData } from "./chain-node";
import type { ChainEdgeBuildData } from "./chain-edge-mass";
import { mergeEdgeMass } from "./chain-edge-mass";
import { collapseStorageBins, mapGraphOf } from "./chain-graph-bins";
import { recordLinks } from "./chain-record-links";
import { flowLighting } from "./flow-layout";
import { layoutFlowWithWaypoints } from "./flow-waypoint-layout";
import { buildRollForwardGraph, reachableNodeIds, useBatchChainGraph, useChainGraph } from "./use-chain-graph";
import { shownDetails } from "./lineage-detail-test-fixtures";

const options = { timeZone: UNKNOWN_FACILITY_TIMEZONE };
const ids = (edges: Edge[]) => edges.map((edge) => edge.id).sort();
const nodeData = (nodes: Node[], id: string) => nodes.find((node) => node.id === id)?.data as unknown as ChainNodeData;
const edgeData = (edges: Edge[], id: string) => edges.find((edge) => edge.id === id)?.data as ChainEdgeBuildData;

const RUN_1 = "production-run:run-1";
const PRODUCT_1 = "biochar-product:product-1";
const DELIVERY_1 = "delivery:delivery-1";

describe("storage bins on the Flow graph", () => {
  const batch = useBatchChainGraph([binLineage(1), binLineage(2, { wet: 80, dry: 60 })], undefined, options);

  it("draws each bin once, as its own kind, between the records that filled and drew it", () => {
    const bins = batch.nodes.filter((node) => node.id.startsWith("storage-bin:"));
    expect(bins.map((node) => [node.id, nodeData(batch.nodes, node.id).kind])).toEqual([
      [BIN_NODE.feedstock, "feedstockBin"],
      [BIN_NODE.biochar, "biocharBin"],
      [BIN_NODE.product, "productBin"],
    ]);
    expect(ids(batch.edges)).toEqual([
      "biochar-product:product-1->storage-bin:pb-1",
      "biochar-product:product-2->storage-bin:pb-1",
      "delivery:delivery-1->application:application-1",
      "delivery:delivery-2->application:application-2",
      "feedstock:feedstock-1->storage-bin:fb-1",
      "feedstock:feedstock-2->storage-bin:fb-1",
      "order:order-1->delivery:delivery-1",
      "order:order-2->delivery:delivery-2",
      "production-run:run-1->storage-bin:bb-1",
      "production-run:run-2->storage-bin:bb-1",
      "storage-bin:bb-1->biochar-product:product-1",
      "storage-bin:bb-1->biochar-product:product-2",
      "storage-bin:fb-1->production-run:run-1",
      "storage-bin:fb-1->production-run:run-2",
      "storage-bin:pb-1->delivery:delivery-1",
      "storage-bin:pb-1->delivery:delivery-2",
    ]);
  });

  it("keeps only the intake link inferred and labels wet-only feedstock edges in kg", () => {
    expect(edgeData(batch.edges, `feedstock:feedstock-1->${BIN_NODE.feedstock}`)).toMatchObject({ inferred: true, kgLabel: "3,000 kg" });
    expect(edgeData(batch.edges, `${BIN_NODE.feedstock}->${RUN_1}`)).toMatchObject({ inferred: false, kgLabel: "3,000 kg" });
    expect(edgeData(batch.edges, `${RUN_1}->${BIN_NODE.biochar}`)).toMatchObject({ wetKg: 1_000, dryKg: 900, massBasis: "recorded" });
    expect(edgeData(batch.edges, `${BIN_NODE.biochar}->${PRODUCT_1}`)).toMatchObject({ wetKg: null, dryKg: 90, kgLabel: "Dry: 90 kg", massBasis: "applied" });
  });

  it("shows the bin's name, its record link and what this trace moved through it", () => {
    const biochar = nodeData(batch.nodes, BIN_NODE.biochar);
    expect(biochar).toMatchObject({ label: "Biochar bin", code: "Curing pad", shortCode: "Curing pad", href: "/storage-bins?bin=bb-1" });
    expect(shownDetails(biochar.details)).toEqual([
      { label: "Code", value: "BB-1" },
      { label: "Stock mode", value: "Mix: one blended pile" },
      { label: "Stock now", value: "Wet: 1,234 kg · Dry: 1,000 kg" },
      { label: "Run output put in", value: "Wet: 1,800 kg · Dry: 1,600 kg" },
      { label: "Applied from this bin", value: "Dry: 150 kg" },
    ]);
    expect(shownDetails(nodeData(batch.nodes, BIN_NODE.feedstock).details)).toEqual([
      { label: "Code", value: "FB-1" },
      { label: "Holds", value: "Maize cobs" },
      { label: "Draw method", value: "Mass weighted" },
      { label: "Stock now", value: "1,234 kg" },
      { label: "Drawn by these runs", value: "Wet: 5,000 kg" },
    ]);
  });

  it("walks through a shared bin without joining the other run's lineage", () => {
    const fromRun = reachableNodeIds(RUN_1, batch.edges)!;
    expect([...fromRun].sort()).toEqual([
      "application:application-1", DELIVERY_1, PRODUCT_1, "feedstock:feedstock-1", RUN_1,
      BIN_NODE.biochar, BIN_NODE.feedstock, BIN_NODE.product,
    ].sort());
    const fromField = reachableNodeIds("application:application-2", batch.edges)!;
    expect(fromField.has("feedstock:feedstock-2")).toBe(true);
    expect(fromField.has("feedstock:feedstock-1")).toBe(false);
    expect(fromField.has(RUN_1)).toBe(false);
  });

  it("keeps two withdrawals from one bin distinct when only one line has applied mass", () => {
    const sibling = { ...binDeliveryLine(2), dryKg: 75, wetKg: 100 };
    const lineage = binLineage(1, undefined, { recorded: true, additionalLines: [sibling] });
    const onlyFirst = useBatchChainGraph([lineage], [], options);
    expect(edgeData(onlyFirst.edges, `${BIN_NODE.product}->${DELIVERY_1}:line-1`).pctLabel).toBe("100%");
    expect(ids(onlyFirst.edges)).not.toContain(`${BIN_NODE.product}->${DELIVERY_1}:line-2`);
    expect(edgeData(onlyFirst.edges, `order:order-2->${DELIVERY_1}`)).toMatchObject({ wetKg: null, dryKg: null, mass: null });
    expect(shownDetails(nodeData(onlyFirst.nodes, BIN_NODE.product).details)).toContainEqual(
      { label: "Shipped from this bin", value: "Wet: 200 kg · Dry: 180 kg" });
    const forward = binRollForward();
    const shipment = forward.products[0].deliveries[0];
    shipment.delivery.lines = lineage.delivery.lines;
    shipment.lineShares = [{ lineId: sibling.id, wetKg: 100, dryKg: 75 }];
    shipment.wetMassKg = 100;
    shipment.dryMassKg = 75;
    const graph = useBatchChainGraph([lineage], [forward], options);
    const route = `${BIN_NODE.product}->${DELIVERY_1}`;
    expect(edgeData(graph.edges, `${route}:line-1`)).toMatchObject({
      wetKg: 120, dryKg: 90, recordedWetKg: 200, recordedDryKg: 180, massBasis: "applied",
    });
    expect(edgeData(graph.edges, `${route}:line-2`)).toMatchObject({ wetKg: 100, dryKg: 75, massBasis: "recorded" });
    expect(ids(graph.edges)).not.toContain(route);
    const layout = layoutFlowWithWaypoints(graph.nodes, graph.edges, { expandedKinds: new Set() });
    // The chart draws one line per bin and trip; the record sheet keeps one row per order.
    const draws = layout.edges.filter(edge => edge.id.startsWith(route));
    expect(draws).toHaveLength(1);
    expect(recordLinks(BIN_NODE.product, graph.nodes, graph.edges).to.map(link => link.orderCode).sort()).toEqual(["OR-1", "OR-2"]);
  });

  it("keeps recorded shipment mass on the line bin without a product placement", () => {
    const forward = binRollForward();
    const product = forward.products[0];
    product.product.storageBinId = null;
    const shipped = product.deliveries[0];
    shipped.delivery.sourceBinId = null;
    shipped.lineShares = [{ lineId: "line-1", wetKg: 200, dryKg: 180 }];
    const graph = useBatchChainGraph([], [forward], options);
    expect(edgeData(graph.edges, `${BIN_NODE.product}->${DELIVERY_1}`)).toMatchObject({ wetKg: 200, dryKg: 180 });
  });

  it("lights everything that passed through a bin when the bin itself is focused", () => {
    expect(reachableNodeIds(BIN_NODE.biochar, batch.edges)).toEqual(new Set(batch.nodes.filter(node => node.data.kind !== "order").map(node => node.id)));
  });

  it("joins a roll-forward's hops through a bin the rollback already drew", () => {
    const merged = useBatchChainGraph([binLineage(1)], [binRollForward()], options);
    const runToBin = edgeData(merged.edges, `${RUN_1}->${BIN_NODE.biochar}`);
    expect(runToBin.flowKeys).toEqual([`${RUN_1}>`, `${RUN_1}>${PRODUCT_1}`, `${RUN_1}>biochar-product:product-3`]);
    // The rollback's applied share wins the shared edge; the roll-forward adds what it lacks.
    expect(edgeData(merged.edges, `${BIN_NODE.biochar}->${PRODUCT_1}`)).toMatchObject({ dryKg: 90, massBasis: "applied" });
    expect(edgeData(merged.edges, `${BIN_NODE.biochar}->biochar-product:product-3`)).toMatchObject({ wetKg: 100, massBasis: "recorded" });
    expect(reachableNodeIds(RUN_1, merged.edges)!.has("biochar-product:product-3")).toBe(true);
  });

  it("keeps a partly applied product's recorded draw beside its applied share, never summed", () => {
    const merged = useBatchChainGraph([binLineage(1)], [binRollForward()], options);
    // Product 1 drew 300 kg wet (270 dry) and 90 kg dry of it was applied:
    // the applied share is shown and the recorded draw stays on the same link.
    expect(edgeData(merged.edges, `${BIN_NODE.biochar}->${PRODUCT_1}`)).toMatchObject({
      dryKg: 90, massBasis: "applied", recordedWetKg: 300, recordedDryKg: 270,
      // The chip reads the applied share, dry biochar only.
      dryOnly: true, kgLabel: "Dry: 90 kg",
    });
    expect(shownDetails(nodeData(merged.nodes, BIN_NODE.biochar).details).slice(-3)).toEqual([
      { label: "Run output put in", value: "Wet: 1,000 kg · Dry: 900 kg" },
      { label: "Applied from this bin", value: "Dry: 90 kg" },
      { label: "Drawn into products", value: "Wet: 400 kg · Dry: 360 kg" },
    ]);
    const forwardOnly = useBatchChainGraph([], [binRollForward()], options);
    expect(shownDetails(nodeData(forwardOnly.nodes, BIN_NODE.product).details).slice(-2)).toEqual([
      { label: "Products put in", value: "Wet: 1,000 kg · Dry: 900 kg" },
      { label: "Shipped from this bin", value: "Wet: 200 kg · Dry: 180 kg" },
    ]);
  });

  it("keeps the direct hops when the payload has no bins", () => {
    const { nodes, edges } = useChainGraph(binLineage(1, undefined, { bins: [] }), options);
    expect(nodes.some((node) => node.id.startsWith("storage-bin:"))).toBe(false);
    expect(ids(edges)).toEqual([
      `${PRODUCT_1}->${DELIVERY_1}`,
      `${DELIVERY_1}->application:application-1`,
      `feedstock:feedstock-1->${RUN_1}`,
      `order:order-1->${DELIVERY_1}`,
      `${RUN_1}->${PRODUCT_1}`,
    ].sort());
  });

  it("keeps a merged feedstock-lane edge wet only, and a merged applied share dry only", () => {
    const intakes = [`feedstock:feedstock-1->${BIN_NODE.feedstock}`, `feedstock:feedstock-2->${BIN_NODE.feedstock}`];
    const merged = mergeEdgeMass(intakes.map((id) => edgeData(batch.edges, id)));
    expect(merged).toMatchObject({ wetKg: 5_000, dryKg: null, kgLabel: "5,000 kg", wetOnly: true });
    const applied = [`${BIN_NODE.biochar}->${PRODUCT_1}`, `${BIN_NODE.biochar}->biochar-product:product-2`];
    expect(mergeEdgeMass(applied.map((id) => edgeData(batch.edges, id)))).toMatchObject({ dryKg: 150, kgLabel: "Dry: 150 kg", dryOnly: true });
  });
});

describe("mapGraphOf", () => {
  it("names the bin on the records next to it, with no bin stage or step", () => {
    const batch = useBatchChainGraph([binLineage(1), binLineage(2, { wet: 80, dry: 60 })], undefined, options);
    const { nodes } = mapGraphOf(batch.nodes, batch.edges);
    expect(nodes.some((node) => node.id.startsWith("storage-bin:"))).toBe(false);
    const rows = (id: string) => shownDetails(nodeData(nodes, id).details)!.filter((row) => row.label.endsWith(" bin"));
    expect(rows(RUN_1)).toEqual([
      { label: "Feedstock bin", value: "Cob pile" },
      { label: "Biochar bin", value: "Curing pad" },
    ]);
    expect(rows("feedstock:feedstock-1")).toEqual([{ label: "Feedstock bin", value: "Cob pile" }]);
    expect(rows(PRODUCT_1)).toEqual([
      { label: "Biochar bin", value: "Curing pad" },
      { label: "Product bin", value: "Bag store" },
    ]);
    expect(rows(DELIVERY_1)).toEqual([{ label: "Product bin", value: "Bag store" }]);
    expect(rows("application:application-1")).toEqual([]);
  });
});

describe("collapseStorageBins", () => {
  it("gives the maps the record-to-record graph they had before bins", () => {
    const withBins = useBatchChainGraph([binLineage(1)], [binRollForward()], options);
    const before = useBatchChainGraph(
      [binLineage(1, undefined, { bins: [] })],
      [{ ...binRollForward(), bins: [] }],
      options,
    );
    const collapsed = collapseStorageBins(withBins.nodes, withBins.edges);
    expect(collapsed.nodes.map((node) => node.id).sort()).toEqual(before.nodes.map((node) => node.id).sort());
    expect(ids(collapsed.edges)).toEqual(ids(before.edges));
  });

  it("keeps the map's chain ends: a product still in its bin ends a chain", () => {
    const withBins = useBatchChainGraph([], [binRollForward()], options);
    const { nodes, edges } = collapseStorageBins(withBins.nodes, withBins.edges);
    const geo = { facility: { id: "facility-1", code: "FAC-1", name: "Fixture", lat: null, lng: null }, nodes: [], legs: [], warnings: [] };
    const ends = buildChains(buildTraceModel(nodes, edges, geo)).map((chain) => chain.end.id);
    expect(ends).toContain("biochar-product:product-3");
  });

  it("drops no bin that carried a hop when bins are kept for the Flow", () => {
    const withBins = useBatchChainGraph([binLineage(1)], undefined, options);
    expect(withBins.nodes.filter((node) => node.id.startsWith("storage-bin:")).map((node) => node.id).sort())
      .toEqual(BINS.map((bin) => `storage-bin:${bin.id}`).sort());
  });
});

/** Lineage 2 drawing the same intake as lineage 1: one intake, two runs. */
function sharedIntakeLineage(n: 1 | 2) {
  const lineage = binLineage(n, n === 2 ? { wet: 80, dry: 60 } : undefined);
  const source = lineage.sources![0]!;
  const feedstocks = source.feedstocks.map((feedstock) => ({ ...feedstock, id: "feedstock-1", code: "FS-1" }));
  return { ...lineage, feedstocks, sources: [{ ...source, feedstocks }] };
}

describe("bin links carry only what the records show", () => {
  it("keeps the inferred intake link and the intake's own bin when the run recorded no draw from it", () => {
    const lineage = binLineage(1);
    const noDraw = { ...lineage, sources: lineage.sources!.map((source) => ({ ...source, feedstockDraws: [] })) };
    const { edges } = useChainGraph(noDraw, options);
    const intakeToRun = edgeData(edges, `feedstock:feedstock-1->${RUN_1}`);
    expect(intakeToRun).toMatchObject({ inferred: true });
    // Where the intake was received is its own record: the link stays, solid, and the walk stops in the bin.
    expect(edgeData(edges, `feedstock:feedstock-1->${BIN_NODE.feedstock}`)).toMatchObject({
      inferred: false, flowKeys: ["feedstock:feedstock-1>"],
    });
    expect(ids(edges)).not.toContain(`${BIN_NODE.feedstock}->${RUN_1}`);
    expect(reachableNodeIds(RUN_1, edges)!.has(BIN_NODE.feedstock)).toBe(false);
  });

  it("never puts a product into a bin it did not record placing it in", () => {
    const other = { ...BINS[2]!, id: "pb-2", code: "PB-2", name: "Yard store", href: "/storage-bins?bin=pb-2" };
    const lineage = binLineage(1, undefined, { bins: [...BINS, other] });
    const mismatched = { ...lineage, delivery: { ...lineage.delivery, sourceBinId: "pb-2" } };
    const { edges } = useChainGraph(mismatched, options);
    const yard = "storage-bin:pb-2";
    // The delivery's recorded draw from the yard store stays; the product keeps its own placement and its direct link.
    expect(ids(edges)).toContain(`${yard}->${DELIVERY_1}`);
    expect(ids(edges)).not.toContain(`${PRODUCT_1}->${yard}`);
    expect(ids(edges)).toContain(`${PRODUCT_1}->${DELIVERY_1}`);
    expect(ids(edges)).toContain(`${PRODUCT_1}->${BIN_NODE.product}`);
    expect(edgeData(edges, `${yard}->${DELIVERY_1}`).flowKeys).toEqual([`>${DELIVERY_1}`]);
  });

  it("shows the same partly applied product the same way from the application and from the batch", () => {
    const application = useChainGraph(binLineage(1, undefined, { recorded: true }), options);
    const batch = useBatchChainGraph([binLineage(1, undefined, { recorded: true })], [binRollForward()], options);
    for (const graph of [application, batch]) {
      expect(edgeData(graph.edges, `${BIN_NODE.biochar}->${PRODUCT_1}`)).toMatchObject({
        dryKg: 90, massBasis: "applied", recordedWetKg: 300, recordedDryKg: 270, kgLabel: "Dry: 90 kg",
      });
      expect(edgeData(graph.edges, `${BIN_NODE.product}->${DELIVERY_1}`)).toMatchObject({
        wetKg: 120, dryKg: 90, massBasis: "applied", recordedWetKg: 200, recordedDryKg: 180,
      });
    }
    expect(shownDetails(nodeData(application.nodes, BIN_NODE.biochar).details).slice(-3)).toEqual([
      { label: "Run output put in", value: "Wet: 1,000 kg · Dry: 900 kg" },
      { label: "Applied from this bin", value: "Dry: 90 kg" },
      { label: "Drawn into products", value: "Wet: 300 kg · Dry: 270 kg" },
    ]);
  });

  it("sums an intake's draws over a rolled-back run and a run only a roll-forward carries", () => {
    const run2 = binRollForward();
    const source = { ...binSource("run-2", null) };
    const forward = {
      ...run2,
      source: { ...source, feedstocks: source.feedstocks.map((feedstock) => ({ ...feedstock, id: "feedstock-1", code: "FS-1" })) },
      products: [],
    };
    const merged = useBatchChainGraph([binLineage(1)], [binRollForward(), forward], options);
    const intoBin = edgeData(merged.edges, `feedstock:feedstock-1->${BIN_NODE.feedstock}`);
    const toRuns = [RUN_1, "production-run:run-2"].map((run) => edgeData(merged.edges, `${BIN_NODE.feedstock}->${run}`).wetKg!);
    expect(intoBin.wetKg).toBe(toRuns.reduce((sum, kg) => sum + kg, 0));
    expect(intoBin.wetKg).toBe(5_000);
    // The intake's own figure is every run's draw, not the first run's share.
    expect(shownDetails(nodeData(merged.nodes, "feedstock:feedstock-1").details)).toContainEqual({ label: "Wet drawn into runs", value: "5,000 kg" });
  });

  it("lights a shared bin link for a focused run but gives it no chip", () => {
    const batch = useBatchChainGraph([sharedIntakeLineage(1), sharedIntakeLineage(2)], undefined, options);
    const layout = layoutFlowWithWaypoints(batch.nodes, batch.edges, { expandedKinds: new Set() });
    const focus = reachableNodeIds(RUN_1, batch.edges)!;
    const lit = flowLighting(layout, batch.edges, null, focus, reachableNodeIds)!;
    const intoBin = `feedstock:feedstock-1->${BIN_NODE.feedstock}`;
    expect(lit.edgeIds.has(intoBin)).toBe(true);
    expect(lit.chipEdgeIds.has(intoBin)).toBe(false);
    // The bin's link to the focused run moves only that run's draw.
    expect(lit.chipEdgeIds.has(`${BIN_NODE.feedstock}->${RUN_1}`)).toBe(true);
  });
});

describe("small movements", () => {
  it("reads a 0.4 kg intake draw as 0.4 kg on the records the map and the batch build", () => {
    const forward = binRollForward();
    const source = {
      ...forward.source,
      feedstocks: forward.source.feedstocks.map((feedstock) => ({ ...feedstock, wetMassUsedKg: 0.4 })),
    };
    const intake = buildRollForwardGraph({ ...forward, source }, UNKNOWN_FACILITY_TIMEZONE).nodes
      .find((node) => node.id === "feedstock:feedstock-1")!;
    expect(shownDetails(intake.details)).toContainEqual({ label: "Wet drawn into runs", value: "0.4 kg" });
  });
});

describe("an archived bin", () => {
  it("carries the shared archived status, so its badge looks as it does on Storage bins", () => {
    const lineage = binLineage(1, undefined, { bins: BINS.map((bin) => (bin.binType === "biochar_bin" ? { ...bin, archived: true } : bin)) });
    const { nodes } = useChainGraph(lineage, options);
    expect(nodeData(nodes, BIN_NODE.biochar).status).toBe("archived");
    expect(nodeData(nodes, BIN_NODE.product).status).toBeNull();
  });
});
