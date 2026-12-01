import { carbonGapLabels } from "@/lib/certification/batch-health-facts";
import { STORED_CO2E_PREVIEW_REVERIFICATION_GAP } from "@/lib/certification/preview-gaps";

/**
 * Why the estimate is missing, as one caption under the empty figure. Setup
 * gaps come first because they block every other input.
 */
export function carbonEstimateGap(missingInputs: readonly string[]): string | null {
  if (missingInputs.includes("facilityCertifierProject")) return "No certifier project is linked to this facility.";
  if (missingInputs.includes("isometricCertifier")) return "Estimates are available for Isometric projects only.";
  if (missingInputs.includes(STORED_CO2E_PREVIEW_REVERIFICATION_GAP)) return "Paused for 200-year batches until the soil storage module is re-verified.";
  if (missingInputs.includes("applicationIds")) return "No applications recorded for this batch yet.";
  const gaps = carbonGapLabels(missingInputs);
  return gaps.length > 0 ? `Missing: ${gaps.join(", ")}.` : null;
}
