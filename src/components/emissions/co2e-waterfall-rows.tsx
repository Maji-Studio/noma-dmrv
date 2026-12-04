"use client";

/**
 * Phone: the CO₂e waterfall as readable rows (#1723), the website's phone
 * layout. Each row is one 44px button with the column's icon, name and value
 * over a track that draws its part of the axis: CO₂e stored full, each step a
 * piece stepping back, the net lit. On a broken axis the tall bars carry a
 * cut near their start, as the columns do. Steps sit under their group.
 */
import type { ReactNode } from "react";
import { LIT_FILL, LIT_INK, START_FILL, START_STROKE, STEP_FILL, STEP_STROKE } from "@/components/ui/chart-tokens";
import { cn } from "@/lib/utils";
import { axisFraction, type Co2eChartModel, type Co2eColumn } from "./co2e-chart-model";
import { isKeyboardClick } from "./co2e-parts";
import { ColumnIcon } from "./co2e-waterfall-chart";

const MIN_BAR_PCT = 0.6;
const BREAK_AT_PCT = 3;
const PERCENT = 100;

function barStyle(column: Co2eColumn, model: Co2eChartModel) {
  const pct = (kg: number) => axisFraction(kg, model) * PERCENT;
  const left = pct(column.bottom);
  const width = Math.max(MIN_BAR_PCT, pct(column.top) - left);
  const common = { left: `${left}%`, width: `${width}%` };
  if (column.kind === "step") return { ...common, background: STEP_FILL, border: `1px solid ${STEP_STROKE}` };
  if (column.kind === "end") return { ...common, background: LIT_FILL };
  return { ...common, background: START_FILL, border: `1px solid ${START_STROKE}` };
}

interface Co2eWaterfallRowsProps {
  model: Co2eChartModel;
  groupLabels: ReadonlyMap<string, string>;
  activeKey: string | null;
  onSelect: (key: string, viaKeyboard: boolean) => void;
  renderDetail?: (column: Co2eColumn) => ReactNode;
  ariaLabel: string;
}

export function Co2eWaterfallRows({ model, groupLabels, activeKey, onSelect, renderDetail, ariaLabel }: Co2eWaterfallRowsProps) {
  const rows: ReactNode[] = [];
  let lastGroup: string | null = null;
  for (const column of model.columns) {
    if (column.groupKey && column.groupKey !== lastGroup && groupLabels.size) {
      rows.push(
        <li key={`group-${column.groupKey}`} className="pb-2 pt-16 body-caption text-[var(--color-text-tertiary)]">
          {groupLabels.get(column.groupKey)}
        </li>,
      );
    }
    lastGroup = column.groupKey;
    const active = activeKey === column.key;
    const lit = column.kind === "end";
    const tall = column.kind === "start" || column.kind === "end" || column.kind === "total";
    rows.push(
      <li key={column.key} className={active ? "bg-[var(--sea)]" : undefined}>
        <button
          type="button"
          className={cn("grid min-h-44 w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-8 gap-y-6 px-8 py-10 text-left", !active && "hover:bg-[var(--clr-dark-purple-1)]")}
          aria-pressed={active}
          aria-label={`${column.label}: ${column.value}`}
          onClick={(event) => onSelect(column.key, isKeyboardClick(event))}
        >
          <span className="body-small flex min-w-0 items-center gap-8" style={{ color: lit ? LIT_INK : "var(--color-text-primary)" }}>
            <ColumnIcon column={column} size={18} className="shrink-0" />
            <span className="truncate">{column.label}</span>
          </span>
          <span
            className={cn("body-small whitespace-nowrap tabular-nums", column.kind === "gap" && "text-[var(--color-text-tertiary)]")}
            style={column.kind === "gap" ? undefined : { color: lit ? LIT_INK : column.kind === "step" ? "var(--color-text-secondary)" : "var(--color-text-primary)" }}
          >
            {column.value}
          </span>
          <span className="relative col-span-2 h-8" aria-hidden>
            {column.kind === "gap" ? null : <span className="absolute inset-y-0 box-border" style={barStyle(column, model)} />}
            {model.broken && tall ? <span className="absolute -inset-y-2 w-[3px] bg-[var(--paper)]" style={{ left: `${BREAK_AT_PCT}%` }} /> : null}
          </span>
        </button>
        {active && renderDetail ? <div className="px-8 pb-12 pt-4">{renderDetail(column)}</div> : null}
      </li>,
    );
  }
  return <ol className="flex flex-col" aria-label={ariaLabel}>{rows}</ol>;
}
