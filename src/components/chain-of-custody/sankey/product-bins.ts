/**
 * The product bin each biochar product sits in, from the payload's own
 * links (`storageBinId` and the bin records it carries), so the Sankey's In
 * storage rows can name where the biochar waits. Names only: no figure.
 */
import type { ChainOfCustodyData, ChainStorageBinLineage } from "@/data-access/chain-of-custody";
import type { ChainRunRollForward } from "@/data-access/chain-of-custody-roll-forward";

type BinRecords = readonly ChainStorageBinLineage[] | undefined;
type ProductWithBin = { id: string; storageBinId?: string | null } | null | undefined;

/** Product id → its product bin's name, for every product whose bin record loaded. */
export function productBinNames(
  lineages: readonly ChainOfCustodyData[],
  rollForwards: readonly ChainRunRollForward[],
): Map<string, string> {
  const names = new Map<string, string>();
  const add = (product: ProductWithBin, bins: BinRecords) => {
    if (!product?.storageBinId || names.has(product.id)) return;
    const bin = bins?.find((candidate) => candidate.id === product.storageBinId && candidate.binType === "product_bin");
    if (bin) names.set(product.id, bin.name);
  };
  for (const lineage of lineages) {
    add(lineage.biocharProduct, lineage.bins);
    for (const entry of lineage.products ?? []) add(entry.product, lineage.bins);
  }
  for (const rollForward of rollForwards) {
    for (const { product } of rollForward.products) add(product, rollForward.bins);
  }
  return names;
}
