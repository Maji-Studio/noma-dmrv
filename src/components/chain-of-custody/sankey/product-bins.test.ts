import { describe, expect, it } from "vitest";
import { BINS, binLineage, binRollForward } from "@/lib/chain-of-custody/bin-test-fixtures";
import { buildBatchSankey } from "@/lib/chain-of-custody/sankey";
import { productBinNames } from "./product-bins";
import { buildWaterfall } from "./waterfall-model";

describe("productBinNames", () => {
  it("names the product bin of every product whose bin loaded, from rollbacks and roll-forwards", () => {
    const names = productBinNames([binLineage(1), binLineage(2)], [binRollForward()]);
    expect([...names].sort()).toEqual([
      ["product-1", "Bag store"],
      ["product-2", "Bag store"],
      ["product-3", "Bag store"],
    ]);
  });

  it("names nothing when the bin record is not on the payload", () => {
    expect(productBinNames([binLineage(1, undefined, { bins: BINS.slice(0, 2) })], []).size).toBe(0);
  });
});

/**
 * Lineage n as the batch projection builds it for an application with no
 * saved source allocation (`sourceLineageFromRunFact(run, null)`): the
 * product's own mass (500 kg at 10% moisture, 450 kg dry) stands for the
 * product column, so what is not applied yet is in storage.
 */
function withoutAllocation(n: 1 | 2) {
  const lineage = binLineage(n);
  return {
    ...lineage,
    sources: lineage.sources!.map((source) => ({ ...source, allocatedWetMassKg: null, allocatedDryMassKg: null })),
  };
}

describe("the Sankey's In storage rows", () => {
  it("name the product bin after the blend, and leave the mass and other columns as they were", () => {
    const lineages = [withoutAllocation(1), withoutAllocation(2)];
    const sankey = buildBatchSankey(lineages);
    const plain = buildWaterfall(sankey);
    const named = buildWaterfall(sankey, { productBins: productBinNames(lineages, []) });
    const storage = named.items.find((item) => item.key === "in_storage")!;
    expect(storage.records.map((record) => [record.code, record.binName])).toEqual([
      ["BP-1", "Bag store"],
      ["BP-2", "Bag store"],
    ]);
    const strip = (model: typeof named) =>
      model.items.map((item) => ({ ...item, records: item.records.map((record) => ({ ...record, binName: undefined })) }));
    expect(strip(named)).toEqual(strip(plain));
    expect(named.items.find((item) => item.key === "applied")!.records.every((record) => record.binName === undefined)).toBe(true);
  });

  it("never appear for applications with saved allocations: the product column is the applied share", () => {
    const lineages = [binLineage(1), binLineage(2)];
    const named = buildWaterfall(buildBatchSankey(lineages), { productBins: productBinNames(lineages, []) });
    expect(named.items.some((item) => item.key === "in_storage")).toBe(false);
  });
});
