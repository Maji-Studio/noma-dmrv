"use client";

/**
 * The second line of the CO₂e stored key number (#1723): the net preview, or
 * the emissions alone when there is no stored figure, linking to the Emissions
 * tab. Nothing while the lines load or fail, without a Removal template, and
 * before any component has a preview.
 */
import { buildCo2eBalance, netPreviewLine } from "@/components/emissions/co2e-balance-model";
import { useBatchEmissionLines } from "@/hooks/use-emission-entries";
import { cn } from "@/lib/utils";
import { useCreditBatchPage } from "./credit-batch-page-context";
import { FOCUS_RING } from "./credit-batch-page-parts";

export function CreditBatchNetPreview() {
  const { batch, go } = useCreditBatchPage();
  const lines = useBatchEmissionLines(batch.removalTemplateId === null ? null : { facilityId: batch.facilityId, creditBatchId: batch.id });
  if (!lines.data) return null;
  const balance = buildCo2eBalance(lines.data, { tonnes: batch.co2eStoredPreview?.co2eStoredTonnes ?? null, gap: null });
  const text = netPreviewLine(balance);
  if (!text) return null;
  return (
    <button
      type="button"
      onClick={() => go("emissions")}
      className={cn("min-h-44 text-left body-caption text-[var(--color-text-interaction-primary)] underline underline-offset-4 sm:min-h-0", FOCUS_RING)}
    >
      {text}
    </button>
  );
}
