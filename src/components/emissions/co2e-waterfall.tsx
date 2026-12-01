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
import { co2eContributionText, NOT_IN_PREVIEW_LABEL, notInPreviewReason, shareOfStored, type Co2eBalance } from "./co2e-balance-model";
import { buildChartModel, type Co2eColumn } from "./co2e-chart-model";
import { MUTED, NetHeadline, NoEmissionsYet, PANEL } from "./co2e-parts";
import { ColumnIcon, Co2eWaterfallChart, chartFits } from "./co2e-waterfall-chart";
import { Co2eWaterfallRows } from "./co2e-waterfall-rows";
import { lineActivityText } from "./emission-line-display";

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

/** What the caption row says about a column. */
function captionParts(column: Co2eColumn, balance: Co2eBalance): { title: string; detail: string } {
  const [step] = column.lines;
  if (column.kind === "start") return { title: "CO₂e stored", detail: "Carbon stored in the biochar this credit batch applied, before emissions." };
  if (column.kind === "end") return { title: "Net removal (preview)", detail: `CO₂e stored less the previewed emissions${balance.netIsUpperBound ? ". Some components have no preview or records without a reading, so the net can only be lower" : ""}.` };
  if (column.kind === "total") return { title: "Emissions (preview)", detail: "Every previewed component added up." };
  const group = balance.groups.find((candidate) => candidate.key === column.groupKey)?.label ?? "";
  const activity = step ? lineActivityText(step.line) ?? "" : "";
  if (column.kind === "gap") {
    const reason = step ? notInPreviewReason(step.line) : `${NOT_IN_PREVIEW_LABEL}.`;
    return { title: column.label, detail: `${group}. ${activity ? `${activity}. ` : ""}${reason}` };
  }
  const share = shareOfStored(column.kg, balance.storedKg);
  return { title: column.label, detail: `${group}. ${activity}${share ? `. ${share} of CO₂e stored` : ""}.` };
}

function CaptionRow({ column, balance }: { column: Co2eColumn | null; balance: Co2eBalance }) {
  // At rest nothing is drawn: no divider, only the reserved height.
  if (!column) return <div className={CAPTION_RESERVE} aria-live="polite" />;
  const { title, detail } = captionParts(column, balance);
  return (
    <div className={cn(CAPTION_ROW, "flex-wrap gap-x-16 gap-y-4")} aria-live="polite">
      <span className="inline-flex items-center gap-8 body-small font-medium" style={{ color: column.kind === "end" ? LIT_INK : undefined }}>
        <ColumnIcon column={column} size={16} />
        {title}
      </span>
      <span className={cn("body-small min-w-0 flex-1", MUTED)}>{detail}</span>
      {column.kind !== "gap" && <span className="body-small font-medium tabular-nums">{column.kind === "step" ? co2eContributionText(column.kg, balance) : column.value}</span>}
    </div>
  );
}

interface Co2eWaterfallProps {
  balance: Co2eBalance;
  selection: Co2eSelection | null;
  onSelect: (selection: Co2eSelection | null) => void;
}

export function Co2eWaterfall({ balance, selection, onSelect }: Co2eWaterfallProps) {
  const [width, measure] = useMeasuredWidth();
  const [hovered, setHovered] = useState<string | null>(null);
  if (balance.countedLines === 0) return <NoEmissionsYet balance={balance} />;
  const model = buildChartModel(balance, { perGroup: false, breakAxis: true });
  // Rows on a phone, and whenever the columns are too close for their value labels.
  const rows = width < ROWS_BELOW_PX || !chartFits(model, width - CHART_INSET_X);
  const selectedKey = selection?.key ?? null;
  // The caption names a hovered or selected column only; at rest it stays empty.
  const active = model.columns.find((column) => column.key === (hovered ?? selectedKey)) ?? null;
  const select = (key: string) => {
    const column = model.columns.find((candidate) => candidate.key === key);
    if (!column || key === selectedKey) return onSelect(null);
    onSelect({ key, groupKey: column.kind === "step" || column.kind === "gap" ? column.groupKey : null });
  };
  const groupLabels = new Map(balance.groups.map((group) => [group.key, group.label]));
  return (
    <section ref={measure} aria-label="CO₂e balance" className={cn(PANEL, "flex min-w-0 flex-col")}>
      <div className="px-16 pt-16 pb-8">
        <NetHeadline balance={balance} size="medium" />
      </div>
      {rows ? (
        <div className="px-8 pb-12">
          <Co2eWaterfallRows
            model={model}
            groupLabels={groupLabels}
            activeKey={selectedKey}
            onSelect={select}
            renderDetail={(column) => <p className={cn("body-small", MUTED)}>{captionParts(column, balance).detail}</p>}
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
