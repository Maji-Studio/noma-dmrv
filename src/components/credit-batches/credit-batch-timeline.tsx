"use client";

/**
 * CreditBatchTimeline: the Overview of /credit-batches. One row per feedstock,
 * one quiet date bar per credit batch (all the same height), year navigation, and
 * a dashed "+" slot in every gap that opens "New credit batch" for that month.
 * Hover (or focus, or a first tap) on a bar shows its facts; pressing a bar
 * (the second tap on touch) opens the batch page, so each bar is a real link.
 */
import { TRY_AGAIN_LABEL } from "@/lib/copy-utils";
import { creditBatchName, creditBatchNameWithCode } from "@/lib/credit-batch-label";
import { recordHref } from "@/lib/record-links";
import { useState } from "react";
import { CaretLeftIcon, CaretRightIcon, PlusIcon } from "@phosphor-icons/react/dist/ssr";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { Tooltip } from "@/components/ui/tooltip";
import { useCreditBatchHealthSummaries } from "@/hooks/use-certification";
import { useCreditBatchTimelineFacts } from "@/hooks/use-credit-batches";
import type { CreditBatchWithRelations } from "@/data-access/credit-batches";
import { creditBatchStateOf, type CreditBatchStateView } from "@/lib/credit-batches/batch-state";
import { todosLabel } from "@/lib/credit-batches/batch-page";
import {
  groupByFeedstock,
  dayPercentOfYear,
  monthIndexIn,
  newBatchSlots,
  placeOnYear,
  timelineYears,
  type BarPlacement,
  type DateWindow,
} from "@/lib/credit-batches/timeline";
import { formatDateRange } from "@/lib/format-utils";
import { LOAD_FAILED } from "@/lib/copy-utils";
import { cn } from "@/lib/utils";
import { BatchHoverCard } from "./credit-batch-timeline-hover-card";
import {
  BlockingCount,
  MonthAxis,
  MonthGrid,
  MUTED,
  STATE_TONE,
  StateLegend,
  StateMark,
  TodayLine,
  UNKNOWN_TONE,
  YearSwitcher,
} from "./credit-batch-timeline-parts";

/** Below this share of the year (about 18 days) a bar has no room for text. */
const NARROW_PCT = 5;
const MIN_TRACK_PX = 880;
/** The label column beside the track from `sm` up. */
const LABEL_COL_PX = 128;
/** The Issued check mark on a bar. */
const BAR_MARK_PX = 12;
/** The smallest hit width of a (+) slot (docs/design-system.md: 44px touch target); narrower gaps get no slot. */
const MIN_SLOT_PX = 44;
const UNNAMED_FEEDSTOCK = "Feedstock not set";

export interface NewBatchRequest extends DateWindow {
  feedstockTypeId: string;
}

interface TimelineBatch extends DateWindow {
  id: string;
  code: string;
  name: string | null;
  feedstockTypeId: string;
  feedstockTypeName: string | null;
  source: CreditBatchWithRelations;
}

type BatchView = CreditBatchStateView;

/** What the bar's label says while its state is not known. */
function pendingStateLabel(readinessFailed: boolean): string {
  return readinessFailed ? LOAD_FAILED : "Loading";
}

/** Opens a scroll box with today in the middle, once per year shown. */
function centerOnToday(year: number, todayPct: number | null) {
  return (box: HTMLDivElement | null) => {
    if (!box || todayPct == null || box.dataset.centeredYear === String(year)) return;
    box.dataset.centeredYear = String(year);
    const track = box.querySelector<HTMLElement>("[data-track]");
    if (!track || box.scrollWidth <= box.clientWidth) return;
    const trackBox = track.getBoundingClientRect();
    const x = trackBox.left - box.getBoundingClientRect().left + box.scrollLeft + (todayPct / 100) * trackBox.width;
    box.scrollLeft = x - box.clientWidth / 2;
  };
}

function CutMark({ side }: { side: "start" | "end" }) {
  const Icon = side === "start" ? CaretLeftIcon : CaretRightIcon;
  return <Icon size={12} className="shrink-0" aria-hidden />;
}

function Bar({ batch, spot, view }: { batch: TimelineBatch; spot: BarPlacement; view: BatchView }) {
  const narrow = spot.width < NARROW_PCT;
  const tone = view.state ? STATE_TONE[view.state] : null;
  return (
    <span className="absolute inset-y-10 left-[1px] right-[1px]">
      <span
        className={cn(
          "absolute inset-0 flex items-center gap-4 overflow-hidden border-l-[3px] pr-4 group-hover:brightness-95",
          narrow ? "justify-center pl-0" : "pl-6",
          tone ? [tone.tint, tone.edge] : [UNKNOWN_TONE.tint, UNKNOWN_TONE.edge],
        )}
      >
        {narrow ? (
          // The check takes the caret's space on a narrow Certified bar; the control's label still gives the full dates, so no clipping is lost.
          view.state === "certified" ? <StateMark state="certified" size={BAR_MARK_PX} /> : <CutMark side={spot.cutStart ? "start" : "end"} />
        ) : (
          <>
            {spot.cutStart && <CutMark side="start" />}
            {/* An unnamed bar drops the shared "CB-" prefix; a named one shows its name. The control's label carries the full code. */}
            {(view.state === "issued" || view.state === "certified") && <StateMark state={view.state} size={BAR_MARK_PX} />}
            <span className="truncate body-caption font-medium tabular-nums">{batch.name ?? batch.code.replace(/^CB-/, "")}</span>
            {spot.cutEnd && (
              <span className="ml-auto">
                <CutMark side="end" />
              </span>
            )}
          </>
        )}
      </span>
      {/* The count sits on the corner so the code keeps the bar's width. */}
      {view.openTodoCount > 0 && (
        <BlockingCount
          count={view.openTodoCount}
          className="absolute -top-8 right-0 z-10"
          role="img"
          aria-label={todosLabel(view.openTodoCount)}
        />
      )}
    </span>
  );
}

function NewBatchSlot({ slot, spot, onPick }: { slot: DateWindow; spot: BarPlacement; onPick: () => void }) {
  const label = `New credit batch, ${formatDateRange(slot.start, slot.end)}`;
  return (
    <li className="absolute inset-y-0" style={{ left: `${spot.left}%`, width: `${spot.width}%` }}>
      <Tooltip content={label}>
        {/* The button fills the whole 56px track row (the 44px touch target); the dashed box is its visible part. */}
        <button
          type="button"
          aria-label={label}
          onClick={onPick}
          className="group absolute inset-0 flex items-center justify-center text-[var(--color-text-tertiary)] outline-offset-2 hover:text-[var(--color-text-primary)] focus-visible:text-[var(--color-text-primary)]"
        >
          <span className="absolute inset-x-[2px] inset-y-10 border border-dashed border-[var(--color-border-secondary)] group-hover:border-[var(--ink)] group-hover:bg-[var(--color-surface-medium)] group-focus-visible:border-[var(--ink)]" aria-hidden />
          <PlusIcon size={16} className="relative" aria-hidden />
        </button>
      </Tooltip>
    </li>
  );
}

export function CreditBatchTimeline({
  batches,
  facilityId,
  today,
  onNewBatch,
}: {
  batches: CreditBatchWithRelations[];
  facilityId: string;
  /** YYYY-MM-DD. */
  today: string;
  onNewBatch: (request: NewBatchRequest) => void;
}) {
  const [year, setYear] = useState(() => Number(today.slice(0, 4)));
  // The rendered track width, so a gap too narrow for a touch target gets no (+) slot.
  const [trackPx, setTrackPx] = useState(MIN_TRACK_PX - LABEL_COL_PX);
  const observeTrack = (track: HTMLElement | null) => {
    if (!track) return;
    const observer = new ResizeObserver(([entry]) => setTrackPx(entry.contentRect.width));
    observer.observe(track);
    return () => observer.disconnect();
  };
  const timelineBatches: TimelineBatch[] = batches.map((batch) => ({
    id: batch.id,
    code: batch.code,
    name: creditBatchName(batch),
    start: batch.startDate,
    end: batch.endDate,
    feedstockTypeId: batch.feedstockTypeId,
    feedstockTypeName: batch.feedstockTypeName,
    source: batch,
  }));
  const rows = groupByFeedstock(timelineBatches, UNNAMED_FEEDSTOCK);
  const slotsByRow = rows.map((row) => newBatchSlots(row.batches, today));
  const years = timelineYears([...timelineBatches, ...slotsByRow.flat()], today);
  // Readiness and hover facts load for the shown year only; both hooks chunk their requests.
  const idsInYear = timelineBatches
    .filter((batch) => placeOnYear(batch, year))
    .map((batch) => batch.id);
  const health = useCreditBatchHealthSummaries(facilityId, idsInYear);
  const factsQuery = useCreditBatchTimelineFacts(facilityId, idsInYear);
  const summaries = health.data;
  const facts = factsQuery.data;
  const readinessFailed = health.error != null;
  const factsFailed = factsQuery.error != null;

  const viewOf = (batch: TimelineBatch): BatchView => creditBatchStateOf(summaries[batch.id], batch.source.certifiedAt);

  const inYear = timelineBatches.filter((batch) => placeOnYear(batch, year));
  const openCount = inYear.filter((batch) => viewOf(batch).state === "blocking").length;
  const anyInterrupted = inYear.some((batch) => viewOf(batch).state === "interrupted");
  const anyCertified = inYear.some((batch) => viewOf(batch).state === "certified");
  const todayPct = monthIndexIn(year, today) >= 0 ? dayPercentOfYear(today) : null;

  return (
    <section
      className="flex min-w-0 flex-col gap-20 border border-[var(--color-border-secondary)] bg-[var(--paper)] p-20 sm:p-24"
      aria-label="Credit batches over time"
    >
      {(readinessFailed || factsFailed) && (
        <Notice
          tone="warning"
          action={
            <Button
              variant="weak"
              size="small"
              busy={health.isFetching || factsQuery.isFetching}
              onClick={() => {
                if (readinessFailed) void health.refetch();
                if (factsFailed) void factsQuery.refetch();
              }}
            >
              {TRY_AGAIN_LABEL}
            </Button>
          }
        >
          {readinessFailed
            ? "Readiness and the figures on each credit batch could not be loaded."
            : "The figures on each credit batch could not be loaded."}
        </Notice>
      )}
      <div className="flex flex-wrap items-center justify-between gap-12">
        <div className="flex flex-col gap-2">
          <YearSwitcher year={year} years={years} today={today} onChange={setYear} />
          <p className={cn("pl-8 body-small", MUTED)}>
            {`${inYear.length} credit ${inYear.length === 1 ? "batch" : "batches"}`}
            {openCount > 0 && `, ${openCount} open`}
          </p>
        </div>
        <StateLegend interrupted={anyInterrupted} certified={anyCertified} />
      </div>
      {/* Scrolls inside the panel on narrow screens; the page itself never scrolls sideways. */}
      <div ref={centerOnToday(year, todayPct)} className="relative -mx-20 overflow-x-auto px-20 sm:mx-0 sm:px-0">
        <div className="relative" style={{ minWidth: MIN_TRACK_PX }}>
          <div className="grid sm:grid-cols-[128px_minmax(0,1fr)]">
            <span className="hidden sm:block" />
            <MonthAxis year={year} today={today} className="h-24" />
          </div>
          {rows.map((row, rowIndex) => {
            const slots = slotsByRow[rowIndex];
            return (
              <div key={row.feedstockTypeId} className="grid border-t border-[var(--color-border-tertiary)] sm:grid-cols-[128px_minmax(0,1fr)]">
                {/* On a phone the name sits above the track and stays in view while the track scrolls. */}
                <div className="sticky left-0 z-30 flex w-fit min-w-0 flex-col justify-center gap-2 bg-[var(--paper)] pt-10 pr-12 sm:w-auto sm:py-10">
                  <span className="body-small font-medium">{row.feedstockName}</span>
                </div>
                <ul data-track ref={rowIndex === 0 ? observeTrack : undefined} className="relative h-[56px]" aria-label={`${row.feedstockName} credit batches in ${year}`}>
                  <MonthGrid year={year} today={today} />
                  {row.batches.map((batch) => {
                    const spot = placeOnYear(batch, year);
                    if (!spot) return null;
                    const view = viewOf(batch);
                    const stateLabel = view.state ? STATE_TONE[view.state].title : pendingStateLabel(readinessFailed);
                    return (
                      <li key={batch.id}>
                        <div className="absolute inset-y-0" style={{ left: `${spot.left}%`, width: `${spot.width}%` }}>
                          <BatchHoverCard
                            batch={{
                              code: batch.code,
                              name: batch.name,
                              feedstockName: row.feedstockName,
                              startDate: batch.start,
                              endDate: batch.end,
                              state: view.state,
                              todoCount: view.openTodoCount,
                              facts: facts[batch.id],
                              factsStatus: factsFailed ? "failed" : factsQuery.isLoading ? "loading" : "ready",
                            }}
                            label={`${creditBatchNameWithCode(batch)}, ${row.feedstockName}, ${formatDateRange(batch.start, batch.end)}, ${stateLabel}${view.openTodoCount > 0 ? `, ${todosLabel(view.openTodoCount)}` : ""}`}
                            className="group absolute inset-0 block outline-offset-2"
                            href={recordHref("creditBatch", batch.id, { facilityId: batch.source.facilityId })}
                          >
                            <Bar batch={batch} spot={spot} view={view} />
                          </BatchHoverCard>
                        </div>
                      </li>
                    );
                  })}
                  {slots.map((slot) => {
                    const spot = placeOnYear(slot, year);
                    return spot && (spot.width / 100) * trackPx >= MIN_SLOT_PX ? (
                      <NewBatchSlot
                        key={slot.start}
                        slot={slot}
                        spot={spot}
                        onPick={() => onNewBatch({ ...slot, feedstockTypeId: row.feedstockTypeId })}
                      />
                    ) : null;
                  })}
                </ul>
              </div>
            );
          })}
          <div className="pointer-events-none absolute top-24 right-0 bottom-0 left-0 sm:left-[128px]">
            <TodayLine year={year} today={today} />
          </div>
        </div>
      </div>
    </section>
  );
}
