"use client";

/**
 * The second line of the CO₂e stored key number (#1723): the net preview, or
 * the emissions alone when there is no stored figure, linking to the Emissions
 * tab. Nothing on the Emissions tab itself (its headline says it), while the
 * lines load or fail, without a Removal template, and before any component has
 * a preview. Sent delivery trips the preview leaves out show a short gap line
 * instead of the net when nothing else has a preview. The net counts only
 * applications a Removal holds; a caption names the rest (#1779), also when
 * there is no net line or the emissions read failed.
 */
import Link from "next/link";
import { ArrowRightIcon } from "@phosphor-icons/react/dist/ssr";
import { buildCo2eBalance, co2eStoredOf, netPreviewLine, notInRemovalLine } from "@/components/emissions/co2e-balance-model";
import { useBatchEmissionLines } from "@/hooks/use-emission-entries";
import { INLINE_HIT_AREA_FROM_SM } from "@/components/ui/touch-target";
import { cn } from "@/lib/utils";
import { recordHref } from "@/lib/record-links";
import { useCreditBatchPage } from "./credit-batch-page-context";
import { FOCUS_RING, MUTED_TEXT } from "./credit-batch-page-parts";

export function CreditBatchNetPreview() {
  const { batch, batchRefreshFailed, tab, readOnly } = useCreditBatchPage();
  // The Emissions tab shows the net in its own headline.
  const onEmissionsTab = tab === "emissions";
  const lines = useBatchEmissionLines(batch.removalTemplateId === null || onEmissionsTab ? null : { facilityId: batch.facilityId, creditBatchId: batch.id });
  // After a failed refresh the stored CO₂e is the older read: a net drawn from it would look current.
  if (onEmissionsTab || batchRefreshFailed) return null;
  // The caption comes from the batch's own preview, so a failed emissions read still names the applications left out.
  const stored = co2eStoredOf(batch, { readOnly: !!readOnly });
  // A marked batch is in no Removal by design, so "not in a Removal yet" would prompt for nothing.
  const outside = batch.certifiedAt != null ? null : notInRemovalLine({ notInRemoval: stored.notInRemoval ?? null });
  const caption = outside && <span className={cn("body-caption", MUTED_TEXT)}>{outside}</span>;
  if (lines.isError) return caption || null;
  if (!lines.data) return null;
  const text = netPreviewLine(buildCo2eBalance(lines.data, stored));
  if (!text) return caption || null;
  const link = (
    <Link
      href={recordHref("creditBatch", batch.id, { facilityId: batch.facilityId, tab: "emissions" })}
      className={cn("inline-flex min-h-44 items-center gap-4 text-left body-small font-medium text-[var(--color-text-secondary)] underline-offset-2 hover:underline sm:min-h-0", INLINE_HIT_AREA_FROM_SM, FOCUS_RING)}
    >
      {text}
      <ArrowRightIcon size={14} aria-hidden />
    </Link>
  );
  if (!caption) return link;
  return (
    <>
      {link}
      {caption}
    </>
  );
}
