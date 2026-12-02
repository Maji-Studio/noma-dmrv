"use client";

/**
 * Parts of the Flow record sheet: the key figure (wet, then dry), a bin's
 * stock now, and the "Came from" / "Went to" rows with the mass each link
 * moved. A row moves the focus and the sheet to that record.
 */
import { CaretRightIcon } from "@phosphor-icons/react/dist/ssr";
import { useState } from "react";
import type { ChainStorageBinLineage } from "@/data-access/chain-of-custody";
import { ExplanationInfo } from "@/components/ui/explanation-info";
import { MassPair } from "@/components/ui/mass-pair";
import { TextAction } from "@/components/ui/text-action";
import { isMissingValueCopy } from "@/lib/copy-utils";
import { formatMassKg } from "@/lib/format-utils";
import { cn } from "@/lib/utils";
import { LINEAGE_NODE_STYLES } from "./chain-constants";
import type { ChainNodeData } from "./chain-node";
import { isBinKind, linkFigure, type KeyFigure, type RecordLink } from "./chain-record-links";

/** Rows shown per neighbour list before "Show all N". */
const ROW_LIMIT = 3;
const TILE_SIZE = 24;
const TILE_ICON_SIZE = 14;
const CARET_SIZE = 14;

export const STOCK_NOW_TITLE = "Stock now";
export const STOCK_NOW_HINT =
  "What the bin holds today. This lineage passed through it earlier, so this is not what it held then.";
const INFERRED_TITLE = "Worked out from the bin";
const INFERRED_HINT =
  "Which intakes a run drew follows from the feedstock bin's draw order, so these links are worked out, not recorded.";

function figureClass(value: string) {
  return isMissingValueCopy(value)
    ? "body-small font-normal text-[var(--color-text-tertiary)]"
    : "font-mono tabular-nums text-[length:var(--text-body-large)] leading-[var(--text-body-large--line-height)] font-semibold text-[var(--color-text-primary)]";
}

function FigureCell({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <dt className="body-caption text-[var(--color-text-secondary)]">{label}</dt>
      <dd className={cn("m-0 whitespace-nowrap", figureClass(value))} data-empty={isMissingValueCopy(value) || undefined}>
        {value}
      </dd>
    </div>
  );
}

/** The record's lead figure: wet, then dry, as the KPI cards show a pair. */
export function KeyFigureBlock({ figure }: { figure: KeyFigure }) {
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
 * A bin's stock today, labelled as now: wet first, dry biochar for output
 * bins. A figure that cannot be read takes the shared missing-value token.
 */
export function StockNowBlock({ bin }: { bin: ChainStorageBinLineage }) {
  return (
    <div className="flex flex-col gap-8">
      <p className="body-small flex items-center gap-4 text-[var(--color-text-secondary)]">
        {STOCK_NOW_TITLE}
        <ExplanationInfo title={STOCK_NOW_TITLE} hint={STOCK_NOW_HINT} />
      </p>
      {bin.binType === "feedstock_bin" ? (
        <dl className="grid grid-cols-1">
          <FigureCell label="Wet" value={formatMassKg(bin.currentWetMassKg)} />
        </dl>
      ) : (
        <MassPair wetKg={bin.currentWetMassKg} dryKg={bin.currentDryMassKg} wetLabel="Wet" dryLabel="Dry biochar" />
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
  onOpenNode,
}: {
  title: string;
  recordKind: ChainNodeData["kind"];
  links: RecordLink[];
  direction: "from" | "to";
  onOpenNode: (nodeId: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  if (links.length === 0) return null;
  const shown = expanded ? links : links.slice(0, ROW_LIMIT);
  const inferred = links.some((link) => link.inferred);
  return (
    <section className="flex flex-col gap-8" aria-label={title}>
      <h3 className="body-lead flex items-center gap-6 font-medium text-[var(--color-text-primary)]">
        {title}
        {inferred ? <ExplanationInfo title={INFERRED_TITLE} hint={INFERRED_HINT} /> : null}
      </h3>
      <ul className="flex flex-col border-y border-[var(--clr-dark-purple-10)]">
        {shown.map((link) => {
          const figure = linkFigure(recordKind, link, direction);
          return (
            <li key={link.nodeId} className="border-t border-[var(--clr-dark-purple-10)] first:border-t-0">
              <button
                type="button"
                onClick={() => onOpenNode(link.nodeId)}
                className="grid min-h-44 w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-12 gap-y-2 py-8 text-left hover:bg-[var(--clr-dark-purple-1)]"
              >
                <span className="row-span-2">
                  <KindTile data={link.data} />
                </span>
                <span className="flex min-w-0 items-baseline gap-8">
                  <span className="body-small truncate font-medium text-[var(--color-text-primary)]">{link.data.shortCode}</span>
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
