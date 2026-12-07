/**
 * Pure: turns a CO₂e balance into the columns of a waterfall (#1723), one
 * step per emission line or one per template group, and picks the axis.
 *
 * Scale: emissions are often a few percent of the carbon stored, so a chart
 * drawn from zero turns every step into a hairline. `brokenAxis` starts the
 * axis below the net instead and marks the cut on the two tall columns; every
 * figure keeps its true value and the steps keep their true proportions.
 */
import type { Co2eBalance, Co2eLineStep } from "./co2e-balance-model";
import { co2eAmount, co2eContributionText, groupIsPartial, NOT_IN_PREVIEW_LABEL, notInPreviewReason, shareOfStored, stepNote } from "./co2e-balance-model";
import { lineActivityText } from "./emission-line-display";

export type Co2eColumnKind = "start" | "step" | "gap" | "end" | "total";

export interface Co2eColumn {
  key: string;
  kind: Co2eColumnKind;
  label: string;
  /** Group the step belongs to (its bracket); start and end have none. */
  groupKey: string | null;
  kg: number;
  top: number;
  bottom: number;
  /** The figure drawn above the column. */
  value: string;
  /** Line steps carry their line; group steps carry every line of the group. */
  lines: Co2eLineStep[];
  /** The factor's input kind, for the column icon. */
  icon: IconKind;
  /** The amount is a floor: a step or group with records that have no reading. */
  incomplete: boolean;
}

export type IconKind = "stored" | "net" | "total" | "transport" | "energy" | "fuel" | "mass" | "distance" | "time" | "direct" | "group";

export interface Co2eBracket { key: string; label: string; keys: string[] }

export interface Co2eChartModel {
  columns: Co2eColumn[];
  brackets: Co2eBracket[];
  axisMin: number;
  axisMax: number;
  tickStep: number;
  /** True when the axis cuts off the range below its positive minimum. */
  broken: boolean;
}

/** Why the net can only be lower, in the words of the reason lines: components without figures, delivery trips the preview cannot place, or both. */
function netLowerCause(balance: Co2eBalance): string {
  if (!balance.netIsUpperBound) return "";
  const components = balance.notInPreviewCount > 0 || balance.incompleteCount > 0 || balance.blankCount > 0;
  const trips = balance.displacedTripGaps.length > 0 || balance.unownedTrips.missingVehicle > 0 || balance.unownedTrips.unmappedType > 0;
  const causes = [components && "components are still missing figures", trips && "delivery trips are not in the preview"].filter(Boolean);
  return `. Some ${causes.join(" and some ")}, so the net can only be lower`;
}

/** Detail for the selected column, shared by the chart and the rows. */
export function co2eCaptionDetail(column: Co2eColumn, balance: Co2eBalance): string {
  if (column.kind === "start") return "Carbon stored in the biochar this credit batch applied, before emissions.";
  if (column.kind === "end") return `CO₂e stored less the previewed emissions${netLowerCause(balance)}.`;
  if (column.kind === "total") return "Every previewed component added up.";

  const [step] = column.lines;
  const group = balance.groups.find((candidate) => candidate.key === column.groupKey)?.label;
  const activity = step ? lineActivityText(step.line) : null;
  const share = column.kind === "step" ? shareOfStored(column.kg, balance.storedKg) : null;
  const reason = column.kind === "gap" && step ? notInPreviewReason(step.line) : null;
  const note = column.kind === "step" && step ? stepNote(step) : null;
  return [group && `${group}.`, activity && `${activity}.`, share && `${share} of CO₂e stored.`, note, reason]
    .filter(Boolean).join(" ");
}

/** The selected column's amount: signed; a partial step reads like any other. */
export function co2eColumnAmount(column: Co2eColumn, balance: Co2eBalance, { short = false }: { short?: boolean } = {}): string {
  return co2eContributionText(column.kg, balance, { short });
}

/** Position along the visible axis, clamped below the cut. */
export function axisFraction(kg: number, { axisMin, axisMax }: Pick<Co2eChartModel, "axisMin" | "axisMax">): number {
  return (Math.max(kg, axisMin) - axisMin) / (axisMax - axisMin || 1);
}

/** Below the net, the axis keeps this share of the emissions range so the net still reads as a column. */
const NET_HEADROOM = 0.6;
const TICK_TARGET = 4;

export function niceStep(range: number, target = TICK_TARGET): number {
  if (range <= 0) return 1;
  const raw = range / target;
  const power = 10 ** Math.floor(Math.log10(raw));
  const unit = raw / power;
  const factor = unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 5 ? 5 : 10;
  return factor * power;
}

export function tickLabel(kg: number, scale: number, stepKg: number): string {
  const maximumFractionDigits = Math.max(0, -Math.floor(Math.log10(stepKg / scale)));
  return (kg / scale).toLocaleString(undefined, { maximumFractionDigits });
}

function iconOf(step: Co2eLineStep): IconKind {
  const kind = step.line.co2eFactor?.inputKind;
  switch (kind) {
    case "mass_distance": return "transport";
    case "energy": return "energy";
    case "volume": return "fuel";
    case "mass": return "mass";
    case "distance": return "distance";
    case "time": return "time";
    default: return "direct";
  }
}

/** A column's figure: the axis names CO₂e, so the column says "124.2 kg". */
export const shortCo2e = co2eAmount;

/** One step per previewed line (bracketed by group), a gap marker per line not in preview. */
export function lineColumns(balance: Co2eBalance): Co2eColumn[] {
  const descending = balance.storedKg !== null;
  let level = balance.storedKg ?? 0;
  const columns: Co2eColumn[] = [];
  if (balance.storedKg !== null) {
    columns.push({ key: "stored", kind: "start", label: "CO₂e stored", groupKey: null, kg: balance.storedKg, top: balance.storedKg, bottom: 0, value: shortCo2e(balance.storedKg), lines: [], icon: "stored", incomplete: false });
  }
  for (const group of balance.groups) {
    for (const step of group.lines) {
      const [top, bottom] = descending ? [level, level - (step.kg ?? 0)] : [level + (step.kg ?? 0), level];
      columns.push({ key: step.componentId, kind: "step", label: step.label, groupKey: group.key, kg: step.kg ?? 0, top, bottom, value: co2eContributionText(step.kg ?? 0, balance, { short: true }), lines: [step], icon: iconOf(step), incomplete: step.incomplete });
      level = descending ? bottom : top;
    }
    for (const step of group.notInPreview) {
      columns.push({ key: step.componentId, kind: "gap", label: step.label, groupKey: group.key, kg: 0, top: level, bottom: level, value: NOT_IN_PREVIEW_LABEL, lines: [step], icon: iconOf(step), incomplete: false });
    }
  }
  return closeColumns(balance, columns);
}

/** One step per template group: the compact chart. */
export function groupColumns(balance: Co2eBalance): Co2eColumn[] {
  const descending = balance.storedKg !== null;
  let level = balance.storedKg ?? 0;
  const columns: Co2eColumn[] = [];
  if (balance.storedKg !== null) {
    columns.push({ key: "stored", kind: "start", label: "CO₂e stored", groupKey: null, kg: balance.storedKg, top: balance.storedKg, bottom: 0, value: shortCo2e(balance.storedKg), lines: [], icon: "stored", incomplete: false });
  }
  for (const group of balance.groups) {
    const [top, bottom] = descending ? [level, level - group.kg] : [level + group.kg, level];
    const all = [...group.lines, ...group.notInPreview];
    const kind = group.lines.length ? "step" : "gap";
    const partial = groupIsPartial(group);
    const value = kind === "gap" ? NOT_IN_PREVIEW_LABEL : co2eContributionText(group.kg, balance, { short: true });
    columns.push({ key: `group:${group.key}`, kind, label: group.label, groupKey: group.key, kg: group.kg, top, bottom, value, lines: all, icon: "group", incomplete: partial });
    level = descending ? bottom : top;
  }
  return closeColumns(balance, columns);
}

function closeColumns(balance: Co2eBalance, columns: Co2eColumn[]): Co2eColumn[] {
  if (balance.netKg !== null) {
    columns.push({ key: "net", kind: "end", label: "Net removal (preview)", groupKey: null, kg: balance.netKg, top: Math.max(0, balance.netKg), bottom: Math.min(0, balance.netKg), value: shortCo2e(balance.netKg), lines: [], icon: "net", incomplete: false });
  } else if (balance.storedKg === null && balance.hasPreview) {
    columns.push({ key: "total", kind: "total", label: "Emissions (preview)", groupKey: null, kg: balance.emissionsKg, top: balance.emissionsKg, bottom: 0, value: shortCo2e(balance.emissionsKg), lines: [], icon: "total", incomplete: false });
  }
  return columns;
}

export function bracketsOf(columns: readonly Co2eColumn[], balance: Co2eBalance): Co2eBracket[] {
  const brackets: Co2eBracket[] = [];
  for (const column of columns) {
    if (!column.groupKey) continue;
    const last = brackets[brackets.length - 1];
    if (last && last.key === column.groupKey) last.keys.push(column.key);
    else brackets.push({ key: column.groupKey, label: balance.groups.find((group) => group.key === column.groupKey)?.label ?? "", keys: [column.key] });
  }
  return brackets;
}

/** Align the visible range to ticks, with an optional break below a positive net. */
export function chartAxis(columns: readonly Co2eColumn[], { breakAxis }: { breakAxis: boolean }): Pick<Co2eChartModel, "axisMin" | "axisMax" | "tickStep" | "broken"> {
  const max = Math.max(1, ...columns.map((column) => column.top));
  const lowestLevel = Math.min(...columns.filter((column) => column.kind !== "start").map((column) => (column.kind === "end" ? column.top : column.bottom)), max);
  const range = max - lowestLevel;
  if (!breakAxis || range <= 0 || lowestLevel <= 0) {
    const min = Math.min(0, ...columns.map((column) => column.bottom));
    const tickStep = niceStep(max - min);
    return { axisMin: Math.floor(min / tickStep) * tickStep, axisMax: Math.ceil(max / tickStep) * tickStep, tickStep, broken: false };
  }
  const floor = lowestLevel - range * NET_HEADROOM;
  const tickStep = niceStep(max - floor);
  const axisMin = Math.max(0, Math.floor(floor / tickStep) * tickStep);
  return { axisMin, axisMax: Math.ceil(max / tickStep) * tickStep, tickStep, broken: axisMin > 0 };
}

export function buildChartModel(balance: Co2eBalance, { perGroup, breakAxis }: { perGroup: boolean; breakAxis: boolean }): Co2eChartModel {
  const columns = perGroup ? groupColumns(balance) : lineColumns(balance);
  return { columns, brackets: perGroup ? [] : bracketsOf(columns, balance), ...chartAxis(columns, { breakAxis }) };
}

/** Level carried to the next column: a falling step's bottom, a rising step's top. */
export function levelAfter(column: Co2eColumn, descending: boolean): number {
  if (column.kind === "step") return descending ? column.bottom : column.top;
  if (column.kind === "gap") return column.top;
  return column.top;
}
