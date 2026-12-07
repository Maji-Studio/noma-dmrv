/**
 * Pure: the production inputs a credit batch claims, as its Removal sends them
 * (#1779): complete member runs plus the Failed runs that count in the batch
 * (ADR 0020, 2026-11-25). Running runs shown as previews are not claimed until
 * they are complete; one line names them.
 */
import type { CreditBatchProductionRunOption } from "@/data-access/credit-batches";
import { kgToTonnes } from "@/lib/calculations/unit-conversions";
import { MISSING_VALUE } from "@/lib/copy-utils";
import { formatTonnes } from "@/lib/format-utils";
import { COMPLETED_PRODUCTION_RUN_STATUS } from "@/lib/production-runs/lifecycle";
import { computeCohortInputTotals, type CohortInputTotals } from "./cohort-input-ledger";

const RUNNING_STATUS = "running";

/** "1,234 L"; the missing-value token when nothing is recorded. */
export function formatInput(value: number | null, unit: string): string {
  return value == null
    ? MISSING_VALUE.notRecorded
    : `${Math.round(value).toLocaleString()} ${unit}`;
}

/** "2.72 t" from kilograms; the missing-value token when nothing is recorded. */
export function formatFeedstockDryMass(kg: number | null): string {
  return kg == null ? MISSING_VALUE.notRecorded : formatTonnes(kgToTonnes(kg));
}

export interface ClaimedProductionInputs {
  totals: CohortInputTotals;
  /** "1 running run (100 L) is not counted until it is complete.", or null without running runs. */
  runningLine: string | null;
}

function runningRunsLine(runs: readonly CreditBatchProductionRunOption[]): string | null {
  if (runs.length === 0) return null;
  const totals = computeCohortInputTotals([...runs]);
  const figures = [
    totals.feedstockDryKg == null ? null : formatFeedstockDryMass(totals.feedstockDryKg),
    totals.dieselLiters == null ? null : formatInput(totals.dieselLiters, "L"),
    totals.electricityKwh == null ? null : formatInput(totals.electricityKwh, "kWh"),
  ].filter((figure) => figure !== null);
  const one = runs.length === 1;
  const inputs = figures.length ? ` (${figures.join(", ")})` : "";
  return one
    ? `1 running run${inputs} is not counted until it is complete.`
    : `${runs.length} running runs${inputs} are not counted until they are complete.`;
}

/**
 * `displayedRuns` are the sheet's runs (members and running previews);
 * `failedRuns` come from the batch's failed contributor read.
 */
export function claimedProductionInputs(
  displayedRuns: readonly CreditBatchProductionRunOption[],
  memberRunIds: ReadonlySet<string>,
  failedRuns: readonly CreditBatchProductionRunOption[],
): ClaimedProductionInputs {
  const claimed = new Map<string, CreditBatchProductionRunOption>();
  for (const run of displayedRuns) {
    if (memberRunIds.has(run.id) && run.status === COMPLETED_PRODUCTION_RUN_STATUS) claimed.set(run.id, run);
  }
  for (const run of failedRuns) claimed.set(run.id, run);
  const running = displayedRuns.filter((run) => run.status === RUNNING_STATUS && !claimed.has(run.id));
  return { totals: computeCohortInputTotals([...claimed.values()]), runningLine: runningRunsLine(running) };
}
