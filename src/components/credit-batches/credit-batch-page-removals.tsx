"use client";

/**
 * The Removals tab: the detailed bar (each Removal split into its
 * applications, then the applied biochar in no Removal), the applications by
 * delivery with matching swatches (each row opens its application), and the
 * GHG Statement once one includes the batch. Every Removal mention links to
 * the Removal; nothing here hovers.
 */
import { recordHref } from "@/lib/record-links";
import Link from "next/link";
import { ArchiveIcon } from "@phosphor-icons/react/dist/ssr";
import { EmptyState } from "@/components/ui";
import { StatusBadge } from "@/components/ui/status-badge";
import type { CreditBatchPageModel } from "@/data-access/credit-batch-page-model";
import { ghgStatementPeriodLabel } from "@/lib/credit-batches/ghg-statement-period-label";
import {
  REMOVAL_BAR_SEGMENT_ORDER,
  removalBarGroups,
  segmentForRemoval,
} from "@/lib/credit-batches/removal-bar";
import { cn } from "@/lib/utils";
import { useCreditBatchPage } from "./credit-batch-page-context";
import { FOCUS_RING, MUTED_TEXT, PagePanel, ROW_RULE } from "./credit-batch-page-parts";
import { DetailedRemovalBar, NotAppliedCaption, RemovalStatus, SegmentSwatch, sliceLabel, sliceMeta, tonnesFromKg } from "./credit-batch-removal-bar";

function DeliveryList({ model }: { model: CreditBatchPageModel }) {
  const { batch } = useCreditBatchPage();
  const rows = model.slices
    .filter((slice) => slice.dryKg > 0)
    .map((slice) => {
      const removal = model.removals.find((candidate) => candidate.id === slice.removalId) ?? null;
      return { slice, removal, segment: segmentForRemoval(removal) };
    })
    .sort((a, b) => REMOVAL_BAR_SEGMENT_ORDER.indexOf(a.segment) - REMOVAL_BAR_SEGMENT_ORDER.indexOf(b.segment));
  return (
    <PagePanel title="Applied biochar by delivery (dry)" labelledBy="credit-batch-deliveries">
      <ul className="flex flex-col">
        {rows.map(({ slice, segment, removal }) => (
          <li
            key={slice.applicationId}
            className={cn("grid grid-cols-[12px_minmax(0,1fr)_auto] gap-x-12 gap-y-4 py-12 sm:grid-cols-[12px_minmax(0,1fr)_auto_200px] sm:items-center sm:gap-x-16", ROW_RULE)}
          >
            <SegmentSwatch segment={segment} className="mt-4 sm:mt-0" />
            <Link
              href={recordHref("application", slice.applicationId, { facilityId: batch.facilityId })}
              className={cn("group flex min-h-44 min-w-0 flex-col justify-center", FOCUS_RING)}
            >
              <span className="body-medium font-medium break-words underline-offset-2 group-hover:underline">{sliceLabel(slice)}</span>
              <span className={cn("body-caption", MUTED_TEXT)}>{sliceMeta(slice)}</span>
            </Link>
            <span className="body-medium tabular-nums">{tonnesFromKg(slice.dryKg)}</span>
            <span className="col-start-2 col-end-4 sm:col-auto">
              {removal ? (
                <Link
                  href={recordHref("removal", removal.id, { facilityId: batch.facilityId })}
                  className={cn("group inline-flex min-h-44 flex-wrap items-center gap-8", FOCUS_RING)}
                >
                  <span className="body-small font-medium underline-offset-2 group-hover:underline">{removal.code}</span>
                  <RemovalStatus removal={removal} />
                </Link>
              ) : (
                <span className={cn("body-small", MUTED_TEXT)}>Not in a Removal</span>
              )}
            </span>
          </li>
        ))}
      </ul>
    </PagePanel>
  );
}

export function GhgStatementPanel({ model }: { model: CreditBatchPageModel }) {
  const { batch } = useCreditBatchPage();
  const statements = model.milestones.ghgStatements;
  if (statements.length === 0) return null;
  return (
    <PagePanel title={statements.length > 1 ? "GHG Statements" : "GHG Statement"} labelledBy="credit-batch-ghg-statement">
      <ul className="flex flex-col">
        {statements.map((statement) => (
          <li key={statement.id} className={ROW_RULE}>
            <Link
              href={recordHref("ghgStatement", statement.id, { facilityId: batch.facilityId })}
              className={cn("group flex min-h-44 flex-wrap items-center justify-between gap-12 py-4", FOCUS_RING)}
            >
              <span className="body-medium underline-offset-2 group-hover:underline">
                <span className="font-medium">GHG Statement {ghgStatementPeriodLabel(statement)}</span>
                <span className={cn("whitespace-nowrap tabular-nums", MUTED_TEXT)}> · {tonnesFromKg(statement.dryKg)} dry</span>
              </span>
              <StatusBadge status={statement.status.value} label={statement.status.label} />
            </Link>
          </li>
        ))}
      </ul>
    </PagePanel>
  );
}

export function CreditBatchRemovalsTab() {
  const { batch, pageModel } = useCreditBatchPage();
  if (!pageModel) return null;
  if (batch.certifiedAt != null) {
    return (
      <div className="border border-[var(--color-border-secondary)] bg-[var(--paper)]">
        <EmptyState
          padding="md"
          icon={<ArchiveIcon size={40} />}
          title="Not part of any Removal"
          description="This credit batch is marked as already certified, so its applied biochar stays out of every Removal."
        />
      </div>
    );
  }
  const groups = removalBarGroups(pageModel);
  if (groups.length === 0) {
    return (
      <div className="border border-[var(--color-border-secondary)] bg-[var(--paper)]">
        <EmptyState
          padding="md"
          icon={<ArchiveIcon size={40} />}
          title="No applied biochar yet"
          description="Applications recorded from this credit batch's biochar appear here, grouped by Removal."
        />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-24">
      <PagePanel
        title="Biochar in Removals"
        labelledBy="credit-batch-removals"
        action={<span className="body-medium tabular-nums">{tonnesFromKg(pageModel.mass.appliedDryKg)} applied (dry)</span>}
      >
        <DetailedRemovalBar groups={groups} facilityId={batch.facilityId} />
        <NotAppliedCaption model={pageModel} />
      </PagePanel>
      <DeliveryList model={pageModel} />
      <GhgStatementPanel model={pageModel} />
    </div>
  );
}
