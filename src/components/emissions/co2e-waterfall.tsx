"use client";

/**
 * The CO₂e waterfall above the Emissions lines (#1723): the website's chart in
 * the app's styling. CO₂e stored, one step down per emission line bracketed by
 * template group, the net lit, and a caption row for the hovered or selected
 * column. Selecting a step narrows the list below to its template group and
 * opens its line; selecting the stored or net column, or the step again, shows
 * every group. Scale: a broken axis below the net (see `chartAxis`).
 */
import { useState } from "react";
import { LIT_INK, ROWS_BELOW_PX } from "@/components/ui/chart-tokens";
import { useMeasuredWidth } from "@/hooks/use-measured-width";
import { cn } from "@/lib/utils";
import { type Co2eBalance } from "./co2e-balance-model";
import { buildChartModel, co2eCaptionDetail, co2eColumnAmount, type Co2eColumn } from "./co2e-chart-model";
import { isEmptyBalance } from "./co2e-balance-model";
import { MUTED, NetHeadline, NoEmissionsYet, PANEL } from "./co2e-parts";
import { ColumnIcon, Co2eWaterfallChart, chartFits } from "./co2e-waterfall-chart";
import { Co2eWaterfallRows } from "./co2e-waterfall-rows";

// The chart wrapper uses px-16 on both sides.
const CHART_INSET_X = 32;
const PLOT_HEIGHT_PX = 220;

/** The selected column: a step or gap carries its template group, the stored and net columns none. */
export interface Co2eSelection {
  key: string;
  groupKey: string | null;
}

// The caption's height is reserved under the chart at rest, so hovering never moves the page.
const CAPTION_RESERVE = "min-h-44";
const CAPTION_ROW = "flex min-h-44 items-center px-16 py-12 [border-top:var(--row-divider)]";

function CaptionRow({ column, balance }: { column: Co2eColumn | null; balance: Co2eBalance }) {
  // At rest nothing is drawn: no divider, only the reserved height.
  if (!column) return <div className={CAPTION_RESERVE} aria-live="polite" />;
  return (
    <div className={cn(CAPTION_ROW, "flex-wrap gap-x-16 gap-y-4")} aria-live="polite">
      <span className="inline-flex items-center gap-8 body-small font-medium" style={{ color: column.kind === "end" ? LIT_INK : undefined }}>
        <ColumnIcon column={column} size={16} />
        {column.label}
      </span>
      <span className={cn("body-small min-w-0 flex-1", MUTED)}>{co2eCaptionDetail(column, balance)}</span>
      {column.kind !== "gap" && <span className="body-small font-medium tabular-nums">{column.kind === "step" ? co2eColumnAmount(column, balance) : column.value}</span>}
    </div>
  );
}

interface Co2eWaterfallProps {
  balance: Co2eBalance;
  selection: Co2eSelection | null;
  /** `viaKeyboard`: the step was activated with the keyboard, so focus should follow the opened component. */
  onSelect: (selection: Co2eSelection | null, options?: { viaKeyboard?: boolean }) => void;
  /** False for a viewer who cannot change Removal templates: the warnings lose their fix link. */
  withFix?: boolean;
}

export function Co2eWaterfall({ balance, selection, onSelect, withFix = true }: Co2eWaterfallProps) {
  const [width, measure] = useMeasuredWidth();
  const [hovered, setHovered] = useState<string | null>(null);
  if (balance.countedLines === 0) {
    // Sent trips left out are still something to say: no chart, the headline and the warning.
    return isEmptyBalance(balance) ? <NoEmissionsYet /> : (
      <section aria-label="CO₂e balance" className={cn(PANEL, "flex min-w-0 flex-col px-16 py-16")}>
        <NetHeadline balance={balance} size="medium" withStoredGap={false} withFix={withFix} />
      </section>
    );
  }
  const model = buildChartModel(balance, { perGroup: false, breakAxis: true });
  // Rows on a phone, and whenever the columns are too close for their value labels.
  const rows = width < ROWS_BELOW_PX || !chartFits(model, width - CHART_INSET_X);
  const selectedKey = selection?.key ?? null;
  // The caption names a hovered or selected column only; at rest it stays empty.
  const active = model.columns.find((column) => column.key === (hovered ?? selectedKey)) ?? null;
  const select = (key: string, viaKeyboard = false) => {
    const column = model.columns.find((candidate) => candidate.key === key);
    if (!column || key === selectedKey) return onSelect(null);
    onSelect({ key, groupKey: column.kind === "step" || column.kind === "gap" ? column.groupKey : null }, { viaKeyboard });
  };
  const groupLabels = new Map(balance.groups.map((group) => [group.key, group.label]));
  return (
    <section ref={measure} aria-label="CO₂e balance" className={cn(PANEL, "flex min-w-0 flex-col")}>
      <div className="px-16 pt-16 pb-8">
        <NetHeadline balance={balance} size="medium" withStoredGap={false} withFix={withFix} />
      </div>
      {rows ? (
        <div className="px-8 pb-12">
          <Co2eWaterfallRows
            model={model}
            groupLabels={groupLabels}
            activeKey={selectedKey}
            onSelect={select}
            renderDetail={(column) => (
              <p className={cn("body-small", MUTED)}>
                {column.incomplete ? `${co2eColumnAmount(column, balance)}. ` : ""}{co2eCaptionDetail(column, balance)}
              </p>
            )}
            ariaLabel="CO₂e waterfall"
          />
        </div>
      ) : (
        <>
          <div className="px-16 pt-8">
            <Co2eWaterfallChart
              model={model}
              width={Math.max(0, width - CHART_INSET_X)}
              plotHeight={PLOT_HEIGHT_PX}
              descending={balance.storedKg !== null}
              activeKey={hovered ?? selectedKey}
              pinnedKey={selectedKey}
              onHover={setHovered}
              onSelect={select}
              ariaLabel="CO₂e waterfall: CO₂e stored, each component, net removal"
            />
          </div>
          <CaptionRow column={active} balance={balance} />
        </>
      )}
    </section>
  );
}
