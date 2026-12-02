/**
 * PROTOTYPE fixtures for `?scenario=`: the states the Mafinga seed cannot
 * show. `nostock` and `nobins` rewrite the real payload; `many` replaces it
 * with a synthetic credit batch (client side only, never saved).
 */
import type {
  ChainFeedstockLineage,
  ChainOfCustodyData,
  ChainSourceLineage,
  ChainStorageBinLineage,
} from "@/data-access/chain-of-custody";
import type { CreditBatchChainData } from "@/data-access/chain-of-custody-batch";
import type { ChainRunRollForward } from "@/data-access/chain-of-custody-roll-forward";
import { kgToTonnes } from "@/lib/calculations/unit-conversions";
import { buildBatchSankey } from "@/lib/chain-of-custody/sankey";
import type { Scenario } from "./params";

type BinList = ChainStorageBinLineage[] | undefined;

function mapBins<T extends { bins?: ChainStorageBinLineage[] }>(value: T, map: (bins: BinList) => BinList): T {
  return { ...value, bins: map(value.bins) };
}

/** The first output bin loses its stock reading: what the loader sends when layers cannot be resolved. */
function unreadableStock(bins: BinList, targetId: string | null): BinList {
  return bins?.map((bin) => (bin.id === targetId ? { ...bin, currentWetMassKg: null, currentDryMassKg: null } : bin));
}

function firstOutputBinId(lists: BinList[]): string | null {
  for (const bins of lists) {
    const bin = bins?.find((candidate) => candidate.binType !== "feedstock_bin");
    if (bin) return bin.id;
  }
  return null;
}

export function applyBatchScenario(data: CreditBatchChainData | undefined, scenario: Scenario): CreditBatchChainData | undefined {
  if (scenario === "many") return data ? manyBatch(data) : undefined;
  if (!data || scenario === "real") return data;
  if (scenario === "nobins") {
    return {
      ...data,
      lineages: data.lineages.map((lineage) => ({ ...lineage, chain: mapBins(lineage.chain, () => []) })),
      rollForwards: data.rollForwards.map((rollForward) => mapBins(rollForward, () => [])),
    };
  }
  const target = firstOutputBinId([...data.lineages.map((lineage) => lineage.chain.bins), ...data.rollForwards.map((r) => r.bins)]);
  return {
    ...data,
    lineages: data.lineages.map((lineage) => ({ ...lineage, chain: mapBins(lineage.chain, (bins) => unreadableStock(bins, target)) })),
    rollForwards: data.rollForwards.map((rollForward) => mapBins(rollForward, (bins) => unreadableStock(bins, target))),
  };
}

export function applyChainScenario(
  data: ChainOfCustodyData | undefined,
  scenario: Scenario,
  applicationId: string | null,
  batch: CreditBatchChainData | undefined,
): ChainOfCustodyData | undefined {
  if (scenario === "many") return batch?.lineages.find((lineage) => lineage.applicationId === applicationId)?.chain;
  if (!data || scenario === "real") return data;
  if (scenario === "nobins") return mapBins(data, () => []);
  return mapBins(data, (bins) => unreadableStock(bins, firstOutputBinId([bins])));
}

/** Strips every bin: the record chain as it was before bins (variant C at rest). */
export function withoutBins<T extends { bins?: ChainStorageBinLineage[] }>(items: readonly T[] | undefined): T[] | undefined {
  return items?.map((item) => mapBins(item, () => []));
}

// ---------------------------------------------------------------------------
// `many`: three feedstock bins (one shared by two runs), a biochar bin shared by
// two runs plus an Uncarbonized one, three product bins, 17 intakes (a group).

const FACILITY_HREF = (path: string) => path;

function bin(
  id: string, code: string, name: string, binType: ChainStorageBinLineage["binType"],
  extra: Partial<ChainStorageBinLineage> = {},
): ChainStorageBinLineage {
  return {
    id, code, name, binType, uncarbonized: false, stockMode: "mix",
    feedstockTypeName: null, formulationName: null, holds: "Biochar", archived: false,
    currentWetMassKg: 1_840, currentDryMassKg: binType === "feedstock_bin" ? null : 1_520,
    href: `/storage-bins?bin=${id}`, ...extra,
  };
}

const BINS = {
  cob: bin("proto-fb-a", "FB-A", "Cob pile", "feedstock_bin", { feedstockTypeName: "Maize cobs", holds: "Maize cobs", currentWetMassKg: 6_300 }),
  husk: bin("proto-fb-b", "FB-B", "Husk heap", "feedstock_bin", { stockMode: "split", feedstockTypeName: "Rice husks", holds: "Rice husks", currentWetMassKg: 2_150 }),
  shell: bin("proto-fb-c", "FB-C", "Shell bay", "feedstock_bin", { feedstockTypeName: "Coconut shells", holds: "Coconut shells", currentWetMassKg: 900 }),
  curing: bin("proto-bb-1", "BB-1", "Curing pad", "biochar_bin", { currentWetMassKg: 3_120, currentDryMassKg: 2_610 }),
  reject: bin("proto-bb-u", "BB-U", "Reject bay", "biochar_bin", { uncarbonized: true, stockMode: "split", holds: "Uncarbonized material", currentWetMassKg: 300, currentDryMassKg: null }),
  bags: bin("proto-pb-1", "PB-1", "Bag store", "product_bin", { holds: "Pure biochar", currentWetMassKg: 400, currentDryMassKg: 350 }),
  blend: bin("proto-pb-2", "PB-2", "Blend shed", "product_bin", { formulationName: "Compost blend", holds: "Compost blend", currentWetMassKg: 200, currentDryMassKg: 80 }),
  yard: bin("proto-pb-3", "PB-3", "Yard stack", "product_bin", { holds: "Pure biochar", currentWetMassKg: 200, currentDryMassKg: 170 }),
};

const pad = (value: number) => String(value).padStart(3, "0");

function intake(n: number, holder: ChainStorageBinLineage): ChainFeedstockLineage {
  return {
    ownsTransport: true, id: `proto-fs-${n}`, code: `FS-26-${pad(n)}`, status: "complete",
    deliveryDate: new Date(Date.UTC(2026, 3, n)), massDryKg: 1_150, wetMassUsedKg: 1_500,
    supplierName: "Kilombero growers", feedstockTypeName: holder.feedstockTypeName,
    storageBinId: holder.id, href: FACILITY_HREF("/feedstock-intake"),
  };
}

const INTAKES = {
  run11: [1, 2, 3, 4].map((n) => intake(n, BINS.cob)).concat([9, 10, 11, 12].map((n) => intake(n, BINS.husk))),
  run12: [5, 6, 7, 8].map((n) => intake(n, BINS.cob)).concat([13, 14, 15, 16].map((n) => intake(n, BINS.shell))),
  run13: [intake(17, BINS.shell)],
};

function draws(feedstocks: ChainFeedstockLineage[]) {
  const byBin = new Map<string, number>();
  for (const feedstock of feedstocks) byBin.set(feedstock.storageBinId!, (byBin.get(feedstock.storageBinId!) ?? 0) + (feedstock.wetMassUsedKg ?? 0));
  return [...byBin].map(([binId, wetMassKg]) => ({ binId, wetMassKg }));
}

const RUNS = {
  run11: { id: "proto-run-11", code: "PR-26-011", output: { wet: 2_600, dry: 2_200 }, bin: BINS.curing, status: "complete", date: "2026-04-14" },
  run12: { id: "proto-run-12", code: "PR-26-012", output: { wet: 2_400, dry: 2_000 }, bin: BINS.curing, status: "complete", date: "2026-04-18" },
  run13: { id: "proto-run-13", code: "PR-26-013", output: { wet: 300, dry: null }, bin: BINS.reject, status: "failed", date: "2026-04-20" },
} as const;

type RunKey = keyof typeof RUNS;

function source(key: RunKey, allocated: { wet: number; dry: number } | null): ChainSourceLineage {
  const run = RUNS[key];
  const feedstocks = INTAKES[key];
  return {
    productionRun: {
      id: run.id, code: run.code, status: run.status, date: run.date,
      biocharOutputKg: run.output.wet, biocharDryMassKg: run.output.dry, feedstockMassDryKg: feedstocks.length * 1_150,
      biocharStorageBinId: run.bin.id, href: FACILITY_HREF("/production-runs"),
    },
    reactor: null,
    feedstocks,
    feedstockDraws: draws(feedstocks),
    allocatedWetMassKg: allocated?.wet ?? null,
    allocatedDryMassKg: allocated?.dry ?? null,
    sourceBinId: allocated ? run.bin.id : null,
  };
}

const PRODUCTS = {
  p1: { id: "proto-product-1", code: "BP-26-001", run: "run11" as RunKey, bin: BINS.bags, formulation: null, wet: 800, dry: 700 },
  p2: { id: "proto-product-2", code: "BP-26-002", run: "run12" as RunKey, bin: BINS.blend, formulation: "Compost blend", wet: 1_200, dry: 500 },
  p3: { id: "proto-product-3", code: "BP-26-003", run: "run12" as RunKey, bin: BINS.yard, formulation: null, wet: 700, dry: 600 },
};
type ProductKey = keyof typeof PRODUCTS;

function product(key: ProductKey) {
  const entry = PRODUCTS[key];
  return {
    id: entry.id, code: entry.code, status: "ready", productionDate: "2026-04-22", massKg: entry.wet,
    moistureContentPercent: 12, formulationName: entry.formulation, linkedProductionRunId: RUNS[entry.run].id,
    storageBinId: entry.bin.id, placedWetMassKg: entry.wet, placedDryBiocharKg: entry.dry, href: FACILITY_HREF("/biochar-products"),
  };
}

const DELIVERIES = {
  d1: { id: "proto-delivery-1", code: "DL-26-001", product: "p1" as ProductKey, wet: 400, dry: 350 },
  d2: { id: "proto-delivery-2", code: "DL-26-002", product: "p2" as ProductKey, wet: 1_000, dry: 420 },
  d3: { id: "proto-delivery-3", code: "DL-26-003", product: "p3" as ProductKey, wet: 500, dry: 430 },
};
type DeliveryKey = keyof typeof DELIVERIES;

function delivery(key: DeliveryKey) {
  const entry = DELIVERIES[key];
  return {
    id: entry.id, code: entry.code, status: "delivered", deliveryDate: new Date(Date.UTC(2026, 3, 25)),
    deliveredWetMassKg: entry.wet, massDryKg: entry.dry, sourceBinId: PRODUCTS[entry.product].bin.id,
    href: FACILITY_HREF("/deliveries"),
  };
}

const APPLICATIONS = [
  { id: "proto-application-1", code: "AP-26-001", field: "Field 7", delivery: "d1" as DeliveryKey, wet: 300, dry: 260 },
  { id: "proto-application-2", code: "AP-26-002", field: "Field 8", delivery: "d1" as DeliveryKey, wet: 100, dry: 90 },
  { id: "proto-application-3", code: "AP-26-003", field: "Field 12", delivery: "d2" as DeliveryKey, wet: 1_000, dry: 420 },
  { id: "proto-application-4", code: "AP-26-004", field: "Field 15", delivery: "d3" as DeliveryKey, wet: 500, dry: 430 },
];

function binsOf(ids: Array<string | null | undefined>): ChainStorageBinLineage[] {
  const wanted = new Set(ids.filter(Boolean));
  return Object.values(BINS).filter((candidate) => wanted.has(candidate.id));
}

function manyLineage(app: (typeof APPLICATIONS)[number], facility: CreditBatchChainData["facility"]): ChainOfCustodyData {
  const shipped = DELIVERIES[app.delivery];
  const made = PRODUCTS[shipped.product];
  const runSource = source(made.run, { wet: app.wet, dry: app.dry });
  return {
    facility,
    application: {
      id: app.id, code: app.code, status: "applied", applicationDate: new Date(Date.UTC(2026, 3, 28)),
      fieldIdentifier: app.field, evidenceMethod: "visual", gisBoundary: null, soilTemperatureC: null,
      biocharAppliedTons: kgToTonnes(app.wet), biocharAppliedDryTons: kgToTonnes(app.dry), href: FACILITY_HREF("/applications"),
    },
    delivery: { ...delivery(app.delivery), proofOfDeliveryCount: 1 },
    order: null,
    biocharProduct: product(shipped.product),
    productionRun: runSource.productionRun,
    reactor: null,
    feedstocks: runSource.feedstocks,
    sources: [runSource],
    bins: binsOf([
      ...runSource.feedstocks.map((feedstock) => feedstock.storageBinId),
      runSource.productionRun.biocharStorageBinId, made.bin.id,
    ]),
    warnings: [],
  };
}

function manyRollForward(key: RunKey): ChainRunRollForward {
  const runSource = source(key, null);
  const products = (Object.keys(PRODUCTS) as ProductKey[]).filter((productKey) => PRODUCTS[productKey].run === key);
  return {
    source: runSource,
    products: products.map((productKey) => ({
      product: product(productKey),
      drawnWetMassKg: PRODUCTS[productKey].wet === 1_200 ? 600 : PRODUCTS[productKey].wet,
      drawnDryMassKg: PRODUCTS[productKey].dry,
      sourceBinId: RUNS[key].bin.id,
      deliveries: (Object.keys(DELIVERIES) as DeliveryKey[])
        .filter((deliveryKey) => DELIVERIES[deliveryKey].product === productKey)
        .map((deliveryKey) => ({ delivery: delivery(deliveryKey), wetMassKg: DELIVERIES[deliveryKey].wet, dryMassKg: DELIVERIES[deliveryKey].dry })),
    })),
    bins: binsOf([
      ...runSource.feedstocks.map((feedstock) => feedstock.storageBinId),
      RUNS[key].bin.id, ...products.map((productKey) => PRODUCTS[productKey].bin.id),
    ]),
  };
}

function manyBatch(real: CreditBatchChainData): CreditBatchChainData {
  const lineages = APPLICATIONS.map((app) => ({ applicationId: app.id, chain: manyLineage(app, real.facility) }));
  return {
    batch: real.batch,
    facility: real.facility,
    lineages,
    rollForwards: (Object.keys(RUNS) as RunKey[]).map(manyRollForward),
    sankey: buildBatchSankey(lineages.map((lineage) => lineage.chain)),
    warnings: [],
  };
}
