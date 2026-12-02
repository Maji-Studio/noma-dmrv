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

/** Lineage n with 300 kg dry allocated to its product and 90 kg applied: the rest is in storage. */
function withStock(n: 1 | 2) {
  const lineage = binLineage(n);
  return { ...lineage, sources: lineage.sources!.map((source) => ({ ...source, allocatedDryMassKg: 300 })) };
}

describe("the Sankey's In storage rows", () => {
  it("name the product bin after the blend, and leave the mass and other columns as they were", () => {
    const lineages = [withStock(1), withStock(2)];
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
});
