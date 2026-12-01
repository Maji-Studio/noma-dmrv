"use client";

/**
 * The second line of the CO₂e stored key number (#1723): the net preview, or
 * the emissions alone when there is no stored figure, linking to the Emissions
 * tab. Nothing while the lines load or fail, without a Removal template, and
 * before any component has a preview.
 */
import Link from "next/link";
import { ArrowRightIcon } from "@phosphor-icons/react/dist/ssr";
import { buildCo2eBalance, co2eStoredOf, netPreviewLine } from "@/components/emissions/co2e-balance-model";
import { useBatchEmissionLines } from "@/hooks/use-emission-entries";
import { cn } from "@/lib/utils";
import { recordHref } from "@/lib/record-links";
import { useCreditBatchPage } from "./credit-batch-page-context";
import { FOCUS_RING } from "./credit-batch-page-parts";

export function CreditBatchNetPreview() {
  const { batch } = useCreditBatchPage();
  const lines = useBatchEmissionLines(batch.removalTemplateId === null ? null : { facilityId: batch.facilityId, creditBatchId: batch.id });
  if (lines.isError || !lines.data) return null;
  const balance = buildCo2eBalance(lines.data, co2eStoredOf(batch));
  const text = netPreviewLine(balance);
  if (!text) return null;
  return (
    <Link
      href={recordHref("creditBatch", batch.id, { facilityId: batch.facilityId, tab: "emissions" })}
      className={cn("inline-flex min-h-44 items-center gap-4 text-left body-caption text-[var(--color-text-secondary)] underline-offset-2 hover:underline sm:min-h-0", FOCUS_RING)}
    >
      {text}
      <ArrowRightIcon size={14} aria-hidden />
    </Link>
  );
}
