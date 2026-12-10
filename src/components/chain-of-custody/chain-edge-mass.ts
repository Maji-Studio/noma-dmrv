import type { Edge } from "@xyflow/react";
import { formatVisibleMassKg } from "@/lib/format-utils";
import { isRecordedMass } from "@/lib/mass-moisture";
import { MISSING_VALUE } from "@/lib/copy-utils";

/** Below this share, round-to-percent would read as a misleading "0%". */
const SUB_ONE_PERCENT = 0.01;
const NEAR_FULL_PERCENT = 0.995;

/** A unit must never be mixed within one fan when normalizing to a share. */
export type EdgeMassUnit = "kg" | "tDry";

export interface EdgeMass {
  value: number | null;
  unit: EdgeMassUnit;
}

export type EdgeMassBasis = "applied" | "recorded";

/**
 * Which figure `mass` holds. Allocation edges carry dry kg and fall back to
 * wet kg when dry is unknown (lineage-mass-totals.ts `finishEdges`), so two
 * edges in the same unit can still measure different things.
 */
export type EdgeMassFooting = "dry" | "wet";

/**
 * Data carried on every flow edge. `mass`/`unit` feed the branch-share %;
 * `kgLabel`/`pctLabel` are the pre-formatted strings the toggle swaps between;
 * `variant` distinguishes mass flow from the reactor's mass-less equipment
 * link; `inferred` marks a link worked out rather than recorded (a feedstock
 * bin's draw order decides which intakes a run drew).
 */
export interface ChainEdgeBuildData {
  orderCode?: string;
  variant: "flow" | "equipment";
  inferred: boolean;
  mass: number | null;
  unit: EdgeMassUnit | null;
  massFooting: EdgeMassFooting | null;
  /**
   * A merged edge whose members' masses could not be summed (mixed unit,
   * basis or footing). It has no mass, and any fan it belongs to shows no %,
   * since the shares of the rest would not add up to the whole.
   */
  mixedMass?: boolean;
  wetKg: number | null;
  dryKg: number | null;
  kgLabel: string | null;
  pctLabel: string | null;
  /**
   * What the mass measures: `applied` (rollback allocations) or `recorded`
   * (roll-forward draws and shipments). Branch shares never mix the two.
   */
  massBasis: EdgeMassBasis;
  /** Feedstock lane: wet kg only, dry is never recorded there (bin-routes.ts). */
  wetOnly?: boolean;
  /** Dry biochar only: an applied share out of a biochar bin (bin-routes.ts). */
  dryOnly?: boolean;
  /**
   * An applied bin edge that also carries recorded draws or shipments (a
   * product applied in part): the recorded figures, shown in the record sheet
   * beside the applied share and never summed with it.
   */
  recordedWetKg?: number | null;
  recordedDryKg?: number | null;
  [key: string]: unknown;
}

/**
 * Every mass Traceability shows for a movement (a record's own mass, an
 * applied share, a recorded draw or shipment) goes through these: the first
 * precision that keeps a positive movement visible (`formatVisibleMassKg`),
 * never "0 kg". Stock balances and the Sankey keep their own precision.
 */
export function formatKg(value: number | null | undefined): string | null {
  return value == null ? null : formatVisibleMassKg(value);
}

/** One side of a moved wet and dry pair: visible, or "Not recorded" when unknown. */
function movedSide(kg: number | null | undefined): string {
  return isRecordedMass(kg) ? formatVisibleMassKg(kg) : MISSING_VALUE.notRecorded;
}

/** "Wet: 0.04 kg · Dry: 0.03 kg": `formatWetDryMass`'s pair, each side kept visible. */
export function formatMovedMass(mass: { wetKg: number | null | undefined; dryKg: number | null | undefined }): string {
  const sides = movedSides(mass);
  return `Wet: ${sides.wet} · Dry: ${sides.dry}`;
}

/** The two sides of a moved pair, each as `formatMovedMass` shows it. */
export function movedSides({ wetKg, dryKg }: { wetKg: number | null | undefined; dryKg: number | null | undefined }): { wet: string; dry: string } {
  return { wet: movedSide(wetKg), dry: movedSide(dryKg) };
}

/** "Dry: 90 kg": a dry-only figure names its basis, as the wet and dry pair does. */
export function dryLabel(dryKg: number | null): string | null {
  return dryKg == null ? null : `Dry: ${formatVisibleMassKg(dryKg)}`;
}

/** "Wet: 300 kg": a wet-only figure that sits beside wet and dry pairs names its basis. */
export function wetLabel(wetKg: number | null): string | null {
  return wetKg == null ? null : `Wet: ${formatVisibleMassKg(wetKg)}`;
}

/** A bin lane's wet kg (the feedstock lane): its own unit, never shown as zero when it moved. */
export function laneKg(wetKg: number | null): string | null {
  return wetKg == null ? null : formatVisibleMassKg(wetKg);
}

/**
 * The chip text for an edge's wet and dry kg. A wet-only edge (the feedstock
 * lane) reads its wet kg alone and a dry-only one its dry kg alone, so neither
 * claims a missing figure the lane never records.
 */
export function wetDryKgLabel(
  wetKg: number | null,
  dryKg: number | null,
  lane: { wetOnly?: boolean; dryOnly?: boolean } = {},
): string | null {
  if (lane.wetOnly) return laneKg(wetKg);
  if (lane.dryOnly) return dryLabel(dryKg);
  return wetKg != null || dryKg != null ? formatMovedMass({ wetKg, dryKg }) : null;
}

/** Hundredths of a tonne: the precision a dry-tonne chip reads at. */
const DRY_TONNE_DECIMALS = 2;
const SMALLEST_DRY_TONNES = 10 ** -DRY_TONNE_DECIMALS;

function formatDryTons(value: number | null | undefined): string | null {
  if (value == null) return null;
  // A positive movement below the chip's precision never reads "0.00 t dry".
  if (value > 0 && value < SMALLEST_DRY_TONNES / 2) return `<${SMALLEST_DRY_TONNES} t dry`;
  return `${value.toFixed(DRY_TONNE_DECIMALS)} t dry`;
}

export function massLabel(mass: EdgeMass | null): string | null {
  if (!mass || mass.value == null) return null;
  return mass.unit === "kg" ? formatKg(mass.value) : formatDryTons(mass.value);
}

/** A share is derived, so one that cannot be worked out is left off the edge. */
function formatShare(fraction: number): string | null {
  if (!Number.isFinite(fraction) || fraction <= 0) return null;
  if (fraction < SUB_ONE_PERCENT) return "<1%";
  if (fraction >= NEAR_FULL_PERCENT) return "100%";
  return `${Math.round(fraction * 100)}%`;
}

/**
 * Branch-share % per edge (plan decision): an edge in a fan reads as its
 * share of that fan. A split (one source → many targets) normalizes against
 * the source's total outflow; a merge (many sources → one target) against the
 * target's total inflow; a straight 1:1 hand-off reads 100%. Sums stay within
 * one unit, since a fan never mixes kg and dry-tons. A fan that mixes applied
 * and recorded mass (rollback next to roll-forward), or dry kg with the wet
 * fallback (`EdgeMassFooting`), gets no share at all: summing the two
 * describes neither split.
 *
 * Mutates `edge.data.pctLabel`; callers pass edges they own.
 */
export function computeEdgeShareLabels(edges: Edge[]): void {
  const outSum = new Map<string, number>();
  const outCount = new Map<string, number>();
  const inSum = new Map<string, number>();
  const inCount = new Map<string, number>();
  // What each fan's masses measure: basis and footing must agree to share.
  const outBases = new Map<string, Set<string>>();
  const inBases = new Map<string, Set<string>>();
  // Fans holding a merged edge whose mass could not be summed: no % at all.
  const mixedOut = new Map<string, number>();
  const mixedIn = new Map<string, number>();
  const bump = (counts: Map<string, number>, key: string) => counts.set(key, (counts.get(key) ?? 0) + 1);
  const addBasis = (bases: Map<string, Set<string>>, key: string, data: ChainEdgeBuildData) =>
    bases.set(key, (bases.get(key) ?? new Set()).add(`${data.massBasis}|${data.massFooting ?? "unknown"}`));
  for (const edge of edges) {
    const data = edge.data as ChainEdgeBuildData | undefined;
    if (data?.mixedMass) {
      bump(mixedOut, edge.source);
      bump(mixedIn, edge.target);
      continue;
    }
    if (!data || data.mass == null || data.unit == null) continue;
    const outKey = `${edge.source}|${data.unit}`;
    const inKey = `${edge.target}|${data.unit}`;
    outSum.set(outKey, (outSum.get(outKey) ?? 0) + data.mass);
    bump(outCount, outKey);
    inSum.set(inKey, (inSum.get(inKey) ?? 0) + data.mass);
    bump(inCount, inKey);
    addBasis(outBases, outKey, data);
    addBasis(inBases, inKey, data);
  }
  for (const edge of edges) {
    const data = edge.data as ChainEdgeBuildData | undefined;
    if (!data) continue;
    if (data.mixedMass) {
      data.pctLabel = null;
      continue;
    }
    if (data.mass == null || data.unit == null) continue;
    const outKey = `${edge.source}|${data.unit}`;
    const inKey = `${edge.target}|${data.unit}`;
    const mixedSplit = mixedOut.get(edge.source) ?? 0;
    const mixedMerge = mixedIn.get(edge.target) ?? 0;
    let fraction: number;
    if ((outCount.get(outKey) ?? 0) + mixedSplit > 1) {
      if (mixedSplit > 0 || (outBases.get(outKey)?.size ?? 0) > 1) {
        data.pctLabel = null;
        continue;
      }
      fraction = data.mass / (outSum.get(outKey) || 1);
    } else if ((inCount.get(inKey) ?? 0) + mixedMerge > 1) {
      if (mixedMerge > 0 || (inBases.get(inKey)?.size ?? 0) > 1) {
        data.pctLabel = null;
        continue;
      }
      fraction = data.mass / (inSum.get(inKey) || 1);
    } else {
      fraction = 1;
    }
    data.pctLabel = formatShare(fraction);
  }
}

function sumOrNull(values: Array<number | null>): number | null {
  if (values.some((value) => value == null)) return null;
  return (values as number[]).reduce((total, value) => total + value, 0);
}

/**
 * One edge standing for several parallel edges (a collapsed group's links to
 * the same record). Wet and dry kg sum independently, each only when every
 * member has that figure and all share one basis (applied or recorded); a
 * mixed-basis merge has no figures and so no chip. The share mass sums only when every member has one
 * in the same unit, basis and footing; otherwise the merged edge is marked
 * `mixedMass` so no fan it joins shows a %.
 */
export function mergeEdgeMass(members: ChainEdgeBuildData[]): ChainEdgeBuildData {
  const [first] = members;
  const summable = members.every(
    (member) =>
      member.mass != null &&
      member.unit === first.unit &&
      member.massBasis === first.massBasis &&
      member.massFooting === first.massFooting,
  );
  const anyMass = members.some((member) => member.mass != null);
  const mass = summable ? sumOrNull(members.map((member) => member.mass)) : null;
  // Applied allocations never sum with recorded draws or shipments.
  const sameBasis = members.every((member) => member.massBasis === first.massBasis);
  const wetKg = sameBasis ? sumOrNull(members.map((member) => member.wetKg)) : null;
  const dryKg = sameBasis ? sumOrNull(members.map((member) => member.dryKg)) : null;
  // A lane rule holds for the merge only when every member follows it.
  const wetOnly = members.every((member) => member.wetOnly === true);
  const dryOnly = members.every((member) => member.dryOnly === true);
  const kgLabel =
    wetDryKgLabel(wetKg, dryKg, { wetOnly, dryOnly }) ??
    (mass != null ? massLabel({ value: mass, unit: first.unit ?? "kg" }) : null);
  return {
    ...first,
    inferred: members.some((member) => member.inferred),
    mass,
    unit: mass == null ? null : first.unit,
    massFooting: mass == null ? null : first.massFooting,
    mixedMass: anyMass && !summable,
    wetKg,
    dryKg,
    kgLabel,
    pctLabel: null,
    wetOnly,
    dryOnly,
  };
}
