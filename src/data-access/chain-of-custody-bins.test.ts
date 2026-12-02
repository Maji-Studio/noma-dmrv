/**
 * The pure appliers that stamp bin facts onto a lineage: a chain read with
 * no bin fields comes out exactly as the bin fixtures, which the bin routes
 * and the Flow graph suites draw from.
 */
import { describe, expect, it } from "vitest";
import {
  BIN_NODE,
  BINS,
  BIOCHAR_BIN,
  DRAW_WET,
  FEEDSTOCK_BIN,
  PLACED,
  PRODUCT_BIN,
  binLineage,
  binRollForward,
} from "@/lib/chain-of-custody/bin-test-fixtures";
import { rollbackBinRoutes, rollForwardBinRoutes } from "@/lib/chain-of-custody/bin-routes";
import { applyBinFactsToChain, applyBinFactsToRollForward, EMPTY_LINEAGE_BIN_FACTS, type LineageBinFacts } from "./chain-of-custody-bins";

const facts: LineageBinFacts = {
  bins: Object.fromEntries(BINS.map((bin) => [bin.id, bin])),
  feedstockBinIds: { "feedstock-1": FEEDSTOCK_BIN },
  runFeedstockDraws: { "run-1": [{ binId: FEEDSTOCK_BIN, wetMassKg: DRAW_WET["run-1"] }] },
  runOutputBinIds: { "run-1": BIOCHAR_BIN },
  productSourceBinIds: { "product-1:run-1": BIOCHAR_BIN, "product-3:run-1": BIOCHAR_BIN },
  productPlacements: {
    "product-1": { binId: PRODUCT_BIN, wetMassKg: PLACED.wet, dryBiocharKg: PLACED.dry },
    "product-3": { binId: PRODUCT_BIN, wetMassKg: PLACED.wet, dryBiocharKg: PLACED.dry },
  },
  deliveryBinIds: { "delivery-1": PRODUCT_BIN },
};

/** Bins compare as a set: the applier lists them by id. */
const byId = <T extends { bins?: Array<{ id: string }> }>(record: T) => ({
  ...record, bins: [...(record.bins ?? [])].sort((left, right) => left.id.localeCompare(right.id)),
});

/** The chain as read before bin facts are applied: every bin field empty. */
function bare() {
  const chain = applyBinFactsToChain(binLineage(1), EMPTY_LINEAGE_BIN_FACTS);
  expect(chain.bins).toEqual([]);
  expect(rollbackBinRoutes(chain)).toEqual([]);
  return chain;
}

describe("applying bin facts to a lineage", () => {
  it("stamps every bin link of a rollback and lists the bins it reaches", () => {
    const chain = applyBinFactsToChain(bare(), facts);
    expect(byId(chain)).toEqual(byId(binLineage(1)));
    expect(rollbackBinRoutes(chain).map((route) => route.to)).toContain(BIN_NODE.product);
  });

  it("stamps a roll-forward's draws, products and shipments", () => {
    const forward = applyBinFactsToRollForward(applyBinFactsToRollForward(binRollForward(), EMPTY_LINEAGE_BIN_FACTS), facts);
    expect(byId(forward)).toEqual(byId(binRollForward()));
    expect(new Set(rollForwardBinRoutes(forward).flatMap((route) => [route.from, route.to]).filter((id) => id.startsWith("storage-bin:"))))
      .toEqual(new Set(Object.values(BIN_NODE)));
  });

  it("lists only the bins a link reaches", () => {
    const onlyDelivery = { ...EMPTY_LINEAGE_BIN_FACTS, bins: facts.bins, deliveryBinIds: facts.deliveryBinIds };
    expect(applyBinFactsToChain(bare(), onlyDelivery).bins?.map((bin) => bin.id)).toEqual([PRODUCT_BIN]);
  });
});
