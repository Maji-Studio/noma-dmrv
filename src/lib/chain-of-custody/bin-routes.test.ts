import { describe, expect, it } from "vitest";
import { buildBatchSankey } from "./sankey";
import { extractLineageFacts } from "./lineage-facts";
import {
  BIN_NODE,
  BINS,
  DRAW_WET,
  PLACED,
  RUN_OUTPUT,
  binLineage,
  binRollForward,
} from "./bin-test-fixtures";
import {
  buildRollbackMassTotals,
  buildRollForwardMassTotals,
  flowEdgeId,
} from "./lineage-mass-totals";
import { binFlows, rollbackBinRoutes, totalBinRoutes } from "./bin-routes";
import { intakeWetDrawnKg } from "./sources";

const RUN_1 = "production-run:run-1";
const PRODUCT_1 = "biochar-product:product-1";
const DELIVERY_1 = "delivery:delivery-1";

/** The payload as it was before bins: no bin ids, no bin records. */
function withoutBins(lineage: ReturnType<typeof binLineage>) {
  const strip = <T extends object>(record: T, keys: string[]) =>
    Object.fromEntries(Object.entries(record).filter(([key]) => !keys.includes(key))) as T;
  const sources = lineage.sources!.map((source) => ({
    ...strip(source, ["feedstockDraws", "sourceBinId"]),
    productionRun: strip(source.productionRun, ["biocharStorageBinId"]),
    feedstocks: source.feedstocks.map((feedstock) => strip(feedstock, ["storageBinId"])),
  }));
  return {
    ...strip(lineage, ["bins"]),
    sources,
    productionRun: sources[0].productionRun,
    feedstocks: sources[0].feedstocks,
    biocharProduct: strip(lineage.biocharProduct!, ["storageBinId", "placedWetMassKg", "placedDryBiocharKg"]),
    delivery: strip(lineage.delivery, ["sourceBinId"]),
  };
}

describe("rollback bin totals", () => {
  const lineages = [binLineage(1), binLineage(2, { wet: 80, dry: 60 })];
  const totals = buildRollbackMassTotals(lineages);
  const binEdge = (from: string, to: string) => totals.binEdges!.get(flowEdgeId(from, to))!;

  it("routes every hop through the bin that recorded it", () => {
    expect([...totals.binEdges!.keys()].sort()).toEqual([
      `biochar-product:product-1->${BIN_NODE.product}`,
      `biochar-product:product-2->${BIN_NODE.product}`,
      `feedstock:feedstock-1->${BIN_NODE.feedstock}`,
      `feedstock:feedstock-2->${BIN_NODE.feedstock}`,
      `production-run:run-1->${BIN_NODE.biochar}`,
      `production-run:run-2->${BIN_NODE.biochar}`,
      `${BIN_NODE.biochar}->biochar-product:product-1`,
      `${BIN_NODE.biochar}->biochar-product:product-2`,
      `${BIN_NODE.feedstock}->production-run:run-1`,
      `${BIN_NODE.feedstock}->production-run:run-2`,
      `${BIN_NODE.product}->delivery:delivery-1`,
      `${BIN_NODE.product}->delivery:delivery-2`,
    ]);
  });

  it("puts recorded placements in and the hop's own mass out", () => {
    expect(binEdge(`feedstock:feedstock-1`, BIN_NODE.feedstock)).toMatchObject({
      wetKg: DRAW_WET["run-1"], dryKg: null, inferred: true, wetOnly: true, basis: "recorded",
    });
    expect(binEdge(BIN_NODE.feedstock, RUN_1)).toMatchObject({ wetKg: DRAW_WET["run-1"], inferred: false });
    expect(binEdge(RUN_1, BIN_NODE.biochar)).toMatchObject({
      wetKg: RUN_OUTPUT["run-1"].wet, dryKg: RUN_OUTPUT["run-1"].dry, basis: "recorded", footing: "dry",
    });
    // The applied wet is the product's, ingredients included, so a biochar bin carries dry only.
    expect(binEdge(BIN_NODE.biochar, PRODUCT_1)).toMatchObject({ wetKg: null, dryKg: 90, basis: "applied", dryOnly: true });
    expect(binEdge(PRODUCT_1, BIN_NODE.product)).toMatchObject({ wetKg: PLACED.wet, dryKg: PLACED.dry });
    expect(binEdge(BIN_NODE.product, DELIVERY_1)).toMatchObject({ wetKg: 120, dryKg: 90, unit: "tDry", basis: "applied" });
  });

  it("names the record hop each bin edge carries", () => {
    expect(binEdge(BIN_NODE.feedstock, RUN_1).flowKeys).toEqual([">production-run:run-1", `feedstock:feedstock-1>${RUN_1}`]);
    expect(binEdge(RUN_1, BIN_NODE.biochar).flowKeys).toEqual([`${RUN_1}>`, `${RUN_1}>${PRODUCT_1}`]);
    expect(binEdge(BIN_NODE.product, DELIVERY_1).flowKeys).toEqual([`${PRODUCT_1}>${DELIVERY_1}`]);
  });

  it("counts a run's output once however many applications it fed, and sums their applied shares", () => {
    const twice = buildRollbackMassTotals([binLineage(1), binLineage(1, { wet: 30, dry: 20 }, { applicationId: "application-3" })]);
    const edge = (from: string, to: string) => twice.binEdges!.get(flowEdgeId(from, to))!;
    expect(edge(RUN_1, BIN_NODE.biochar)).toMatchObject({ wetKg: RUN_OUTPUT["run-1"].wet, dryKg: RUN_OUTPUT["run-1"].dry });
    expect(edge(BIN_NODE.feedstock, RUN_1).wetKg).toBe(DRAW_WET["run-1"]);
    expect(edge(PRODUCT_1, BIN_NODE.product).wetKg).toBe(PLACED.wet);
    expect(edge(BIN_NODE.biochar, PRODUCT_1)).toMatchObject({ wetKg: null, dryKg: 110 });
    expect(edge(BIN_NODE.product, DELIVERY_1)).toMatchObject({ wetKg: 150, dryKg: 110 });
  });

  it("totals what went into and out of each bin, each out basis apart", () => {
    const flows = binFlows(totals.binEdges!.values());
    expect(flows.get(BIN_NODE.feedstock)).toEqual({
      in: { wet: 5_000, dry: null, known: true },
      out: { recorded: { wet: 5_000, dry: null, known: true } },
    });
    expect(flows.get(BIN_NODE.biochar)).toEqual({
      in: { wet: 1_800, dry: 1_600, known: true },
      out: { applied: { wet: null, dry: 150, known: true } },
    });
  });

  it("draws the delivery's recorded bin even when the application names no product", () => {
    const lineage = binLineage(1);
    const routes = rollbackBinRoutes({ ...lineage, biocharProduct: null });
    const intoDelivery = routes.filter((route) => route.to === DELIVERY_1);
    expect(intoDelivery).toEqual([expect.objectContaining({ from: BIN_NODE.product, flowKey: `>${DELIVERY_1}`, basis: "applied" })]);
    expect(routes.some((route) => route.to === BIN_NODE.product)).toBe(false);
  });

  it("keeps an intake's recorded bin but no bin to run hop when its run recorded no draw from the bin", () => {
    const lineage = binLineage(1);
    const noDraw = { ...lineage, sources: lineage.sources!.map((source) => ({ ...source, feedstockDraws: [] })) };
    const touching = rollbackBinRoutes(noDraw).filter((route) => route.from === BIN_NODE.feedstock || route.to === BIN_NODE.feedstock);
    expect(touching).toEqual([expect.objectContaining({
      from: "feedstock:feedstock-1", to: BIN_NODE.feedstock, flowKey: "feedstock:feedstock-1>", inferred: false,
    })]);
    expect(touching[0]!.mass).toBeUndefined();
  });

  it("keeps the direct hop when the bin's record is missing", () => {
    expect(rollbackBinRoutes(binLineage(1, undefined, { bins: [] }))).toEqual([]);
    const partial = buildRollbackMassTotals([binLineage(1, undefined, { bins: BINS.filter((bin) => bin.binType !== "product_bin") })]);
    expect([...partial.binEdges!.keys()].some((id) => id.includes(BIN_NODE.product))).toBe(false);
  });

  it("leaves the record totals, the Sankey and the lineage facts exactly as before", () => {
    const bare = lineages.map(withoutBins);
    const before = buildRollbackMassTotals(bare);
    expect(totals.nodes).toEqual(before.nodes);
    expect(totals.edges).toEqual(before.edges);
    expect(buildBatchSankey(lineages)).toEqual(buildBatchSankey(bare));
    expect(extractLineageFacts(lineages)).toEqual(extractLineageFacts(bare));
  });
});

describe("roll-forward bin totals", () => {
  const totals = buildRollForwardMassTotals([binRollForward()]);
  const binEdge = (from: string, to: string) => totals.binEdges!.get(flowEdgeId(from, to))!;

  it("carries recorded draws and the run's shipped share", () => {
    expect(binEdge(BIN_NODE.biochar, PRODUCT_1)).toMatchObject({ wetKg: 300, dryKg: 270, basis: "recorded" });
    expect(binEdge(BIN_NODE.biochar, "biochar-product:product-3")).toMatchObject({ wetKg: 100, dryKg: 90 });
    // A single recorded share keeps its exact kg.
    expect(binEdge(BIN_NODE.product, DELIVERY_1)).toMatchObject({ wetKg: 200, dryKg: 180, unit: "tDry", basis: "recorded" });
    expect(binEdge("biochar-product:product-3", BIN_NODE.product).flowKeys).toEqual(["biochar-product:product-3>"]);
  });

  it("totals the run's output against what its products drew", () => {
    expect(binFlows(totals.binEdges!.values()).get(BIN_NODE.biochar)).toEqual({
      in: { wet: RUN_OUTPUT["run-1"].wet, dry: RUN_OUTPUT["run-1"].dry, known: true },
      out: { recorded: { wet: 400, dry: 360, known: true } },
    });
  });
});

describe("bin edge totals across bases", () => {
  it("shows an edge's applied share and keeps its recorded draw beside it, never summed", () => {
    const route = { from: BIN_NODE.biochar, to: PRODUCT_1, flowKey: `${RUN_1}>${PRODUCT_1}`, inferred: false, unit: "kg" as const };
    const total = totalBinRoutes([
      { ...route, basis: "applied", mass: { wet: null, dry: 90 }, dryOnly: true },
      { ...route, basis: "recorded", mass: { wet: 300, dry: 270 }, dedupe: flowEdgeId(BIN_NODE.biochar, PRODUCT_1) },
      { ...route, basis: "recorded", mass: { wet: 300, dry: 270 }, dedupe: flowEdgeId(BIN_NODE.biochar, PRODUCT_1) },
    ]).get(flowEdgeId(BIN_NODE.biochar, PRODUCT_1))!;
    expect(total).toMatchObject({ basis: "applied", wetKg: null, dryKg: 90, dryOnly: true, recorded: { wetKg: 300, dryKg: 270 } });
  });

  it("sums each intake's draws over every run that drew it, counting each run once", () => {
    const one = binLineage(1).sources![0]!;
    const two = binLineage(2).sources![0]!;
    const shared = { ...two, feedstocks: two.feedstocks.map((feedstock) => ({ ...feedstock, id: "feedstock-1" })) };
    expect(intakeWetDrawnKg([one, one, shared]).get("feedstock-1")).toBe(5_000);
    const unknown = { ...shared, feedstocks: shared.feedstocks.map((feedstock) => ({ ...feedstock, wetMassUsedKg: null })) };
    expect(intakeWetDrawnKg([one, unknown]).get("feedstock-1")).toBeNull();
  });
});

describe("bin edge sums", () => {
  it("reads unknown when one contribution is unknown, never the known part as the total", () => {
    const route = { from: "feedstock:feedstock-1", to: BIN_NODE.feedstock, inferred: true, basis: "recorded" as const, unit: "kg" as const, wetOnly: true };
    const total = totalBinRoutes([
      { ...route, flowKey: `feedstock:feedstock-1>${RUN_1}`, mass: { wet: 30, dry: null }, dedupe: "a" },
      { ...route, flowKey: "feedstock:feedstock-1>production-run:run-2", mass: { wet: null, dry: null }, dedupe: "b" },
    ]).get(flowEdgeId("feedstock:feedstock-1", BIN_NODE.feedstock))!;
    expect(total.wetKg).toBeNull();
  });
});
