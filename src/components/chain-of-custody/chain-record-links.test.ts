import { describe, expect, it } from "vitest";
import type { Node } from "@xyflow/react";
import { UNKNOWN_FACILITY_TIMEZONE } from "@/lib/date-utils";
import { BIN_NODE, binLineage, binRollForward } from "@/lib/chain-of-custody/bin-test-fixtures";
import type { ChainNodeData } from "./chain-node";
import { detailText } from "./lineage-detail";
import { shownDetails } from "./lineage-detail-test-fixtures";
import { binFlowRows, detailRows, keyFigure, linkFigure, linkMassText, recordLinks, recordSheetHref, restatedLinkIds } from "./chain-record-links";
import { useBatchChainGraph, useChainGraph } from "./use-chain-graph";

const options = { timeZone: UNKNOWN_FACILITY_TIMEZONE };
const RUN_1 = "production-run:run-1";
const PRODUCT_1 = "biochar-product:product-1";
const PRODUCT_3 = "biochar-product:product-3";
const dataOf = (nodes: Node[], id: string) => nodes.find((node) => node.id === id)!.data as unknown as ChainNodeData;

/** Each neighbour as "<code>: <figure>", as the sheet's rows read. */
function rows(nodes: Node[], edges: Parameters<typeof recordLinks>[2], id: string) {
  const { kind } = dataOf(nodes, id);
  const links = recordLinks(id, nodes, edges);
  const read = (direction: "from" | "to") =>
    links[direction].map((link) => `${link.data.shortCode}: ${linkFigure(kind, link, direction) ?? ""}`);
  return { from: read("from"), to: read("to") };
}

describe("the record sheet's Came from and Went to", () => {
  // Run 1 rolled back (applied to field 1) and forward (product 3 still in its bin).
  const merged = useBatchChainGraph([binLineage(1)], [binRollForward()], options);

  it("keeps a bin's applied share and its recorded draw apart, never summed, and loses neither", () => {
    expect(rows(merged.nodes, merged.edges, BIN_NODE.biochar)).toEqual({
      from: ["PR-1: 1,000 kg wet · 900 kg dry"],
      to: ["BP-1: Applied 90 kg dry, drawn 300 kg wet · 270 kg dry", "BP-3: Drawn 100 kg wet · 90 kg dry"],
    });
    expect(shownDetails(binFlowRows(dataOf(merged.nodes, BIN_NODE.biochar)))).toEqual([
      { label: "Run output put in", value: "Wet: 1,000 kg · Dry: 900 kg" },
      { label: "Applied from this bin", value: "Dry: 90 kg" },
      { label: "Drawn into products", value: "Wet: 400 kg · Dry: 360 kg" },
    ]);
  });

  it("names the not yet applied draws apart when some link out has no recorded draw", () => {
    // Run 2 is rolled back only, so product 2's link carries its applied share alone.
    const mixed = useBatchChainGraph([binLineage(1), binLineage(2, { wet: 80, dry: 60 })], [binRollForward()], options);
    expect(shownDetails(binFlowRows(dataOf(mixed.nodes, BIN_NODE.biochar)))).toEqual([
      { label: "Run output put in", value: "Wet: 1,800 kg · Dry: 1,600 kg" },
      { label: "Applied from this bin", value: "Dry: 150 kg" },
      { label: "Drawn, not applied yet", value: "Wet: 100 kg · Dry: 90 kg" },
    ]);
  });

  it("names what a product drew from its bin and where it went, each row moving to a record", () => {
    expect(rows(merged.nodes, merged.edges, PRODUCT_3)).toEqual({
      from: ["Curing pad: Drawn 100 kg wet · 90 kg dry"],
      to: ["Bag store: 500 kg wet · 450 kg dry"],
    });
    const product1 = rows(merged.nodes, merged.edges, PRODUCT_1);
    expect(product1.from).toEqual(["Curing pad: Applied 90 kg dry, drawn 300 kg wet · 270 kg dry"]);
    expect(product1.to).toEqual(["Bag store: 500 kg wet · 450 kg dry"]);
    expect(recordLinks(PRODUCT_1, merged.nodes, merged.edges).to[0]!.nodeId).toBe(BIN_NODE.product);
  });

  it("reads the feedstock lane in wet kg only and marks the intake link as worked out", () => {
    expect(rows(merged.nodes, merged.edges, RUN_1).from).toEqual(["Cob pile: Drawn 3,000 kg wet"]);
    const intake = recordLinks("feedstock:feedstock-1", merged.nodes, merged.edges).to;
    expect(intake.map((link) => [link.data.shortCode, link.inferred, linkFigure("feedstock", link, "to")])).toEqual([
      ["Cob pile", true, "3,000 kg wet"],
    ]);
  });

  it("reads a lineage without bins record to record, with the reactor as equipment", () => {
    const lineage = binLineage(1, undefined, { bins: [] });
    const reactor = { id: "reactor-1", code: "RX-1", identifier: "Kiln A", reactorType: null, href: "/reactors" };
    const plain = useChainGraph({ ...lineage, sources: [{ ...lineage.sources![0]!, reactor }] }, options);
    expect(rows(plain.nodes, plain.edges, RUN_1)).toEqual({
      from: ["FS-1: 3,000 kg wet", "Kiln A: Reactor used"],
      to: ["BP-1: 120 kg wet · 90 kg dry"],
    });
  });
});

describe("the record sheet's key figure and details", () => {
  const merged = useBatchChainGraph([binLineage(1)], [binRollForward()], options);

  it("leads a run with its wet and dry output and keeps the other rows for Details", () => {
    const run = dataOf(merged.nodes, RUN_1);
    const figure = keyFigure(run);
    expect(figure).toMatchObject({ label: "Biochar out", wet: "1,000 kg", dry: "900 kg" });
    expect(detailRows(run, figure).map((row) => row.label)).not.toContain("Biochar out");
  });

  it("leads an intake with its wet allocation only", () => {
    expect(keyFigure(dataOf(merged.nodes, "feedstock:feedstock-1"))).toMatchObject({ label: "Wet drawn into runs", wet: "3,000 kg", dry: null });
  });

  it("leaves a bin's code, stock and flow rows to their own places", () => {
    const bin = dataOf(merged.nodes, BIN_NODE.biochar);
    // A biochar bin's contents are its kind, said in the header: no Holds row.
    expect(shownDetails(detailRows(bin, null))).toEqual([{ label: "Stock mode", value: "Mix: one blended pile" }]);
  });

  it("states a run's feedstock basis, wet drawn first, and says each fact once", () => {
    const run = dataOf(merged.nodes, RUN_1);
    const links = recordLinks(RUN_1, merged.nodes, merged.edges);
    expect(run.details.map((row) => row.label)).toEqual(["Biochar out", "Feedstock in", "Applied from this run"]);
    expect(detailText(run.details[1]!)).toMatch(/^Wet: 3,000 kg · Dry: /);
    expect(detailRows(run, keyFigure(run), links).map((row) => row.label)).toEqual(["Feedstock in", "Applied from this run"]);

    // Without bins the applied share is what "Went to" already totals: it goes.
    const plain = useChainGraph(binLineage(1, undefined, { bins: [] }), options);
    const plainRun = dataOf(plain.nodes, RUN_1);
    const plainLinks = recordLinks(RUN_1, plain.nodes, plain.edges);
    expect(plainLinks.to.map((link) => linkFigure("productionRun", link, "to"))).toEqual(["120 kg wet · 90 kg dry"]);
    expect(detailRows(plainRun, keyFigure(plainRun), plainLinks).map((row) => row.label)).toEqual(["Feedstock in"]);
  });

  it("leaves out a row that repeats the title", () => {
    const application = dataOf(merged.nodes, "application:application-1");
    expect(application.details.map((row) => row.label)).toContain("Field");
    expect(detailRows(application, keyFigure(application)).map((row) => row.label)).not.toContain("Field");
  });
});

describe("the record sheet says each figure once, and in full", () => {
  const single = useChainGraph(binLineage(1), options);

  it("shows a sub-kilogram movement at the precision that keeps it visible", () => {
    expect(linkMassText({ wetKg: 0.4, dryKg: 0.04, wetOnly: false, dryOnly: false })).toBe("0.4 kg wet · 0.04 kg dry");
    expect(linkMassText({ wetKg: 28.84, dryKg: null, wetOnly: false, dryOnly: false })).toBe("28.8 kg wet");
  });

  it("keeps a row as a link without its figure when it only repeats the summary above", () => {
    const bin = dataOf(single.nodes, BIN_NODE.biochar);
    const links = recordLinks(BIN_NODE.biochar, single.nodes, single.edges);
    // One run in, one product out: each moves exactly its side's "In this lineage" row.
    expect([...restatedLinkIds(bin, keyFigure(bin), links)].sort()).toEqual([PRODUCT_1, RUN_1].sort());
    // Two links on a side: each keeps its own figure.
    const merged = useBatchChainGraph([binLineage(1), binLineage(2, { wet: 80, dry: 60 })], undefined, options);
    const shared = dataOf(merged.nodes, BIN_NODE.biochar);
    expect(restatedLinkIds(shared, keyFigure(shared), recordLinks(BIN_NODE.biochar, merged.nodes, merged.edges)).size).toBe(0);
  });

  it("drops a partly applied link's figure only when both its amounts are stated above", () => {
    const application = useChainGraph(binLineage(1, undefined, { recorded: true }), options);
    const bin = dataOf(application.nodes, BIN_NODE.biochar);
    const links = recordLinks(BIN_NODE.biochar, application.nodes, application.edges);
    expect(links.to.map((link) => link.nodeId)).toEqual([PRODUCT_1]);
    // "Applied from this bin" and "Drawn into products" already state both amounts.
    expect(restatedLinkIds(bin, keyFigure(bin), links).has(PRODUCT_1)).toBe(true);
    // With two products out of the bin each keeps its own figure.
    const merged = useBatchChainGraph([binLineage(1, undefined, { recorded: true })], [binRollForward()], options);
    const shared = dataOf(merged.nodes, BIN_NODE.biochar);
    expect(restatedLinkIds(shared, keyFigure(shared), recordLinks(BIN_NODE.biochar, merged.nodes, merged.edges)).has(PRODUCT_1)).toBe(false);
  });

  it("drops the figure of an intake's single direct run link that repeats its key figure", () => {
    const plain = useChainGraph(binLineage(1, undefined, { bins: [] }), options);
    const intake = dataOf(plain.nodes, "feedstock:feedstock-1");
    const links = recordLinks("feedstock:feedstock-1", plain.nodes, plain.edges);
    expect(links.to.map((link) => [link.nodeId, link.inferred])).toEqual([[RUN_1, true]]);
    expect(restatedLinkIds(intake, keyFigure(intake), links).has(RUN_1)).toBe(true);
  });

  it("shows a product's recorded draw when its applied share is unknown", () => {
    const lineage = binLineage(1, undefined, { recorded: true });
    const unknown = { ...lineage, sources: lineage.sources!.map((source) => ({ ...source, allocatedWetMassKg: null, allocatedDryMassKg: null })) };
    const graph = useChainGraph(unknown, options);
    const [link] = recordLinks(PRODUCT_1, graph.nodes, graph.edges).from.filter((entry) => entry.nodeId === BIN_NODE.biochar);
    expect(linkFigure("biocharProduct", link!, "from")).toBe("Drawn 300 kg wet · 270 kg dry");
  });

  it("compares figures as numbers on one basis, never as text", () => {
    const run = dataOf(single.nodes, RUN_1);
    const links = recordLinks(RUN_1, single.nodes, single.edges);
    // The run's applied share and its recorded output into the bin are different facts.
    expect(detailRows(run, keyFigure(run), links).map((row) => row.label)).toContain("Applied from this run");
    const relabelled = {
      ...run,
      details: run.details.map((row) =>
        row.label === "Applied from this run" && "comparison" in row
          ? { ...row, comparison: { ...row.comparison!, basis: "recorded" as const } }
          : row),
    };
    expect(detailRows(relabelled, keyFigure(relabelled), links).map((row) => row.label)).toContain("Applied from this run");
  });

  it("opens the record itself from the sheet, on the lineage's facility", () => {
    const run = dataOf(single.nodes, RUN_1);
    expect(recordSheetHref(RUN_1, run, "facility-1")).toBe("/production-runs?facility=facility-1&run=run-1");
    const bin = dataOf(single.nodes, BIN_NODE.biochar);
    expect(recordSheetHref(BIN_NODE.biochar, bin, "facility-1")).toBe(bin.href);
    expect(recordSheetHref(RUN_1, { ...run, href: null }, "facility-1")).toBeNull();
  });
});
