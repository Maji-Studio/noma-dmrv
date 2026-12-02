"use client";

/**
 * The CO₂e waterfall (#1723), the website's Emissions chart in the app's
 * light theme and tokens, built like the Traceability mass waterfall: a full
 * first column (CO₂e stored), each step a small box stepping down, dotted
 * connectors carrying the level across, the value above each column, a quiet
 * axis, an icon and a label under every column, brackets grouping the steps
 * by template group, and the net column lit.
 *
 * A broken axis (see `chartAxis`) cuts the two tall columns with a white
 * break band, so the steps stay readable at their true proportions.
 *
 * The SVG only draws; each column is an HTML button over it, so hover, focus
 * and tap go through one element.
 */
import { createElement, useId } from "react";
import type { Icon } from "@phosphor-icons/react";
import {
  CarIcon,
  FlameIcon,
  FlaskIcon,
  GasCanIcon,
  PlantIcon,
  PlugIcon,
  SigmaIcon,
  SquaresFourIcon,
  StackSimpleIcon,
  TimerIcon,
  TruckIcon,
} from "@phosphor-icons/react/dist/ssr";
import { HATCH_ANGLE_DEG, HATCH_CELL, HATCH_STROKE, LIT_FILL, LIT_INK, START_FILL, START_STROKE, STEP_FILL, STEP_STROKE } from "@/components/ui/chart-tokens";
import { TOUCH_TARGET_PX } from "@/components/ui/touch-target";
import { cn } from "@/lib/utils";
import { axisFraction, levelAfter, tickLabel, type Co2eChartModel, type Co2eColumn, type IconKind } from "./co2e-chart-model";
import { isKeyboardClick } from "./co2e-parts";

const AXIS_W = 56;
const MAX_COL_W = 48;
const MAX_GROUP_GAP = 24;
const GROUP_GAP_DIVISOR = 60;
const MIN_COL_W = 16;
const COL_SHARE = 0.5;
const TOP_PAD = 32;
const LABEL_TOP = 10;
/** Icon, gap and three label lines. */
const LABEL_BLOCK_H = 78;
const BRACKET_DROP = 6;
const BRACKET_LABEL_H = 44;
const BRACKET_LABEL_GAP = 6;
const MIN_STEP_H = 2;
const GAP_MARK_H = 10;
const GAP_HATCH_STROKE_WIDTH = 1;
const DIM_OPACITY = 0.4;
const UNIT_LABEL_Y = 12;
const GRID_OVERHANG = 8;
const TICK_LABEL_GAP = 14;
const TICK_TEXT_BASELINE = 4;
const VALUE_LIFT = 10;
const STROKE_WIDTH = 1.25;
const CONNECTOR_DASH = "1 4";
const GAP_DASH = "3 3";
const ITEM_ICON_SIZE = 18;
const BREAK_FROM_BOTTOM = 18;
const BREAK_H = 6;
const BREAK_TEETH = 4;
const BREAK_TOOTH_H = 2;
const KG_PER_TONNE = 1000;

/** Value label sizes in px, as the classes below draw them, and the average glyph width as a share of the size. */
const VALUE_SIZE_TALL = 16;
const VALUE_SIZE_STEP = 12;
const VALUE_SIZE_GAP = 11;
const GLYPH_WIDTH_EM = 0.5;
const LABEL_SIDE_GAP = 4;
const GAP_LABEL_LINE_H = 12;

const isTall = (column: Pick<Co2eColumn, "kind">) => column.kind === "start" || column.kind === "end" || column.kind === "total";
const valueSize = (column: Pick<Co2eColumn, "kind">) => (column.kind === "gap" ? VALUE_SIZE_GAP : isTall(column) ? VALUE_SIZE_TALL : VALUE_SIZE_STEP);
const textPx = (text: string, size: number) => text.length * size * GLYPH_WIDTH_EM;

/** The words of a value label split in two near the middle ("Not in" / "preview"). */
function splitInTwo(text: string): [string, string] {
  const words = text.split(" ");
  if (words.length < 2) return [text, ""];
  let best = 1;
  for (let cut = 1; cut < words.length; cut += 1) {
    if (Math.abs(words.slice(0, cut).join(" ").length - words.slice(cut).join(" ").length) < Math.abs(words.slice(0, best).join(" ").length - words.slice(best).join(" ").length)) best = cut;
  }
  return [words.slice(0, best).join(" "), words.slice(best).join(" ")];
}

const PARTIAL_PREFIX = "at least ";

/** The label lines above a column at this pitch: a partial step always puts "at least" above its figure; a gap label wraps onto two lines when one would reach its neighbours. */
export function valueLines(column: Pick<Co2eColumn, "kind" | "value">, pitch: number): string[] {
  if (column.kind === "step" && column.value.startsWith(PARTIAL_PREFIX)) return [PARTIAL_PREFIX.trim(), column.value.slice(PARTIAL_PREFIX.length)];
  if (column.kind !== "gap" || textPx(column.value, VALUE_SIZE_GAP) + LABEL_SIDE_GAP <= pitch) return [column.value];
  const [first, second] = splitInTwo(column.value);
  return second ? [first, second] : [first];
}

/** Group breaks leave an extra gap between two columns; its size at this chart width. */
function groupGapFor(width: number): number {
  return Math.min(MAX_GROUP_GAP, width / GROUP_GAP_DIVISOR);
}

const startsGroup = (columns: readonly Co2eColumn[], index: number) => index > 0 && columns[index - 1].groupKey !== columns[index].groupKey;

/** Column pitch of a chart this wide: the room each column and its label has. */
function pitchFor(columns: readonly Co2eColumn[], width: number): number {
  const breaks = columns.filter((_, index) => startsGroup(columns, index)).length;
  return Math.max(0, (width - AXIS_W - breaks * groupGapFor(width)) / Math.max(1, columns.length));
}

/** True when a chart this wide keeps every value label clear of its neighbours and every column a touch target wide; otherwise draw the rows. */
export function chartFits(model: Pick<Co2eChartModel, "columns">, width: number): boolean {
  const { columns } = model;
  const pitch = pitchFor(columns, width);
  // Each column is one button as wide as its pitch: narrower than a touch target, draw the rows.
  if (pitch < TOUCH_TARGET_PX) return false;
  const labelWidth = (column: Co2eColumn) => Math.max(...valueLines(column, pitch).map((line) => textPx(line, valueSize(column))));
  return columns.every((column, index) => {
    if (index === 0) return true;
    const distance = pitch + (startsGroup(columns, index) ? groupGapFor(width) : 0);
    return (labelWidth(columns[index - 1]) + labelWidth(column)) / 2 + LABEL_SIDE_GAP <= distance;
  });
}

export const CO2E_ICONS: Record<IconKind, Icon> = {
  stored: StackSimpleIcon,
  net: PlantIcon,
  total: SigmaIcon,
  transport: TruckIcon,
  energy: PlugIcon,
  fuel: GasCanIcon,
  mass: FlaskIcon,
  distance: CarIcon,
  time: TimerIcon,
  direct: FlameIcon,
  group: SquaresFourIcon,
};

export function ColumnIcon({ column, size, className }: { column: Pick<Co2eColumn, "icon" | "kind">; size: number; className?: string }) {
  return createElement(CO2E_ICONS[column.icon], {
    size,
    className,
    "aria-hidden": true,
    style: { color: column.kind === "end" ? LIT_INK : "var(--color-text-secondary)" },
  });
}

/** Axis ticks in tonnes from 1 t, in kg below. */
export function axisUnit(model: Pick<Co2eChartModel, "axisMax">): { unit: string; scale: number } {
  return model.axisMax >= KG_PER_TONNE ? { unit: "t CO₂e", scale: KG_PER_TONNE } : { unit: "kg CO₂e", scale: 1 };
}

/** A white band with zigzag edges across a column: the axis is cut here. */
function BreakMark({ x, width, y }: { x: number; width: number; y: number }) {
  const tooth = width / BREAK_TEETH;
  const edge = (offset: number) =>
    Array.from({ length: BREAK_TEETH }, (_, index) => `L${x + tooth * (index + 0.5)} ${offset - BREAK_TOOTH_H}L${x + tooth * (index + 1)} ${offset}`).join("");
  const top = `M${x - 1} ${y}${edge(y)}`;
  const bottom = `M${x - 1} ${y + BREAK_H}${edge(y + BREAK_H)}`;
  return (
    <g>
      <rect x={x - 1} y={y - 1} width={width + 2} height={BREAK_H + 1} fill="var(--paper)" />
      <path d={top} fill="none" stroke="var(--clr-dark-purple-40)" strokeWidth={1} />
      <path d={bottom} fill="none" stroke="var(--clr-dark-purple-40)" strokeWidth={1} />
    </g>
  );
}

interface Co2eWaterfallChartProps {
  model: Co2eChartModel;
  width: number;
  plotHeight: number;
  /** False when there is no stored figure: the steps rise to the emissions total. */
  descending: boolean;
  activeKey: string | null;
  pinnedKey: string | null;
  onHover: (key: string | null) => void;
  /** `viaKeyboard` is true when Enter or Space activated the column (a click event with no pointer detail). */
  onSelect: (key: string, viaKeyboard: boolean) => void;
  ariaLabel: string;
}

export function Co2eWaterfallChart({ model, width, plotHeight, descending, activeKey, pinnedKey, onHover, onSelect, ariaLabel }: Co2eWaterfallChartProps) {
  const gapId = `co2e-gap-${useId().replace(/:/g, "")}`;
  const { columns, brackets, axisMin, axisMax, tickStep, broken } = model;
  const breaksBefore = columns.map((column, index) => index > 0 && columns[index - 1].groupKey !== column.groupKey);
  const groupGap = groupGapFor(width);
  const gapsBefore = breaksBefore.map((_, index) => breaksBefore.slice(0, index + 1).filter(Boolean).length);
  const pitch = pitchFor(columns, width);
  const colW = Math.max(MIN_COL_W, Math.min(MAX_COL_W, pitch * COL_SHARE));
  const colX = (index: number) => AXIS_W + index * pitch + gapsBefore[index] * groupGap + (pitch - colW) / 2;
  const centerX = (index: number) => colX(index) + colW / 2;

  const firstTick = Math.round(axisMin / tickStep);
  const lastTick = Math.round(axisMax / tickStep);
  const ticks = Array.from({ length: lastTick - firstTick + 1 }, (_, index) => (firstTick + index) * tickStep);
  const base = TOP_PAD + plotHeight;
  const y = (kg: number) => base - axisFraction(kg, model) * plotHeight;
  const { unit, scale: unitScale } = axisUnit(model);
  const bracketY = base + LABEL_TOP + LABEL_BLOCK_H;
  const height = bracketY + (brackets.length > 0 ? BRACKET_DROP + BRACKET_LABEL_H : 0);
  const indexOf = (key: string) => columns.findIndex((column) => column.key === key);

  return (
    <div className="relative" style={{ width, height }} role="group" aria-label={ariaLabel}>
      <svg width={width} height={height} aria-hidden className="absolute inset-0 overflow-visible">
        <defs>
          <pattern id={gapId} width={HATCH_CELL} height={HATCH_CELL} patternUnits="userSpaceOnUse" patternTransform={`rotate(${HATCH_ANGLE_DEG})`}>
            <line x1="0" y1="0" x2="0" y2={HATCH_CELL} stroke={HATCH_STROKE} strokeWidth={GAP_HATCH_STROKE_WIDTH} />
          </pattern>
        </defs>
        <text x={0} y={UNIT_LABEL_Y} className="fill-[var(--color-text-tertiary)] font-mono text-[10px]">{unit}</text>
        {ticks.map((tick) => (
          <g key={tick}>
            <line x1={AXIS_W - GRID_OVERHANG} x2={width} y1={y(tick)} y2={y(tick)} stroke={tick === axisMin ? "var(--clr-dark-purple-40)" : "var(--clr-dark-purple-10)"} strokeWidth={1} />
            <text x={AXIS_W - TICK_LABEL_GAP} y={y(tick) + TICK_TEXT_BASELINE} textAnchor="end" className="fill-[var(--color-text-tertiary)] font-mono text-[10px] tabular-nums">
              {tickLabel(tick, unitScale, tickStep)}
            </text>
          </g>
        ))}
        {columns.slice(0, -1).map((column, index) => (
          <line
            key={`link-${column.key}`}
            x1={colX(index) + colW}
            x2={colX(index + 1)}
            y1={y(levelAfter(column, descending))}
            y2={y(levelAfter(column, descending))}
            stroke="var(--clr-dark-purple-60)"
            strokeWidth={STROKE_WIDTH}
            strokeDasharray={CONNECTOR_DASH}
            strokeLinecap="round"
          />
        ))}
        {columns.map((column, index) => {
          const dim = activeKey != null && activeKey !== column.key && column.kind !== "end";
          const top = y(column.top);
          const isActive = activeKey === column.key;
          const tall = isTall(column);
          if (column.kind === "gap") {
            return (
              <g key={column.key}>
                {/* Only the mark dims: the label keeps its text colour so the comparison stays readable. */}
                <rect x={colX(index)} y={top} width={colW} height={GAP_MARK_H} fill={`url(#${gapId})`} stroke={STEP_STROKE} strokeWidth={1} strokeDasharray={GAP_DASH} opacity={dim ? DIM_OPACITY : 1} />
                <text x={centerX(index)} y={top - VALUE_LIFT} textAnchor="middle" className="text-[11px]" fill="var(--color-text-tertiary)">
                  {valueLines(column, pitch).map((line, lineIndex, all) => (
                    <tspan key={line} x={centerX(index)} dy={lineIndex === 0 ? -(all.length - 1) * GAP_LABEL_LINE_H : GAP_LABEL_LINE_H}>{line}</tspan>
                  ))}
                </text>
              </g>
            );
          }
          const h = Math.max(column.kind === "step" ? MIN_STEP_H : 1, y(column.bottom) - top);
          const fill = column.kind === "step" ? STEP_FILL : column.kind === "end" ? LIT_FILL : START_FILL;
          const stroke = column.kind === "step" ? STEP_STROKE : column.kind === "end" ? LIT_FILL : START_STROKE;
          return (
            <g key={column.key}>
              <g opacity={dim ? DIM_OPACITY : 1}>
                <rect x={colX(index)} y={top} width={colW} height={h} fill={fill} stroke={isActive && column.kind !== "end" ? "var(--clr-dark-purple-100)" : stroke} strokeWidth={STROKE_WIDTH} />
                {broken && tall && h > BREAK_FROM_BOTTOM + BREAK_H ? <BreakMark x={colX(index)} width={colW} y={base - BREAK_FROM_BOTTOM} /> : null}
              </g>
              <text
                x={centerX(index)}
                y={top - VALUE_LIFT}
                textAnchor="middle"
                className={cn("font-light tabular-nums", tall ? "text-[16px]" : "text-[12px]")}
                fill={column.kind === "end" ? LIT_INK : column.kind === "step" ? "var(--color-text-secondary)" : "var(--color-text-primary)"}
              >
                {valueLines(column, pitch).map((line, lineIndex, all) => (
                  <tspan key={line} x={centerX(index)} dy={lineIndex === 0 ? -(all.length - 1) * GAP_LABEL_LINE_H : GAP_LABEL_LINE_H}>{line}</tspan>
                ))}
              </text>
            </g>
          );
        })}
        {brackets.map((bracket) => {
          const x1 = colX(indexOf(bracket.keys[0]));
          const x2 = colX(indexOf(bracket.keys[bracket.keys.length - 1])) + colW;
          return <path key={bracket.key} d={`M${x1} ${bracketY}v${BRACKET_DROP}H${x2}v-${BRACKET_DROP}`} fill="none" stroke="var(--clr-dark-purple-20)" strokeWidth={1} />;
        })}
      </svg>

      {columns.map((column, index) => (
        <div
          key={`label-${column.key}`}
          className="pointer-events-none absolute flex flex-col items-center gap-4 text-center"
          style={{ left: centerX(index) - pitch / 2, width: pitch, top: base + LABEL_TOP }}
        >
          <ColumnIcon column={column} size={ITEM_ICON_SIZE} />
          <span
            className={cn("body-caption line-clamp-3 px-2", pinnedKey === column.key && "font-medium")}
            style={{ color: column.kind === "end" ? LIT_INK : activeKey === column.key || pinnedKey === column.key ? "var(--color-text-primary)" : "var(--color-text-secondary)" }}
          >
            {column.label}
          </span>
        </div>
      ))}

      {brackets.map((bracket) => {
        const x1 = colX(indexOf(bracket.keys[0]));
        const x2 = colX(indexOf(bracket.keys[bracket.keys.length - 1])) + colW;
        const labelW = Math.max(x2 - x1, pitch);
        return (
          <div
            key={`bracket-${bracket.key}`}
            className="pointer-events-none absolute line-clamp-2 text-center body-caption text-[var(--color-text-tertiary)]"
            style={{ left: (x1 + x2) / 2 - labelW / 2, width: labelW, top: bracketY + BRACKET_DROP + BRACKET_LABEL_GAP }}
          >
            {bracket.label}
          </div>
        );
      })}

      {columns.map((column, index) => (
        <button
          key={`hit-${column.key}`}
          type="button"
          className="absolute top-0 cursor-pointer bg-transparent outline-none focus-visible:outline-[1.5px] focus-visible:outline-[var(--color-interaction)]"
          style={{ left: centerX(index) - pitch / 2, width: pitch, height: bracketY }}
          aria-label={`${column.label}: ${column.value}`}
          aria-pressed={pinnedKey === column.key}
          onPointerEnter={(event) => {
            if (event.pointerType === "mouse") onHover(column.key);
          }}
          onPointerLeave={() => onHover(null)}
          onFocus={() => onHover(column.key)}
          onBlur={() => onHover(null)}
          onClick={(event) => onSelect(column.key, isKeyboardClick(event))}
        />
      ))}
    </div>
  );
}
