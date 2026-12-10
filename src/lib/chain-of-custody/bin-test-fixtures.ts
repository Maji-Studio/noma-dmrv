/**
 * Two applications from two runs that share one feedstock bin, one biochar
 * bin and one product bin: the shape where a walk through a shared bin must
 * not join the two lineages. Shared by the bin totals and the Flow graph
 * suites.
 */
import type {
  ChainOfCustodyData,
  ChainDeliveryLine,
  ChainSourceLineage,
  ChainStorageBinLineage,
} from "@/data-access/chain-of-custody";
import type { ChainRunRollForward } from "@/data-access/chain-of-custody-roll-forward";
import { kgToTonnes } from "@/lib/calculations/unit-conversions";

export const FEEDSTOCK_BIN = "fb-1";
export const BIOCHAR_BIN = "bb-1";
export const PRODUCT_BIN = "pb-1";

export const BIN_NODE = {
  feedstock: `storage-bin:${FEEDSTOCK_BIN}`,
  biochar: `storage-bin:${BIOCHAR_BIN}`,
  product: `storage-bin:${PRODUCT_BIN}`,
} as const;

export const RUN_OUTPUT = {
  "run-1": { wet: 1_000, dry: 900 },
  "run-2": { wet: 800, dry: 700 },
} as const;
export const DRAW_WET = { "run-1": 3_000, "run-2": 2_000 } as const;
export const PLACED = { wet: 500, dry: 450 } as const;
/** What product 1 recorded drawing from run 1, and run 1's share of delivery 1: the roll-forward's figures. */
export const RECORDED = { draw: { wetKg: 300, dryKg: 270 }, shipment: { wetKg: 200, dryKg: 180 } } as const;

function bin(id: string, binType: ChainStorageBinLineage["binType"], name: string): ChainStorageBinLineage {
  return {
    id, code: id.toUpperCase(), name, binType, uncarbonized: false, stockMode: "mix",
    feedstockTypeName: binType === "feedstock_bin" ? "Maize cobs" : null, formulationName: null,
    holds: binType === "feedstock_bin" ? "Maize cobs" : binType === "biochar_bin" ? "Biochar" : "Pure biochar",
    archived: false, currentWetMassKg: 1_234, currentDryMassKg: binType === "feedstock_bin" ? null : 1_000,
    href: `/storage-bins?bin=${id}`,
  };
}

export const BINS: ChainStorageBinLineage[] = [
  bin(FEEDSTOCK_BIN, "feedstock_bin", "Cob pile"),
  bin(BIOCHAR_BIN, "biochar_bin", "Curing pad"),
  bin(PRODUCT_BIN, "product_bin", "Bag store"),
];

export function binSource(runId: "run-1" | "run-2", allocated: { wet: number; dry: number } | null): ChainSourceLineage {
  const n = runId.slice(-1);
  return {
    productionRun: {
      id: runId, code: `PR-${n}`, status: "complete", date: "2026-05-17",
      biocharOutputKg: RUN_OUTPUT[runId].wet, biocharDryMassKg: RUN_OUTPUT[runId].dry, feedstockMassDryKg: 2_000,
      biocharStorageBinId: BIOCHAR_BIN, href: "/production-runs",
    },
    reactor: null,
    feedstocks: [{
      ownsTransport: true, id: `feedstock-${n}`, code: `FS-${n}`, status: "complete", deliveryDate: null,
      massDryKg: 2_000, wetMassUsedKg: DRAW_WET[runId], supplierName: null, feedstockTypeName: "Maize cobs",
      storageBinId: FEEDSTOCK_BIN, href: "/feedstock-intake",
    }],
    feedstockDraws: [{ binId: FEEDSTOCK_BIN, wetMassKg: DRAW_WET[runId] }],
    allocatedWetMassKg: allocated?.wet ?? null,
    allocatedDryMassKg: allocated?.dry ?? null,
    sourceBinId: allocated ? BIOCHAR_BIN : null,
  };
}

export function binDeliveryLine(n: number) {
  return { id: `line-${n}`, binId: PRODUCT_BIN, wetKg: 400, dryKg: 380,
    order: { id: `order-${n}`, code: `OR-${n}`, orderDate: new Date("2026-05-18"), quantityKg: 400, href: "/orders" } };
}

/** Application n drew `applied` from product n, made from run n, shipped on delivery n. */
export function binLineage(
  n: 1 | 2,
  applied: { wet: number; dry: number } = { wet: 120, dry: 90 },
  options: { applicationId?: string; bins?: ChainStorageBinLineage[]; recorded?: boolean; additionalLines?: ChainDeliveryLine[] } = {},
): ChainOfCustodyData {
  const lines = [binDeliveryLine(n), ...(options.additionalLines ?? [])];
  const runId = n === 1 ? "run-1" : "run-2";
  // `recorded`: the product's recorded draw and the run's shipped share, as the
  // application loader stamps them (the same figures run 1's roll-forward carries).
  const source = options.recorded
    ? { ...binSource(runId, applied), recordedDraw: { ...RECORDED.draw }, recordedShipment: { ...RECORDED.shipment } }
    : binSource(runId, applied);
  return {
    facility: { id: "facility-1", code: "FAC-1", name: "Fixture facility" },
    application: {
      id: options.applicationId ?? `application-${n}`, code: `AP-${n}`, status: "applied",
      applicationDate: new Date("2026-05-20T00:00:00Z"), fieldIdentifier: `Field ${n}`,
      evidenceMethod: "visual", gisBoundary: null, soilTemperatureC: null,
      biocharAppliedTons: kgToTonnes(applied.wet), biocharAppliedDryTons: kgToTonnes(applied.dry),
      href: "/applications",
    },
    delivery: {
      id: `delivery-${n}`, code: `DL-${n}`, status: "delivered", proofOfDeliveryCount: 0,
      deliveryDate: new Date("2026-05-19T00:00:00Z"), deliveredWetMassKg: lines.reduce((total, line) => total + line.wetKg, 0),
      massDryKg: lines.every(line => line.dryKg !== null) ? lines.reduce((total, line) => total + (line.dryKg ?? 0), 0) : null,
      lines, sourceBinId: PRODUCT_BIN, href: "/deliveries",
    },
    order: binDeliveryLine(n).order,
    biocharProduct: {
      id: `product-${n}`, code: `BP-${n}`, status: "ready", productionDate: "2026-05-18",
      massKg: PLACED.wet, moistureContentPercent: 10, formulationName: null, linkedProductionRunId: runId,
      storageBinId: PRODUCT_BIN, placedWetMassKg: PLACED.wet, placedDryBiocharKg: PLACED.dry,
      href: "/biochar-products",
    },
    productionRun: source.productionRun,
    reactor: null,
    feedstocks: source.feedstocks,
    sources: [source],
    bins: options.bins ?? BINS,
    warnings: [],
  };
}

/** Run 1 rolled forward: product 1 (also applied) and product 3, still in the product bin. */
export function binRollForward(): ChainRunRollForward {
  const product = (n: 1 | 3) => ({
    id: `product-${n}`, code: `BP-${n}`, status: "ready", productionDate: "2026-05-18", massKg: PLACED.wet,
    moistureContentPercent: 10, formulationName: null, linkedProductionRunId: "run-1",
    storageBinId: PRODUCT_BIN, placedWetMassKg: PLACED.wet, placedDryBiocharKg: PLACED.dry, href: "/biochar-products",
  });
  return {
    source: binSource("run-1", null),
    products: [
      { product: product(1), drawnWetMassKg: 300, drawnDryMassKg: 270, sourceBinId: BIOCHAR_BIN, deliveries: [{
        delivery: { id: "delivery-1", code: "DL-1", status: "delivered", deliveryDate: new Date("2026-05-19T00:00:00Z"),
          deliveredWetMassKg: 400, massDryKg: 380, lines: [binDeliveryLine(1)], sourceBinId: PRODUCT_BIN, href: "/deliveries" },
        wetMassKg: 200, dryMassKg: 180,
      }] },
      { product: product(3), drawnWetMassKg: 100, drawnDryMassKg: 90, sourceBinId: BIOCHAR_BIN, deliveries: [] },
    ],
    bins: BINS,
  };
}
