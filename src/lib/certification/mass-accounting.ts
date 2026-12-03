/** Held application slices supply exact dry mass for safety margin and mass-based delivery.
 * Stored carbon uses each run’s clamped applied share. Production inputs count in full
 * on the claiming Removal and distance-based delivery uses the whole wet load.
 */

import { sumFigures } from "./emission-lines";
import { tonnesToKg } from "@/lib/calculations/unit-conversions";

export interface RemovalRunSummary {
  /** Distinct production runs feeding this removal. */
  runCount: number;
  /** Σ run.biocharDryMassKg across every production-contributing member run. */
  totalBiocharOutputKg: number;
  /**
   * Σ applied biochar dry mass reaching this removal's applications (the
   * numerator), totalled across runs.
   */
  appliedDryKg: number;
}

export interface RemovalMassAccounting {
  /**
   * Per-run applied-biochar fraction: applied dry kg reaching this removal's
   * applications ÷ the run's total biochar output (linear mass allocation). A
   * null/zero output can't yield a fraction — falls back to full attribution
   * (1); `aggregateProductionRuns` clamps each fraction into [0, 1] and warns
   * separately on null mass.
   */
  attributionByRunId: Map<string, number>;
  /** The Review-flow aggregate (see `RemovalRunSummary`). */
  runSummary: RemovalRunSummary;
}

export const EMPTY_RUN_SUMMARY: RemovalRunSummary = {
  runCount: 0,
  totalBiocharOutputKg: 0,
  appliedDryKg: 0,
};

// Only the fields the accounting reads — structurally satisfied by
// `ChainOfCustodyData` / `ProductionRunForCertification` at the call site.
interface AppliedLineage {
  productionRun: { id: string } | null;
  application: { biocharAppliedDryTons: number | null; allocatedDryMassKg?: number | null };
}

interface RunOutput {
  id: string;
  biocharDryMassKg: number | null;
}

/**
 * Walks the lineages once to accumulate applied dry kg per run (and its total),
 * then walks the runs once to sum output and derive each run's attribution
 * fraction. Lineages that never resolve to a production run contribute nothing.
 */
export function buildMassAccounting(
  lineages: readonly AppliedLineage[],
  runs: readonly RunOutput[],
): RemovalMassAccounting {
  // Applied dry kg reaching this removal's applications, accumulated per run
  // and totalled. Lineages with no resolved run carry no run mass.
  const appliedKgByRun = new Map<string, number>();
  const appliedMasses = [];
  for (const lineage of lineages) {
    const runId = lineage.productionRun?.id;
    if (!runId) continue;
    const appliedKg = lineage.application.allocatedDryMassKg ?? tonnesToKg(lineage.application.biocharAppliedDryTons ?? 0);
    appliedKgByRun.set(runId, (appliedKgByRun.get(runId) ?? 0) + appliedKg);
    appliedMasses.push({ magnitude: String(appliedKg), unit: "kg" });
  }

  let totalBiocharOutputKg = 0;
  const attributionByRunId = new Map<string, number>();
  for (const run of runs) {
    const output = run.biocharDryMassKg;
    totalBiocharOutputKg += output ?? 0;
    const appliedKg = appliedKgByRun.get(run.id) ?? 0;
    attributionByRunId.set(run.id, output && output > 0 ? appliedKg / output : 1);
  }

  return {
    attributionByRunId,
    runSummary: {
      runCount: runs.length,
      totalBiocharOutputKg,
      appliedDryKg: Number(sumFigures(appliedMasses)?.magnitude ?? 0),
    },
  };
}
