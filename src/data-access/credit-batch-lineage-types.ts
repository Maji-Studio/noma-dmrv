import type { GisBoundary } from "@/lib/geojson/types";
import type { ProductSourceAllocationFact } from "./biochar-product-application-allocation";
import type { LineageBinFacts } from "./chain-of-custody-bins";

export interface BatchLineageFeedstockFact {
  ownsTransport: boolean;
  id: string;
  code: string;
  status: string | null;
  deliveryDate: Date | null;
  massDryKg: number | null;
  wetMassUsedKg: number | null;
  supplierId?: string | null;
  supplierName: string | null;
  feedstockTypeName: string | null;
}

export interface BatchLineageRunFact {
  id: string;
  code: string;
  status: string | null;
  date: Date | string;
  biocharStorageName?: string | null;
  biocharOutputKg?: number | null;
  biocharDryMassKg: number | null;
  feedstockMassDryKg: number | null;
  reactor: {
    id: string;
    code: string;
    identifier: string;
    reactorType: string | null;
  } | null;
  feedstocks: BatchLineageFeedstockFact[];
}

export interface BatchLineageApplicationFact {
  removalId?: string | null;
  id: string;
  code: string;
  status: string | null;
  applicationDate: Date;
  fieldIdentifier: string | null;
  evidenceMethod: "location" | "boundary" | "visual";
  gpsLatitude?: number | null;
  gpsLongitude?: number | null;
  gisBoundary: GisBoundary | null;
  biocharAppliedTons: number;
  biocharAppliedDryTons: number | null;
  sourceAllocation: ProductSourceAllocationFact | null;
  soilTemperatureC: number | null;
  facility: { id: string; code: string; name: string };
  delivery: {
    id: string;
    code: string;
    status: string | null;
    deliveryDate: Date;
    deliveredWetMassKg?: number | null;
    distanceKmOverride?: number | null;
    recordedDistanceKm?: number | null;
    /** Resolved from the delivery's order, not a delivery-owned field. */
    customerLocationId?: string | null;
    proofOfDeliveryCount: number;
    massDryKg: number | null;
  };
  order: {
    id: string;
    code: string;
    orderDate: Date;
    quantityKg: number | null;
  } | null;
  biocharProduct: {
    id: string;
    code: string;
    status: string | null;
    productionDate: string;
    massKg: number | null;
    moistureContentPercent: number | null;
    composition?: unknown;
    formulationName: string | null;
    linkedProductionRunId: string;
  };
}

/** A delivery's share of one run's biochar, shipped inside one product layer. */
export interface BatchRunForwardDeliveryFact {
  id: string;
  code: string;
  status: string | null;
  deliveryDate: Date;
  deliveredWetMassKg: number | null;
  massDryKg: number | null;
  /** This run's share of the shipped product layer (reversals netted). */
  wetMassKg: number | null;
  dryMassKg: number;
}

/** A product layer drawn from one run, and where that run's share shipped. */
export interface BatchRunForwardProductFact {
  id: string;
  code: string;
  status: string | null;
  productionDate: string;
  massKg: number;
  moistureContentPercent: number;
  composition?: unknown;
  formulationName: string | null;
  drawnWetMassKg: number;
  drawnDryMassKg: number;
  deliveries: BatchRunForwardDeliveryFact[];
}

export interface CreditBatchLineageFacts {
  batchId: string;
  productionRunIds: string[];
  runs: BatchLineageRunFact[];
  applications: BatchLineageApplicationFact[];
  applicationIds: string[];
  appliedWeightTons: number;
  /**
   * Per member run id: product layers drawn from it and their shipments.
   * Loaded only with `includeRunForwards` (traceability roll-forwards).
   */
  runForwards?: Record<string, BatchRunForwardProductFact[]>;
  /**
   * The storage bins the lineage passed through and the links to them.
   * Loaded only with `includeStorageBins` (traceability).
   */
  binFacts?: LineageBinFacts;
}
