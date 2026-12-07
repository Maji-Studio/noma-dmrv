"use client";

/**
 * The Traceability stepped view in CO₂e (#1723), behind the Mass | CO₂e
 * switch. Always the whole credit batch: the production run filter is hidden
 * while CO₂e is selected. Built like the mass waterfall: the big figure and
 * one sentence beside a compact waterfall, and under the chart what is behind
 * the selected column.
 * First column CO₂e stored, one step per template group, last column the net
 * preview, lit and selected by default. Each line behind a group links to
 * that line on the batch's Emissions tab. Scale: a broken axis below the net.
 */
import Link from "next/link";
import { CaretRightIcon, ChartBarIcon } from "@phosphor-icons/react/dist/ssr";
import { useState, type ReactNode } from "react";
import { EmptyState } from "@/components/ui";
import { Button, buttonVariants } from "@/components/ui/button";
import { isEmptyBalance, buildCo2eBalance, co2eContributionText, co2eStoredOf, co2eText, NOT_IN_PREVIEW_LABEL, balanceSentence, notInPreviewReason, notInRemovalLine, stepNote, storedLabel, type Co2eBalance } from "@/components/emissions/co2e-balance-model";
import { buildChartModel, type Co2eColumn } from "@/components/emissions/co2e-chart-model";
import { DisplacedTripNotices, NetHeadline, NO_PREVIEW_HEADLINE, noEmissionsDescription, useCo2eFocus } from "@/components/emissions/co2e-parts";
import { ColumnIcon, Co2eWaterfallChart, chartFits } from "@/components/emissions/co2e-waterfall-chart";
import { Co2eWaterfallRows } from "@/components/emissions/co2e-waterfall-rows";
import { lineActivityText, recordsSourceText, stepManualEntriesText } from "@/components/emissions/emission-line-display";
import { LIT_INK, ROWS_BELOW_PX } from "@/components/ui/chart-tokens";
import { Skeleton } from "@/components/ui/loading-skeleton";
import { useCreditBatch } from "@/hooks/use-credit-batches";
import { useBatchEmissionLines } from "@/hooks/use-emission-entries";
import { useFacilityContext } from "@/hooks/use-facility-context";
import { useOrganizationDefaults } from "@/hooks/use-organization-settings";
import { isEmissionLinesBlocked } from "@/lib/certification/emission-lines-blocked-error";
import type { RemovalTemplateBlocker } from "@/lib/certification/removal-template-blockers";
import { TRY_AGAIN_LABEL } from "@/lib/copy-utils";
import { recordHref } from "@/lib/record-links";
import { cn } from "@/lib/utils";
import { templateSetupLink, templateSetupNoticeText } from "@/components/emissions/template-setup-notice";
import { RecordRows } from "./records-panel";
import type { WaterfallItem } from "./waterfall-model";
import { useMeasuredWidth } from "./waterfall-parts";

const PLOT_HEIGHT_PX = 168;
const STORED_KEY = "stored";
const NO_TEMPLATE_TITLE = "No Removal template set";
/** The chart's column of the 3fr / 9fr grid below, and the gap between its columns. */
const CHART_GRID_GAP_PX = 48;
const CHART_GRID_SHARE = 9 / 12;
const ROW = "body-small grid min-h-44 grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-12 px-16 py-8 hover:bg-[var(--clr-dark-purple-1)]";
const GROUP_ROW = "body-small grid min-h-44 grid-cols-[minmax(0,1fr)_auto_auto_auto] items-center gap-x-12 px-16 py-8";

/** What the panel showed before a retry: a Removal template blocker, or null for a generic load failure. */
interface Recovery {
  batchId: string;
  blocker: RemovalTemplateBlocker | null;
}

function lineHref(batchId: string, facilityId: string, componentId: string): string {
  return `${recordHref("creditBatch", batchId, { facilityId, tab: "emissions" })}&line=${encodeURIComponent(componentId)}`;
}

/**
 * The applications behind the stored column: while some are in no Removal, only
 * the held ones, since only they count on the stored side (#1779). The mass
 * view's Applied column keeps every application.
 */
export function storedColumnRecords(applied: WaterfallItem | null, balance: Pick<Co2eBalance, "notInRemoval">): WaterfallItem | null {
  const outside = balance.notInRemoval;
  if (!applied || !outside) return applied;
  const left = new Set(outside.applicationIds);
  return { ...applied, records: applied.records.filter((record) => !left.has(record.id)) };
}

/** What stands behind a column: the applications behind CO₂e stored, a group's lines, the ledger behind the net. */
function ColumnRecords({ column, balance, batchId, facilityId, applied, onSelect }: { column: Co2eColumn; balance: Co2eBalance; batchId: string; facilityId: string; applied: WaterfallItem | null; onSelect: (key: string) => void }) {
  if (column.kind === "start") {
    const stored = storedColumnRecords(applied, balance);
    return stored ? <RecordRows item={stored} facilityId={facilityId} /> : null;
  }
  if (column.kind === "end" || column.kind === "total") {
    return (
      <ul className="flex flex-col">
        {balance.storedKg !== null && (
          <li>
            <button type="button" onClick={() => onSelect(STORED_KEY)} className={cn(GROUP_ROW, "w-full text-left hover:bg-[var(--clr-dark-purple-1)]")}>
              <span>{storedLabel(balance)}</span>
              <span />
              <span className="tabular-nums">{co2eText(balance.storedKg)}</span>
              <CaretRightIcon size={14} className="text-[var(--color-text-tertiary)]" aria-hidden />
            </button>
          </li>
        )}
        {balance.groups.map((group) => (
          <li key={group.key} className="border-t border-[var(--clr-dark-purple-10)]">
            <button type="button" onClick={() => onSelect(`group:${group.key}`)} className={cn(GROUP_ROW, "w-full text-left hover:bg-[var(--clr-dark-purple-1)]")}>
              <span>{group.label}</span>
              {/* A group with no previewed line says "not in preview" once, in the figure cell. */}
              <span className="text-[var(--color-text-tertiary)]">{group.lines.length && group.notInPreview.length ? `${group.notInPreview.length} not in preview` : ""}</span>
              <span className="tabular-nums">{group.lines.length ? co2eContributionText(group.kg, balance) : <span className="text-[var(--color-text-tertiary)]">{NOT_IN_PREVIEW_LABEL}</span>}</span>
              <CaretRightIcon size={14} className="text-[var(--color-text-tertiary)]" aria-hidden />
            </button>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <ul className="flex flex-col" data-testid="co2e-sankey-lines">
      {column.lines.map((step) => (
        <li key={step.componentId} className="border-t border-[var(--clr-dark-purple-10)] first:border-t-0">
          <Link href={lineHref(batchId, facilityId, step.componentId)} className={ROW}>
            <span className="flex min-w-0 flex-col">
              <span className="truncate font-medium">{step.label}</span>
              <span className={cn("text-[var(--color-text-secondary)]", step.kg !== null && "truncate")}>
                {[lineActivityText(step.line), step.line.records ? recordsSourceText(step.line.records) : null, stepManualEntriesText(step.line), stepNote(step), step.kg === null ? notInPreviewReason(step.line) : null].filter(Boolean).join(" · ")}
              </span>
            </span>
            <span className="tabular-nums whitespace-nowrap">{step.kg === null ? <span className="text-[var(--color-text-tertiary)]">{NOT_IN_PREVIEW_LABEL}</span> : co2eContributionText(step.kg, balance)}</span>
            <CaretRightIcon size={14} className="text-[var(--color-text-tertiary)]" aria-hidden />
          </Link>
        </li>
      ))}
    </ul>
  );
}

function RecordsHeader({ column }: { column: Co2eColumn }) {
  return (
    <header className="flex flex-wrap items-center gap-x-16 gap-y-4 border-b border-[var(--clr-dark-purple-10)] bg-[var(--sea)] px-16 py-8">
      <span className="body-medium flex items-center gap-8 font-medium" style={{ color: column.kind === "end" ? LIT_INK : undefined }}>
        <ColumnIcon column={column} size={18} />
        {column.label}
      </span>
      {column.kind !== "gap" && <span className="body-small tabular-nums text-[var(--color-text-tertiary)]">{column.value}</span>}
    </header>
  );
}

export function Co2eSankey({ batchId, facilityId, applied }: { batchId: string; facilityId: string; applied: WaterfallItem | null }) {
  const batch = useCreditBatch(batchId);
  const lines = useBatchEmissionLines(batch.data ? { facilityId: batch.data.facilityId, creditBatchId: batchId } : null);
  // The Settings repair is for those who can manage Removal templates; the layout sets this flag for Admins and Platform Admins.
  const { activeOrganizationId } = useFacilityContext();
  const canManageTemplates = useOrganizationDefaults(activeOrganizationId).data?.viewerCanManage === true;
  const [width, measure] = useMeasuredWidth();
  const [chartWidth, measureChart] = useMeasuredWidth();
  const emissionsHref = recordHref("creditBatch", batchId, { facilityId, tab: "emissions" });
  const balance = batch.data && lines.data
    ? buildCo2eBalance(lines.data, co2eStoredOf(batch.data, { readOnly: batch.data.archivedAt != null }), lines.displacedTripGaps)
    : null;
  const focus = useCo2eFocus(balance?.netKg !== null ? "net" : "total");

  const link = (action: { href: string; label: string }) => <Link href={action.href} className={buttonVariants({ variant: "weak" })}>{action.label}</Link>;
  const empty = (title: string, description: string, action: ReactNode, below?: ReactNode) => (
    // Centred when it fits, grows from the top and scrolls when the warnings below make it taller than the canvas.
    <div className="h-full overflow-auto">
      <div className="container-max flex min-h-full items-center justify-center py-24">
        <div className="w-full max-w-[640px]">
          <EmptyState
            icon={<ChartBarIcon size={48} weight="thin" />}
            title={title}
            description={description}
            action={action ?? undefined}
          />
          {below}
        </div>
      </div>
    </div>
  );
  const openEmissions = link({ href: emissionsHref, label: "Open Emissions" });
  // A refetch from an error state clears the error while it runs: keep the panel that was showing, with Try again busy, until the result lands.
  // Only the recovery state just before this batch's own retry is kept; a success, a different result or another batch drops it.
  const [retained, setRetained] = useState<Recovery | null>(null);
  const live: Recovery | null = isEmissionLinesBlocked(lines.error)
    ? { batchId, blocker: lines.error.blocker }
    : lines.isError || batch.isError ? { batchId, blocker: null } : null;
  const retryPending = (lines.isFetching && !lines.data) || (batch.isFetching && !batch.data);
  if (live && (retained?.batchId !== live.batchId || retained.blocker !== live.blocker)) setRetained(live);
  else if (!live && retained && (retained.batchId !== batchId || !retryPending)) setRetained(null);
  const recovery = live ?? (retained?.batchId === batchId && retryPending ? retained : null);
  const blocker = recovery?.blocker ?? null;
  // The batch read still knows which applications no Removal holds: name them beside a failed or blocked read (#1779).
  const outside = recovery && batch.data
    ? notInRemovalLine({ notInRemoval: co2eStoredOf(batch.data, { readOnly: batch.data.archivedAt != null }).notInRemoval ?? null })
    : null;
  const withOutside = (description: string) => (outside ? `${description} ${outside}` : description);
  if (blocker) {
    // The blocker's own fact and repair step, and where it is fixed: only an unpinned template is "not set".
    const settings = canManageTemplates ? link(templateSetupLink(blocker, facilityId, batchId)) : null;
    // An incomplete read is retried here for everyone; managers keep the Settings link beside it, as the Emissions tab does.
    const action = blocker.code === "templateNotFullyRead"
      ? <>
          <Button variant="weak" busy={lines.isFetching} onClick={() => void lines.refetch()}>{TRY_AGAIN_LABEL}</Button>
          {settings}
        </>
      : settings;
    return empty(
      blocker.code === "unpinnedTemplate" ? NO_TEMPLATE_TITLE : NO_PREVIEW_HEADLINE,
      withOutside(templateSetupNoticeText(blocker, !canManageTemplates)),
      action,
    );
  }
  if (recovery) {
    const retry = () => {
      if (batch.isError) void batch.refetch();
      if (lines.isError) void lines.refetch();
    };
    return empty("CO₂e could not be loaded", withOutside("The balance could not be read for this credit batch."), (
      <>
        <Button variant="weak" busy={lines.isFetching || batch.isFetching} onClick={retry}>{TRY_AGAIN_LABEL}</Button>
        {openEmissions}
      </>
    ));
  }
  if (!balance) return <div className="container-max pt-24"><Skeleton className="h-320 w-full" /></div>;
  if (isEmptyBalance(balance)) return empty("No emissions recorded yet", noEmissionsDescription(balance), openEmissions);

  // Activity is recorded but nothing converts: no chart of gaps, the balance sentence says why.
  if (!balance.hasPreview) return empty(NO_PREVIEW_HEADLINE, balanceSentence(balance) ?? "", openEmissions, <div className="mt-16"><DisplacedTripNotices balance={balance} withFix={canManageTemplates} /></div>);

  const model = buildChartModel(balance, { perGroup: true, breakAxis: true });
  // Rows on a phone, and whenever the columns would sit too close for their value labels.
  const rows = width < ROWS_BELOW_PX || !chartFits(model, (width - CHART_GRID_GAP_PX) * CHART_GRID_SHARE);
  const selected = model.columns.find((column) => column.key === focus.pinned) ?? model.columns[model.columns.length - 1];
  const detail = (column: Co2eColumn) => (
    <div className="border-[1.5px] border-[var(--clr-dark-purple-20)] bg-[var(--paper)]">
      <ColumnRecords column={column} balance={balance} batchId={batchId} facilityId={facilityId} applied={applied} onSelect={focus.pin} />
    </div>
  );
  return (
    <div className="h-full overflow-auto bg-[var(--color-background-white)]" data-testid="co2e-sankey" aria-label="CO₂e balance for this credit batch">
      <div ref={measure} className="container-max flex flex-col gap-24 pb-96 pt-24">
        {rows ? (
          <>
            <NetHeadline balance={balance} withFix={canManageTemplates} withNotices={false} />
            <DisplacedTripNotices balance={balance} withFix={canManageTemplates} />
            <Co2eWaterfallRows model={model} groupLabels={new Map()} activeKey={selected.key} onSelect={focus.toggle} renderDetail={detail} ariaLabel="CO₂e balance by template group" />
          </>
        ) : (
          <>
            <div className="grid grid-cols-[minmax(0,3fr)_minmax(0,9fr)] items-end gap-48">
              <div className="pb-72"><NetHeadline balance={balance} withFix={canManageTemplates} withNotices={false} /></div>
              <div ref={measureChart} className="min-w-0">
                <Co2eWaterfallChart
                  model={model}
                  width={chartWidth}
                  plotHeight={PLOT_HEIGHT_PX}
                  descending={balance.storedKg !== null}
                  activeKey={focus.active === selected.key && (selected.kind === "end" || selected.kind === "total") ? null : focus.active}
                  pinnedKey={selected.key}
                  onHover={focus.hover}
                  onSelect={focus.pin}
                  ariaLabel="CO₂e waterfall: CO₂e stored, each template group, net removal"
                />
              </div>
            </div>
            <DisplacedTripNotices balance={balance} withFix={canManageTemplates} />
            <section className="border-[1.5px] border-[var(--clr-dark-purple-40)] bg-[var(--paper)]" aria-label={`Behind ${selected.label}`} aria-live="polite">
              <RecordsHeader column={selected} />
              <div className="pt-8"><ColumnRecords column={selected} balance={balance} batchId={batchId} facilityId={facilityId} applied={applied} onSelect={focus.pin} /></div>
            </section>
          </>
        )}
      </div>
    </div>
  );
}
