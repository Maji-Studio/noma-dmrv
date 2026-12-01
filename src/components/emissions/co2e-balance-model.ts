/**
 * Pure: a credit batch's CO₂e balance for the waterfall (#1723).
 * CO₂e stored from the batch's stored preview, less each emission line's
 * CO₂e preview at the template's fixed factor (`lineCo2eKg`,
 * `sumBatchCo2ePreview`), gives the net preview. Nothing is estimated here:
 * a line with recorded activity but no factor is named "not in preview" in
 * its group, and the net is then an upper bound ("at most"), because the
 * emissions it leaves out can only take more off.
 */
import { lineCo2eKg, sumBatchCo2ePreview } from "@/lib/certification/emission-co2e-preview";
import { formatCo2ePreview } from "@/lib/format-utils";
import type { EmissionLine } from "./emission-line-display";

const KG_PER_TONNE = 1000;
const PERCENT = 100;

/** What the batch page knows about CO₂e stored: the figure, or why there is none. */
export interface Co2eStored {
  tonnes: number | null;
  /** The existing missing-value wording when there is no figure ("Missing: ..."). */
  gap: string | null;
}

export interface Co2eLineStep {
  componentId: string;
  label: string;
  line: EmissionLine;
  /** The line's CO₂e preview, or null when the line has activity but no fixed factor (not in preview). */
  kg: number | null;
}

export interface Co2eGroupStep {
  key: string;
  label: string;
  /** Sum of the group's previewed lines. */
  kg: number;
  /** Lines with a preview, in template order. */
  lines: Co2eLineStep[];
  /** Lines with recorded activity and no preview. */
  notInPreview: Co2eLineStep[];
}

export interface Co2eBalance {
  storedKg: number | null;
  storedGap: string | null;
  groups: Co2eGroupStep[];
  emissionsKg: number;
  previewedLines: number;
  /** Lines with a total or an entry: previewed plus not in preview. */
  countedLines: number;
  notInPreviewCount: number;
  /** Stored less the previewed emissions; null without a stored figure or without any emission line. */
  netKg: number | null;
  /** True when some recorded line has no preview: the net can only be lower. */
  netIsUpperBound: boolean;
}

/** Lines that hold activity, as `sumBatchCo2ePreview` counts them. */
function counted(line: EmissionLine): boolean {
  return line.total !== null || line.entries.length > 0;
}

export function buildCo2eBalance(lines: readonly EmissionLine[], stored: Co2eStored): Co2eBalance {
  const sum = sumBatchCo2ePreview(lines);
  const groups = new Map<string, Co2eGroupStep>();
  for (const line of lines) {
    if (!counted(line)) continue;
    const kg = lineCo2eKg(line);
    const group = groups.get(line.groupKey) ?? { key: line.groupKey, label: line.groupName, kg: 0, lines: [], notInPreview: [] };
    const step: Co2eLineStep = { componentId: line.componentId, label: line.displayName, line, kg };
    if (kg === null) group.notInPreview.push(step);
    else {
      group.lines.push(step);
      group.kg += kg;
    }
    groups.set(line.groupKey, group);
  }
  const storedKg = stored.tonnes === null ? null : stored.tonnes * KG_PER_TONNE;
  return {
    storedKg,
    storedGap: storedKg === null ? stored.gap : null,
    groups: [...groups.values()],
    emissionsKg: sum.kg,
    previewedLines: sum.previewedLines,
    countedLines: sum.countedLines,
    notInPreviewCount: sum.missing.length,
    netKg: storedKg === null || sum.countedLines === 0 ? null : storedKg - sum.kg,
    netIsUpperBound: sum.missing.length > 0,
  };
}

/** "4.581 t CO₂e", "302.3 kg CO₂e": kg below 1 t, tonnes from 1 t. */
export function co2eText(kg: number): string {
  return formatCo2ePreview(kg);
}

/** The figure without its unit label: "4.278 t", "302.3 kg". */
export function co2eAmount(kg: number): string {
  return co2eText(kg).replace(" CO₂e", "");
}

/**
 * The second line under CO₂e stored in the credit batch's key numbers:
 * the net after emissions, or the emissions alone when there is no stored
 * figure. Null when no component has a preview yet (nothing to say).
 */
export function netPreviewLine(balance: Pick<Co2eBalance, "netKg" | "netIsUpperBound" | "emissionsKg" | "previewedLines">): string | null {
  if (balance.previewedLines === 0) return null;
  if (balance.netKg !== null) return `${balance.netIsUpperBound ? "at most " : ""}${co2eAmount(balance.netKg)} after emissions (preview)`;
  return `${balance.netIsUpperBound ? "at least " : ""}${co2eAmount(balance.emissionsKg)} emissions (preview)`;
}

/** The net figure with its bound: "at most 4.278 t CO₂e" when lines are left out. */
export function netText(balance: Pick<Co2eBalance, "netKg" | "netIsUpperBound">): string | null {
  if (balance.netKg === null) return null;
  return `${balance.netIsUpperBound ? "at most " : ""}${co2eText(balance.netKg)}`;
}

/** The previewed emissions with their bound: "at least 302.3 kg CO₂e" when lines are left out. */
export function emissionsText(balance: Pick<Co2eBalance, "emissionsKg" | "netIsUpperBound">): string {
  return `${balance.netIsUpperBound ? "at least " : ""}${co2eText(balance.emissionsKg)}`;
}

/** Share of CO₂e stored the emissions take, as a whole percent ("7%"), or "<1%". */
export function shareOfStored(kg: number, storedKg: number | null): string | null {
  if (storedKg === null || storedKg <= 0) return null;
  const percent = (kg / storedKg) * PERCENT;
  if (percent > 0 && percent < 1) return "<1%";
  return `${Math.round(percent)}%`;
}

/** "9 components": the Emissions tab calls a line a component. */
export function componentCountText(count: number): string {
  return `${count} ${count === 1 ? "component" : "components"}`;
}

/** One sentence under the net figure: how it is made, in the batch's own numbers. */
export function balanceSentence(balance: Co2eBalance): string {
  const missing = balance.notInPreviewCount
    ? ` ${balance.notInPreviewCount === 1 ? "One component has" : `${balance.notInPreviewCount} components have`} no preview, so the net can only be lower.`
    : "";
  if (balance.countedLines === 0) return "No emissions recorded yet.";
  if (balance.storedKg === null) return `${componentCountText(balance.previewedLines)} with a preview.${missing}`;
  return `${co2eText(balance.storedKg)} stored, less ${co2eText(balance.emissionsKg)} from ${componentCountText(balance.previewedLines)}.${missing}`;
}
