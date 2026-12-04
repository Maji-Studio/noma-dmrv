/**
 * View model for the Transport Emissions Evidence Ledger PDF.
 *
 * A pure, render-agnostic description of the per-leg `mass_distance` ledger that
 * backs a Removal's submitted transport scalars. Built by `build-model.ts` from
 * the removal's real transport legs; consumed by `pdf.tsx` (react-pdf). Keeping
 * the model free of any react-pdf type means the math is unit-testable without a
 * renderer, and "submitted scalar = claim" is decided here, not in the layout.
 */

export type LedgerCategoryKey = "feedstock" | "biochar" | "sample";

/**
 * `documents.metadata.kind` tag for an auto-generated transport evidence ledger.
 * Lets the submit pipeline locate (and supersede) a removal's prior ledgers
 * independent of which member credit batch they were attached to.
 */
export const TRANSPORT_EVIDENCE_LEDGER_KIND = "transport_evidence_ledger";

export interface TransportEvidenceLedgerDocMetadata {
  kind: typeof TRANSPORT_EVIDENCE_LEDGER_KIND;
  removalId: string;
  componentId: string;
  groupKey: string;
  /** Semantic fingerprint of the ledger (legs/totals, excluding render time). */
  contentHash: string;
}

// Provenance of a leg's distance, normalised for display from the leg's
// `distanceSource` + `isDerived`. Mirrors the mockup's "Map · derived" /
// "Map · manual" chips.
export type LedgerDistanceBasis =
  | "Map · derived"
  | "Map · manual"
  | "Map · estimate"
  | "Document";

export interface LedgerLeg {
  /** Display ref, e.g. "FL-01" / "BL-03" / "SL-02". */
  ref: string;
  originName: string | null;
  destinationName: string | null;
  /** "lat, lng" or null when GPS not recorded. */
  originGeo: string | null;
  destinationGeo: string | null;
  /** The one-way road distance the operator entered. */
  oneWayDistanceKm: number;
  /**
   * The distance carried into the t·km calc: the ROUND-TRIP distance
   * (2 × one way), because every leg counts its empty return (issue #852).
   * Shown in the ledger so `distance × mass ÷ 1000 = t·km` reconciles on the
   * row.
   */
  distanceKm: number;
  loadMassKg: number;
  /** Capitalised mode, e.g. "Road" / "Rail". */
  mode: string;
  vehicle: string | null;
  basis: LedgerDistanceBasis;
  /** distanceKm × loadMassKg ÷ 1000 — this leg's contribution to mass_distance. */
  tkm: number;
  /** Exact decimal t·km, set on component ledgers whose total is printed exactly. */
  tkmMagnitude?: string;
  /** True when load mass was missing (tkm computed as 0) — surfaced in the row. */
  massMissing: boolean;
}

export interface LedgerCategory {
  key: LedgerCategoryKey;
  /** "Feedstock collection" etc. */
  name: string;
  /** "supplier → facility" etc. */
  tag: string;
  legs: LedgerLeg[];
  /**
   * The trip subtotal in t·km, before any manual entries.
   */
  subtotalTkm: number;
  /** Sum of rendered 2dp leg values; present only when reconciliation is needed. */
  displayedRowSumTkm?: number;
  /** Exact decimal row sum on a component ledger. */
  displayedRowSumMagnitude?: string;
  /**
   * Adjustment added to the sum of 2dp display rows to reach the canonical
   * raw-sum subtotal. Present only when non-zero so the PDF can reconcile
   * visibly without changing the canonical scalar or overstating precision.
   */
  roundingAdjustmentTkm?: number;
  /** Exact decimal adjustment for a component ledger's two-decimal trip rows. */
  roundingAdjustmentMagnitude?: string;
}

export interface LedgerModel {
  /** Set on a component ledger; absent on the combined ledger. */
  component?: { id: string; name: string };
  organizationName: string;
  memberBatchCodes: string | null;
  facilityName: string | null;
  externalProjectId: string | null;
  /** ISO date string, injected by the caller (no clock reads in the builder). */
  generatedAtIso: string;
  /** Component ledgers contain only the category supplying their figure. */
  categories: LedgerCategory[];
  /** Exact decimal sent for the component input, in t·km. */
  submittedMagnitude?: string;
  /** Exact decimal trip sum on a component ledger, before manual entries. */
  tripsMagnitude?: string;
  manualEntries?: { count: number; magnitude: string };
  totalTkm: number;
  totalLegs: number;
}
