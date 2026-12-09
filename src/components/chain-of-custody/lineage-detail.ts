/**
 * One detail entry of a Traceability record (Flow sheet, Map panel, stage
 * list, map popup). An entry carries its facts: a label, a role where a
 * consumer must find it, and either plain text or typed figures. Consumers
 * read the figures and roles; `detailText` turns an entry into display text at
 * the edge, so no consumer parses a string or matches a label.
 */
import { formatRecordedMass, formatWetDryMass, isRecordedMass } from "@/lib/mass-moisture";
import { dryLabel, formatKg, formatMovedMass, movedSides, wetLabel, type EdgeMassBasis } from "./chain-edge-mass";

/** Entries a consumer must find; every other entry is shown in order and nothing more. */
export type LineageDetailRole =
  /** A reactor's or bin's code (the sheet shows a bin's code under its name). */
  | "code"
  /** An intake's lead figure: what every run on the graph drew from it, wet. */
  | "intakeDrawn"
  /** An intake's dry mass: the entry "intakeDrawn" sits before. */
  | "intakeDry"
  /** A bin's own stock row: the sheet shows it as the stock block. */
  | "binStock"
  /** What a bin moved for the lineage: put in, applied, drawn or shipped. */
  | "binFlow";

/**
 * How figures read as text:
 * - `moved`: "Wet: X · Dry: Y", an unknown side reads "Not recorded".
 * - `stock`: the same pair, in the stock formatting of `formatWetDryMass`.
 * - `known`: the pair when both sides are known, else the known side alone, named.
 * - `wet`: "Wet: X" alone (the feedstock lane records no dry).
 * - `kg`: the wet figure alone, bare ("5,000 kg").
 */
export type LineageFigureForm = "moved" | "stock" | "known" | "wet" | "kg";

export interface LineageFigures {
  wetKg: number | null;
  dryKg: number | null;
  form: LineageFigureForm;
}

/**
 * What lets the record sheet compare an entry's figures with its links as
 * numbers when it says a fact once. Only entries that carry one are hidden
 * as restated: an entry that merely looks like a wet and dry pair does not.
 */
export interface LineageComparison {
  basis: EdgeMassBasis;
  /** A bin's flow entry: which of its links it totals (came in, went out). */
  side?: "from" | "to";
}

/** The figures behind a comparable entry. */
export interface RowMass {
  wetKg: number | null;
  dryKg: number | null;
  basis: EdgeMassBasis;
  side?: "from" | "to";
}

interface LineageDetailBase {
  label: string;
  role?: LineageDetailRole;
}

export interface LineageTextDetail extends LineageDetailBase {
  text: string;
}

export interface LineageFiguresDetail extends LineageDetailBase {
  figures: LineageFigures;
  comparison?: LineageComparison;
}

export type LineageDetail = LineageTextDetail | LineageFiguresDetail;

const hasFigures = (detail: LineageDetail): detail is LineageFiguresDetail => "figures" in detail;

/** A wet and dry pair: each side as displayed, and whether the dry side holds a recorded figure. */
export interface DetailPair {
  wet: string;
  dry: string;
  dryRecorded: boolean;
}

/** Whether the figures read as a wet and dry pair. */
function isPair({ wetKg, dryKg, form }: LineageFigures): boolean {
  return form === "moved" || form === "stock" || (form === "known" && wetKg != null && dryKg != null);
}

/** The two sides of a wet and dry pair, each as displayed; null when the figures do not read as a pair. */
function pairOf(figures: LineageFigures): DetailPair | null {
  if (!isPair(figures)) return null;
  const { wetKg, dryKg, form } = figures;
  const sides = form === "stock" ? { wet: formatRecordedMass(wetKg), dry: formatRecordedMass(dryKg) } : movedSides({ wetKg, dryKg });
  return { ...sides, dryRecorded: isRecordedMass(dryKg) };
}

/** Figures as display text; null when there is nothing to show (a row is then left out). */
export function figuresText(figures: LineageFigures): string | null {
  if (isPair(figures)) return figures.form === "stock" ? formatWetDryMass(figures) : formatMovedMass(figures);
  if (figures.form === "kg") return formatKg(figures.wetKg);
  if (figures.form === "wet") return wetLabel(figures.wetKg);
  return figures.wetKg == null ? dryLabel(figures.dryKg) : wetLabel(figures.wetKg);
}

/** An entry of figures, or null when they show nothing. */
export function figuresDetail(
  label: string,
  figures: LineageFigures,
  extra: { role?: LineageDetailRole; comparison?: LineageComparison } = {},
): LineageFiguresDetail | null {
  if (!figuresText(figures)) return null;
  return { label, ...extra, figures };
}

/** The entry's display text: the one formatter every surface goes through. */
export function detailText(detail: LineageDetail): string {
  // `figuresDetail` only builds entries that show something.
  return hasFigures(detail) ? figuresText(detail.figures) ?? "" : detail.text;
}

/** The entry's wet and dry sides when it is a pair (the first one leads a record); null otherwise. */
export function detailPair(detail: LineageDetail): DetailPair | null {
  return hasFigures(detail) ? pairOf(detail.figures) : null;
}

/** The comparable figures behind an entry; null when it carries none. */
export function rowMass(detail: LineageDetail): RowMass | null {
  if (!hasFigures(detail) || !detail.comparison) return null;
  const { wetKg, dryKg } = detail.figures;
  const { basis, side } = detail.comparison;
  return { wetKg, dryKg, basis, ...(side ? { side } : {}) };
}
