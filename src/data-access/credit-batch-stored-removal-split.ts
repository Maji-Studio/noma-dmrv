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

function sumTonnes(results: readonly ApplicationCo2eStoredPreview[]): number {
  return results.reduce((sum, result) => sum + (result.co2eStoredTonnes ?? 0), 0);
}

/**
 * An application is held when a Removal holds its row in the batch. Without a
 * whole-batch figure neither side has one: the key number already names the gap.
 */
export function splitStoredByRemoval(
  preview: WholeBatchCo2eStoredPreview,
  applications: readonly Pick<BatchLineageApplicationFact, "id" | "removalId">[],
): CreditBatchCo2eStoredPreview {
  const heldIds = new Set(applications.filter((application) => application.removalId != null).map((application) => application.id));
  const held = preview.applicationResults.filter((result) => heldIds.has(result.applicationId));
  const notHeld = preview.applicationResults.filter((result) => !heldIds.has(result.applicationId));
  const known = preview.co2eStoredTonnes != null;
  return {
    ...preview,
    heldCo2eStoredTonnes: known ? sumTonnes(held) : null,
    notInRemoval: {
      applicationCount: new Set(applications.filter((application) => !heldIds.has(application.id)).map((application) => application.id)).size,
      co2eStoredTonnes: known ? sumTonnes(notHeld) : null,
    },
  };
}
