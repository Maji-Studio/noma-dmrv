"use client";

/**
 * Parts of the Flow record sheet: the key figure (wet, then dry), a bin's
 * stock now, and the "Came from" / "Went to" rows with the mass each link
 * moved. A row moves the focus and the sheet to that record.
 */
import { CaretRightIcon } from "@phosphor-icons/react/dist/ssr";
import { useState } from "react";
import type { ChainStorageBinLineage } from "@/data-access/chain-of-custody";
import { DRY_BIOCHAR_LABEL } from "@/components/biochar-products/product-composition-components";
import { formatWetEstimate } from "@/components/storage-locations/stock-preview-shared";
import { ExplanationInfo } from "@/components/ui/explanation-info";
import { TextAction } from "@/components/ui/text-action";
import { isMissingValueCopy } from "@/lib/copy-utils";
import { formatMassKg } from "@/lib/format-utils";
import { ESTIMATED_WET_LABEL, WET_STOCK_DEFINITION } from "@/lib/output-stock/labels";
import { cn } from "@/lib/utils";
import { LINEAGE_NODE_STYLES } from "./chain-constants";
import type { ChainNodeData } from "./chain-node";
import { isBinKind, linkFigure, type KeyFigure, type RecordLink } from "./chain-record-links";
import { ROW_FOCUS_CLASS } from "./map/trace-tile";

/** Rows shown per neighbour list before "Show all N". */
const ROW_LIMIT = 3;
const TILE_SIZE = 24;
const TILE_ICON_SIZE = 14;
const CARET_SIZE = 14;

export const STOCK_NOW_TITLE = "Stock now";
export const STOCK_NOW_HINT =
  "What the bin holds today. This lineage passed through it earlier, so this is not what it held then.";
/**
 * A stock figure the planner could not balance (`readOutputStocksForTrace`):
 * the reason, in the figure's place, as docs/ux-writing.md asks for a value
 * the app derives and could not.
 */
export const STOCK_UNREADABLE = "Could not be read";
/** An Uncarbonized bin's material never counts as biochar (GLOSSARY "Uncarbonized bin"). */
const UNCARBONIZED_DRY_LABEL = "Dry mass";
const INFERRED_TITLE = "Worked out from the bin";
const INFERRED_HINT =
  "The feedstock bin's draw method decides how much each intake gave the run, so these links are worked out, not recorded.";
/** Marks a worked-out row when the section also lists recorded ones (the reactor). */
const INFERRED_ROW_MARK = "Worked out";
const MIXED_INFERRED_HINT =
  `Rows marked ${INFERRED_ROW_MARK}: the feedstock bin's draw method decides how much each intake gave the run, so those links are worked out, not recorded. The others are recorded.`;

function figureClass(value: string) {
  return isMissingValueCopy(value) || value === STOCK_UNREADABLE
    ? "body-small font-normal text-[var(--color-text-tertiary)]"
    : "font-mono tabular-nums text-[length:var(--text-body-large)] leading-[var(--text-body-large--line-height)] font-semibold text-[var(--color-text-primary)]";
}

function FigureCell({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <dt className="body-caption text-[var(--color-text-secondary)]">{label}</dt>
      <dd className={cn("m-0 whitespace-nowrap", figureClass(value))} data-empty={isMissingValueCopy(value) || value === STOCK_UNREADABLE || undefined}>
        {value}
      </dd>
    </div>
  );
}

/** A lone figure whose label already names its wet basis ("Wet drawn into runs") needs no "Wet" cell label. */
const NAMES_WET = /\bwet\b/i;

/** The record's lead figure: wet, then dry, as the KPI cards show a pair. */
export function KeyFigureBlock({ figure }: { figure: KeyFigure }) {
  if (figure.dry == null && NAMES_WET.test(figure.label)) {
    return (
      <div className="flex flex-col gap-8">
        <p className="body-small text-[var(--color-text-secondary)]">{figure.label}</p>
        <p className={cn("m-0 whitespace-nowrap", figureClass(figure.wet))}>{figure.wet}</p>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-8">
      <p className="body-small text-[var(--color-text-secondary)]">{figure.label}</p>
      <dl className={cn("grid gap-12", figure.dry == null ? "grid-cols-1" : "grid-cols-2")}>
        <FigureCell label="Wet" value={figure.wet} />
        {figure.dry == null ? null : <FigureCell label="Dry" value={figure.dry} />}
      </dl>
    </div>
  );
}

/**
 * A bin's stock today, labelled as now: wet first, then for an output bin its
 * dry biochar ("Dry mass" in an Uncarbonized bin, whose material is never
 * biochar). An output bin's wet stock is an estimate, labelled and explained
 * in the words the Storage bins sheet uses, in whole kg. A known dry figure
 * with no wet estimate (a layer never measured) stands alone, as on the
 * Storage bins sheet; "Could not be read" only when the stock itself is
 * unresolved (an output bin's dry, a feedstock bin's wet).
 */
export function StockNowBlock({ bin }: { bin: ChainStorageBinLineage }) {
  const feedstock = bin.binType === "feedstock_bin";
  const unresolved = feedstock ? bin.currentWetMassKg == null : bin.currentDryMassKg == null;
  const wet = bin.currentWetMassKg == null
    ? null
    : feedstock ? formatMassKg(bin.currentWetMassKg) : `${formatWetEstimate(bin.currentWetMassKg)} kg`;
  const dry = feedstock || bin.currentDryMassKg == null ? null : formatMassKg(bin.currentDryMassKg);
  return (
    <div className="flex flex-col gap-8">
      <p className="body-small flex items-center gap-4 text-[var(--color-text-secondary)]">
        {STOCK_NOW_TITLE}
        <ExplanationInfo title={STOCK_NOW_TITLE} hint={feedstock ? STOCK_NOW_HINT : `${STOCK_NOW_HINT} ${WET_STOCK_DEFINITION}`} />
      </p>
      {unresolved ? (
        // One failed balance read, said once.
        <p className={cn("m-0", figureClass(STOCK_UNREADABLE))} data-empty>{STOCK_UNREADABLE}</p>
      ) : (
        <dl className={cn("grid gap-12", wet != null && dry != null ? "grid-cols-2" : "grid-cols-1")}>
          {wet == null ? null : <FigureCell label={feedstock ? "Wet" : ESTIMATED_WET_LABEL} value={wet} />}
          {dry == null ? null : <FigureCell label={bin.uncarbonized ? UNCARBONIZED_DRY_LABEL : DRY_BIOCHAR_LABEL} value={dry} />}
        </dl>
      )}
    </div>
  );
}

/** The kind's mark: a solid record square, or the open circle a bin is on the chart. */
export function KindTile({ data }: { data: ChainNodeData }) {
  const KindIcon = data.icon;
  if (isBinKind(data.kind)) {
    return (
      <span
        className="grid shrink-0 place-items-center rounded-full bg-[var(--paper)]"
        style={{ width: TILE_SIZE, height: TILE_SIZE, border: `1.5px solid ${data.accent}` }}
        aria-hidden
      >
        <KindIcon size={TILE_ICON_SIZE} weight="bold" color={data.accentInk} />
      </span>
    );
  }
  return (
    <span className="grid shrink-0 place-items-center" style={{ width: TILE_SIZE, height: TILE_SIZE, background: data.accent }} aria-hidden>
      <KindIcon size={TILE_ICON_SIZE} weight="bold" color="var(--paper)" />
    </span>
  );
}

/** "Came from" or "Went to": one line per neighbour, the first three, then "Show all N". */
export function LinkRows({
  title,
  recordKind,
  links,
  direction,
  quiet,
  onOpenNode,
}: {
  title: string;
  recordKind: ChainNodeData["kind"];
  links: RecordLink[];
  direction: "from" | "to";
  /** Rows whose figure a summary above already states (`restatedLinkIds`): link only. */
  quiet?: ReadonlySet<string>;
  onOpenNode: (nodeId: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  if (links.length === 0) return null;
  const shown = expanded ? links : links.slice(0, ROW_LIMIT);
  const inferred = links.some((link) => link.inferred);
  // With recorded rows beside them, the worked-out rows say so themselves.
  const mixed = inferred && links.some((link) => !link.inferred);
  return (
    <section className="flex flex-col gap-8" aria-label={title}>
      <h3 className="body-lead flex items-center gap-6 font-medium text-[var(--color-text-primary)]">
        {title}
        {inferred ? <ExplanationInfo title={INFERRED_TITLE} hint={mixed ? MIXED_INFERRED_HINT : INFERRED_HINT} /> : null}
      </h3>
      <ul className="flex flex-col border-y border-[var(--clr-dark-purple-10)]">
        {shown.map((link) => {
          const mass = quiet?.has(link.nodeId) ? null : linkFigure(recordKind, link, direction);
          const figure = mixed && link.inferred ? [INFERRED_ROW_MARK, mass].filter(Boolean).join(" · ") : mass;
          return (
            <li key={link.edgeId ?? link.nodeId} className="border-t border-[var(--clr-dark-purple-10)] first:border-t-0">
              <button
                type="button"
                onClick={() => onOpenNode(link.nodeId)}
                className={cn(
                  "grid min-h-44 w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-12 gap-y-2 py-8 text-left hover:bg-[var(--clr-dark-purple-1)]",
                  ROW_FOCUS_CLASS,
                )}
              >
                <span className="row-span-2">
                  <KindTile data={link.data} />
                </span>
                <span className="flex min-w-0 items-baseline gap-8">
                  <span className="body-small truncate font-medium text-[var(--color-text-primary)]">{[link.data.shortCode, link.orderCode].filter(Boolean).join(" · ")}</span>
                  <span className="body-caption shrink-0 text-[var(--color-text-tertiary)]">{LINEAGE_NODE_STYLES[link.data.kind].label}</span>
                </span>
                <CaretRightIcon size={CARET_SIZE} className="row-span-2 text-[var(--color-text-tertiary)]" aria-hidden />
                {figure ? (
                  <span className="body-caption col-start-2 tabular-nums text-[var(--color-text-secondary)]">{figure}</span>
                ) : null}
              </button>
            </li>
          );
        })}
      </ul>
      {links.length > ROW_LIMIT ? (
        <TextAction onClick={() => setExpanded((on) => !on)}>
          {expanded ? "Show fewer" : `Show all ${links.length}`}
        </TextAction>
      ) : null}
    </section>
  );
}
