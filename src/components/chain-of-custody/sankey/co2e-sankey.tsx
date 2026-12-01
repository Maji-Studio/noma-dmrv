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
import { EmptyState } from "@/components/ui";
import { buildCo2eBalance, co2eText, type Co2eBalance } from "@/components/emissions/co2e-balance-model";
import { buildChartModel, type Co2eColumn } from "@/components/emissions/co2e-chart-model";
import { NetHeadline, useCo2eFocus } from "@/components/emissions/co2e-parts";
import { ColumnIcon, Co2eWaterfallChart } from "@/components/emissions/co2e-waterfall-chart";
import { Co2eWaterfallRows } from "@/components/emissions/co2e-waterfall-rows";
import { lineTotalText, recordsSourceText } from "@/components/emissions/emission-line-display";
import { carbonEstimateGap } from "@/lib/certification/carbon-estimate-gap";
import { LIT_INK } from "@/components/ui/chart-tokens";
import { Skeleton } from "@/components/ui/loading-skeleton";
import { useCreditBatch } from "@/hooks/use-credit-batches";
import { useBatchEmissionLines } from "@/hooks/use-emission-entries";
import { isEmissionLinesBlocked } from "@/lib/certification/emission-lines-blocked-error";
import { recordHref } from "@/lib/record-links";
import { cn } from "@/lib/utils";
import { RecordRows } from "./records-panel";
import type { WaterfallItem } from "./waterfall-model";
import { ROWS_BELOW_PX, useMeasuredWidth } from "./waterfall-parts";

const PLOT_HEIGHT_PX = 168;
const ROW = "body-small grid min-h-44 grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-12 px-16 py-8 hover:bg-[var(--clr-dark-purple-1)]";

function lineHref(batchId: string, facilityId: string, componentId: string): string {
  return `${recordHref("creditBatch", batchId, { facilityId, tab: "emissions" })}&line=${encodeURIComponent(componentId)}`;
}

/** What stands behind a column: the applications behind CO₂e stored, a group's lines, the ledger behind the net. */
function ColumnRecords({ column, balance, batchId, facilityId, applied }: { column: Co2eColumn; balance: Co2eBalance; batchId: string; facilityId: string; applied: WaterfallItem | null }) {
  if (column.kind === "start") {
    return applied ? <RecordRows item={applied} facilityId={facilityId} /> : null;
  }
  if (column.kind === "end" || column.kind === "total") {
    return (
      <ul className="flex flex-col">
        {balance.storedKg !== null && (
          <li className={cn(ROW, "hover:bg-transparent")}><span>CO₂e stored</span><span /><span className="tabular-nums">{co2eText(balance.storedKg)}</span></li>
        )}
        {balance.groups.map((group) => (
          <li key={group.key} className={cn(ROW, "border-t border-[var(--clr-dark-purple-10)] hover:bg-transparent")}>
            <span>{group.label}</span>
            <span className="text-[var(--color-text-tertiary)]">{group.notInPreview.length ? `${group.notInPreview.length} not in preview` : ""}</span>
            <span className="tabular-nums">{group.lines.length ? `−${co2eText(group.kg)}` : "Not in preview"}</span>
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
              <span className="truncate text-[var(--color-text-secondary)]">
                {[lineTotalText(step.line), step.line.records ? recordsSourceText(step.line.records) : null, step.line.entries.length ? `${step.line.entries.length} manual ${step.line.entries.length === 1 ? "entry" : "entries"}` : null].filter(Boolean).join(" · ")}
              </span>
            </span>
            <span className="tabular-nums whitespace-nowrap">{step.kg === null ? <span className="text-[var(--color-text-tertiary)]">Not in preview</span> : `−${co2eText(step.kg)}`}</span>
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
      <span className="body-small tabular-nums text-[var(--color-text-tertiary)]">{column.value}</span>
    </header>
  );
}

export function Co2eSankey({ batchId, facilityId, applied }: { batchId: string; facilityId: string; applied: WaterfallItem | null }) {
  const batch = useCreditBatch(batchId);
  const lines = useBatchEmissionLines(batch.data ? { facilityId: batch.data.facilityId, creditBatchId: batchId } : null);
  const [width, measure] = useMeasuredWidth();
  const [chartWidth, measureChart] = useMeasuredWidth();
  const emissionsHref = recordHref("creditBatch", batchId, { facilityId, tab: "emissions" });
  const balance = batch.data && lines.data
    ? buildCo2eBalance(lines.data, {
        tonnes: batch.data.co2eStoredPreview?.co2eStoredTonnes ?? null,
        gap: carbonEstimateGap(batch.data.co2eStoredPreview?.missingInputs ?? []),
      })
    : null;
  const focus = useCo2eFocus(balance?.netKg !== null ? "net" : "total");

  const empty = (title: string, description: string) => (
    <div className="container-max flex h-full items-center justify-center py-24">
      <div className="w-full max-w-[640px]">
        <EmptyState
          icon={<ChartBarIcon size={48} weight="thin" />}
          title={title}
          description={description}
          action={<Link href={emissionsHref} className="body-small font-medium underline underline-offset-4">Open Emissions</Link>}
        />
      </div>
    </div>
  );
  if (isEmissionLinesBlocked(lines.error)) return empty("No Removal template set", "The CO₂e view reads each component's factor from the credit batch's Removal template. Set the template on the Emissions tab.");
  if (lines.isError || batch.isError) return empty("CO₂e could not be loaded", "Open Emissions to see the components, or reload this page.");
  if (!balance) return <div className="container-max pt-24"><Skeleton className="h-320 w-full" /></div>;
  if (balance.previewedLines === 0) return empty("No CO₂e preview yet", "No component with a fixed template factor has activity on this credit batch yet.");

  const model = buildChartModel(balance, { perGroup: true, breakAxis: true });
  const rows = width < ROWS_BELOW_PX;
  const selected = model.columns.find((column) => column.key === focus.pinned) ?? model.columns[model.columns.length - 1];
  const detail = (column: Co2eColumn) => (
    <div className="border-[1.5px] border-[var(--clr-dark-purple-20)] bg-[var(--paper)]">
      <ColumnRecords column={column} balance={balance} batchId={batchId} facilityId={facilityId} applied={applied} />
    </div>
  );
  return (
    <div className="h-full overflow-auto bg-[var(--color-background-white)]" data-testid="co2e-sankey" aria-label="CO₂e balance for this credit batch">
      <div ref={measure} className="container-max flex flex-col gap-24 pb-96 pt-24">
        {rows ? (
          <>
            <NetHeadline balance={balance} />
            <Co2eWaterfallRows model={model} groupLabels={new Map()} activeKey={selected.key} onSelect={focus.toggle} renderDetail={detail} ariaLabel="CO₂e balance by template group" />
          </>
        ) : (
          <>
            <div className="grid grid-cols-[minmax(0,3fr)_minmax(0,9fr)] items-end gap-48">
              <div className="pb-72"><NetHeadline balance={balance} /></div>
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
            <section className="border-[1.5px] border-[var(--clr-dark-purple-40)] bg-[var(--paper)]" aria-label={`Behind ${selected.label}`} aria-live="polite">
              <RecordsHeader column={selected} />
              <div className="pt-8"><ColumnRecords column={selected} balance={balance} batchId={batchId} facilityId={facilityId} applied={applied} /></div>
            </section>
          </>
        )}
      </div>
    </div>
  );
}
