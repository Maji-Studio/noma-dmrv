/**
 * Pure: splits a credit batch's CO₂e stored preview by whether a Removal holds
 * each application (#1779). The whole-batch figure stays the "CO₂e stored" key
 * number; the net counts only held applications, the same set the safety margin
 * and delivery transport count (`batch-emission-automatic-figures.ts`), so the
 * net matches what the batch's Removals send. ADR 0020, ADR 0031 (2026-12-07).
 */
import type { ApplicationCo2eStoredPreview, CreditBatchCo2eStoredPreview } from "./credit-batch-accounting-types";
import type { BatchLineageApplicationFact } from "./credit-batch-lineage-types";

export type WholeBatchCo2eStoredPreview = Omit<CreditBatchCo2eStoredPreview, "heldCo2eStoredTonnes" | "notInRemoval">;

/** The subset's sum, or null when one of its applications has no figure. An empty subset is 0. */
function subtotal(results: readonly ApplicationCo2eStoredPreview[]): number | null {
  if (results.some((result) => result.co2eStoredTonnes == null)) return null;
  return results.reduce((sum, result) => sum + (result.co2eStoredTonnes ?? 0), 0);
}

/**
 * An application is held when a Removal holds its row in the batch. Each side
 * is known on its own: a missing reading outside every Removal leaves the held
 * subtotal intact. A batch-wide preview gate (certifier, formula, no
 * applications) yields no per-application results and no figure on either side.
 */
export function splitStoredByRemoval(
  preview: WholeBatchCo2eStoredPreview,
  applications: readonly Pick<BatchLineageApplicationFact, "id" | "removalId">[],
): CreditBatchCo2eStoredPreview {
  const heldIds = new Set(applications.filter((application) => application.removalId != null).map((application) => application.id));
  const outsideIds = [...new Set(applications.filter((application) => !heldIds.has(application.id)).map((application) => application.id))].sort();
  const gated = preview.applicationResults.length === 0;
  const held = preview.applicationResults.filter((result) => heldIds.has(result.applicationId));
  const outside = preview.applicationResults.filter((result) => !heldIds.has(result.applicationId));
  return {
    ...preview,
    heldCo2eStoredTonnes: gated ? null : subtotal(held),
    notInRemoval: {
      applicationIds: outsideIds,
      co2eStoredTonnes: gated ? null : subtotal(outside),
      allOutside: outsideIds.length > 0 && heldIds.size === 0,
    },
  };
}
