import { describe, expect, it } from "vitest";
import type { Node } from "@xyflow/react";
import { UNKNOWN_FACILITY_TIMEZONE } from "@/lib/date-utils";
import { BIN_NODE, binLineage, binRollForward } from "@/lib/chain-of-custody/bin-test-fixtures";
import type { ChainNodeData } from "./chain-node";
import { binFlowRows, detailRows, keyFigure, linkFigure, recordLinks } from "./chain-record-links";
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

  it("keeps a bin's applied share and its recorded draw on separate rows, never summed", () => {
    expect(rows(merged.nodes, merged.edges, BIN_NODE.biochar)).toEqual({
      from: ["PR-1: 1,000 kg wet · 900 kg dry"],
      to: ["BP-1: Applied 90 kg dry", "BP-3: Drawn 100 kg wet · 90 kg dry"],
    });
    expect(binFlowRows(dataOf(merged.nodes, BIN_NODE.biochar))).toEqual([
      { label: "Run output put in", value: "Wet: 1,000 kg · Dry: 900 kg" },
      { label: "Applied from this bin", value: "Dry: 90 kg" },
      { label: "Drawn, not applied yet", value: "Wet: 100 kg · Dry: 90 kg" },
    ]);
  });

  it("names what a product drew from its bin and where it went, each row moving to a record", () => {
    expect(rows(merged.nodes, merged.edges, PRODUCT_3)).toEqual({
      from: ["Curing pad: Drawn 100 kg wet · 90 kg dry"],
      to: ["Bag store: 500 kg wet · 450 kg dry"],
    });
    const product1 = rows(merged.nodes, merged.edges, PRODUCT_1);
    expect(product1.from).toEqual(["Curing pad: Applied 90 kg dry"]);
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
    expect(detailRows(bin, null)).toEqual([{ label: "Holds", value: "Biochar" }, { label: "Stock mode", value: "Mix bin" }]);
  });

  it("states a run's feedstock basis, wet drawn first, and says each fact once", () => {
    const run = dataOf(merged.nodes, RUN_1);
    const links = recordLinks(RUN_1, merged.nodes, merged.edges);
    expect(run.details.map((row) => row.label)).toEqual(["Biochar out", "Feedstock in", "Applied from this run"]);
    expect(run.details[1]!.value).toMatch(/^Wet: 3,000 kg · Dry: /);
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
