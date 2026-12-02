"use client";

/**
 * PROTOTYPE parts the three click variants share: the record's key figure
 * (wet first), a bin's stock now, the "Came from" and "Went to" rows with the
 * mass moved on each link, and the footer actions.
 */
import type { Edge, Node } from "@xyflow/react";
import { ArrowUpRightIcon, CaretRightIcon, TreeStructureIcon } from "@phosphor-icons/react/dist/ssr";
import { useState } from "react";
import type { ChainStorageBinLineage } from "@/data-access/chain-of-custody";
import { Button } from "@/components/ui/button";
import { ExplanationInfo } from "@/components/ui/explanation-info";
import { MassPair } from "@/components/ui/mass-pair";
import { SlideOverPanel } from "@/components/ui/slide-over-panel";
import { TextAction } from "@/components/ui/text-action";
import { isMissingValueCopy, MISSING_VALUE } from "@/lib/copy-utils";
import { formatMassKg } from "@/lib/format-utils";
import { cn } from "@/lib/utils";
import { LINEAGE_NODE_STYLES } from "../chain-constants";
import type { ChainNodeData } from "../chain-node";
import { splitWetDry } from "../map/trace-model";
import type { LineageDetailRow } from "../use-chain-graph";
import { binMeta } from "./bin-nodes";
import { binOutWord, isBinKind, linkMassText, type RecordLink } from "./lineage-links";

/** What a sheet needs about the clicked record and its graph. */
export interface SheetRecord {
  nodeId: string;
  data: ChainNodeData;
  nodes: Node[];
  edges: Edge[];
  bin: ChainStorageBinLineage | null;
}

export interface SheetActions {
  /** Move the focus (and the sheet) to a neighbour. */
  onOpenNode: (nodeId: string) => void;
  onViewRecord?: (href: string) => void;
  onTrace?: () => void;
}

/** The rows a bin's details carry for what this lineage moved through it (chain-graph-bins.ts). */
export const BIN_FLOW_LABELS = new Set([
  "Run output put in",
  "Products put in",
  "Applied from this bin",
  "Drawn into products",
  "Shipped from this bin",
  "Drawn, not applied yet",
  "Shipped, not applied yet",
  "Drawn by these runs",
]);
const BIN_STOCK_LABEL = "Stock now";
const ROW_LIMIT = 3;
/** Kinds whose quantity has no dry mass to record (an order). */
const WET_ONLY_FIGURE_KINDS = new Set(["order"]);

export const STOCK_UNREADABLE = "Could not be read";
export const STOCK_NOW_HINT =
  "What the bin holds today. This lineage passed through it earlier, so this is not what it held then.";
export const INFERRED_HINT =
  "Which intakes a run drew follows from the feedstock bin's draw order, so these links are worked out, not recorded.";

/** The record's lead figure: the first wet and dry pair in its rows (wet only for a feedstock lane). */
export function keyFigure(record: SheetRecord): { label: string; wet: string; dry: string | null; rowIndex: number } | null {
  const rows = record.data.details;
  const pairIndex = rows.findIndex((row) => splitWetDry(row.value) !== null);
  if (pairIndex >= 0) {
    const pair = splitWetDry(rows[pairIndex]!.value)!;
    return {
      label: rows[pairIndex]!.label,
      wet: pair.wet,
      dry: WET_ONLY_FIGURE_KINDS.has(record.data.kind) ? null : pair.dry,
      rowIndex: pairIndex,
    };
  }
  if (record.data.kind === "feedstock") {
    const index = rows.findIndex((row) => row.label === "Wet allocation");
    if (index >= 0) return { label: rows[index]!.label, wet: rows[index]!.value, dry: null, rowIndex: index };
  }
  return null;
}

/** Rows left once the key figure and the bin's stock and flow rows have their own place. */
export function remainingRows(record: SheetRecord, figure: ReturnType<typeof keyFigure>): LineageDetailRow[] {
  return record.data.details.filter((row, index) => {
    if (figure && index === figure.rowIndex) return false;
    if (record.bin && (row.label === BIN_STOCK_LABEL || BIN_FLOW_LABELS.has(row.label))) return false;
    // A bin named after what it holds says it once, in its title.
    if (record.bin && row.label === "Holds" && row.value === record.bin.name) return false;
    // The code sits under the title already.
    if (record.bin && row.label === "Code") return false;
    return true;
  });
}

export function binFlowRows(record: SheetRecord): LineageDetailRow[] {
  return record.data.details.filter((row) => BIN_FLOW_LABELS.has(row.label));
}

function figureClass(value: string) {
  return isMissingValueCopy(value)
    ? "body-small font-normal text-[var(--color-text-tertiary)]"
    : "font-mono tabular-nums text-[length:var(--text-body-large)] leading-[var(--text-body-large--line-height)] font-semibold text-[var(--color-text-primary)]";
}

/** Wet, then dry: the record's lead figure as the KPI cards show a pair. */
export function KeyFigureBlock({ figure }: { figure: NonNullable<ReturnType<typeof keyFigure>> }) {
  const cells = [{ label: "Wet", value: figure.wet }, ...(figure.dry == null ? [] : [{ label: "Dry", value: figure.dry }])];
  return (
    <div className="flex flex-col gap-8">
      <p className="body-small text-[var(--color-text-secondary)]">{figure.label}</p>
      <dl className={cn("grid gap-12", cells.length === 2 ? "grid-cols-2" : "grid-cols-1")}>
        {cells.map((cell) => (
          <div key={cell.label} className="flex min-w-0 flex-col gap-2">
            <dt className="body-caption text-[var(--color-text-secondary)]">{cell.label}</dt>
            <dd className={cn("m-0 whitespace-nowrap", figureClass(cell.value))} data-empty={isMissingValueCopy(cell.value) || undefined}>
              {cell.value}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/** A bin's stock, labelled as now: wet first, dry biochar for output bins, a reason when unreadable. */
export function StockNowBlock({ bin }: { bin: ChainStorageBinLineage }) {
  const unreadable = bin.currentWetMassKg == null;
  return (
    <div className="flex flex-col gap-8">
      <p className="body-small flex items-center gap-4 text-[var(--color-text-secondary)]">
        Stock now
        <ExplanationInfo title="Stock now" hint={STOCK_NOW_HINT} />
      </p>
      {unreadable ? (
        <p className="body-small text-[var(--color-text-tertiary)]" data-empty>{STOCK_UNREADABLE}</p>
      ) : bin.binType === "feedstock_bin" ? (
        <dl className="grid grid-cols-1">
          <div className="flex flex-col gap-2">
            <dt className="body-caption text-[var(--color-text-secondary)]">Wet</dt>
            <dd className={cn("m-0", figureClass(formatMassKg(bin.currentWetMassKg)))}>{formatMassKg(bin.currentWetMassKg)}</dd>
          </div>
        </dl>
      ) : (
        <MassPair wetKg={bin.currentWetMassKg} dryKg={bin.currentDryMassKg} wetLabel="Wet" dryLabel="Dry biochar" />
      )}
    </div>
  );
}

/** One-line stock words for compact places (the peek). */
export function stockNowText(bin: ChainStorageBinLineage): string {
  if (bin.currentWetMassKg == null) return STOCK_UNREADABLE;
  const wet = `${formatMassKg(bin.currentWetMassKg, { digits: 0 })} wet`;
  if (bin.binType === "feedstock_bin") return wet;
  return bin.currentDryMassKg == null ? `${wet} · ${MISSING_VALUE.notRecorded} dry` : `${wet} · ${formatMassKg(bin.currentDryMassKg, { digits: 0 })} dry`;
}

/** The figure on a neighbour row; out of a bin it names what it measures. */
export function linkFigure(record: SheetRecord, link: RecordLink, direction: "from" | "to"): string | null {
  if (link.equipment) return "Reactor used";
  const mass = linkMassText(link);
  if (!mass) return null;
  if (direction === "to" && isBinKind(record.data.kind)) return `${binOutWord(record.data.kind, link.basis)} ${mass}`;
  if (direction === "from" && isBinKind(link.data.kind)) return `${binOutWord(link.data.kind, link.basis)} ${mass}`;
  return mass;
}

/** The kind's mark: a solid record square, or the open bin mark. */
export function KindTile({ data, size = 24 }: { data: ChainNodeData; size?: number }) {
  if (isBinKind(data.kind)) {
    const meta = binMeta(data.kind);
    return (
      <span className="grid shrink-0 place-items-center bg-[var(--paper)]" style={{ width: size, height: size, border: `1.5px solid ${meta.accent}` }} aria-hidden>
        <meta.Icon size={14} weight="bold" color={meta.ink} />
      </span>
    );
  }
  const KindIcon = data.icon;
  return (
    <span className="grid shrink-0 place-items-center" style={{ width: size, height: size, background: data.accent }} aria-hidden>
      <KindIcon size={14} weight="bold" color="var(--paper)" />
    </span>
  );
}

/** "Came from" or "Went to": one line per neighbour, the first three, then "Show all N". */
export function LinkRows({
  title,
  record,
  links,
  direction,
  onOpenNode,
  variant = "rows",
}: {
  title: string;
  record: SheetRecord;
  links: RecordLink[];
  direction: "from" | "to";
  onOpenNode: (nodeId: string) => void;
  /** `rows`: the Sankey records rows. `walk`: the map stage list rows. */
  variant?: "rows" | "walk";
}) {
  const [expanded, setExpanded] = useState(false);
  if (links.length === 0) return null;
  const shown = expanded ? links : links.slice(0, ROW_LIMIT);
  const inferred = links.some((link) => link.inferred);
  return (
    <section className="flex flex-col gap-8" aria-label={title}>
      <h3 className="body-lead flex items-center gap-6 font-medium text-[var(--color-text-primary)]">
        {title}
        {inferred ? <ExplanationInfo title="Worked out from the bin" hint={INFERRED_HINT} /> : null}
      </h3>
      <ul className="flex flex-col border-y border-[var(--clr-dark-purple-10)]">
        {shown.map((link) => {
          const figure = linkFigure(record, link, direction);
          return (
            <li key={link.nodeId} className="border-t border-[var(--clr-dark-purple-10)] first:border-t-0">
              <button
                type="button"
                onClick={() => onOpenNode(link.nodeId)}
                className={cn(
                  "grid min-h-44 w-full items-center gap-x-12 py-8 text-left hover:bg-[var(--clr-dark-purple-1)]",
                  variant === "rows" ? "grid-cols-[auto_minmax(0,1fr)_auto] gap-y-2" : "grid-cols-[minmax(0,1fr)_auto]",
                )}
              >
                {variant === "rows" ? <span className="row-span-2"><KindTile data={link.data} /></span> : null}
                <span className="flex min-w-0 items-baseline gap-8">
                  <span className={cn("truncate font-medium text-[var(--color-text-primary)]", variant === "walk" ? "font-mono text-[13px]" : "body-small")}>
                    {link.data.shortCode}
                  </span>
                  <span className="body-caption shrink-0 text-[var(--color-text-tertiary)]">{LINEAGE_NODE_STYLES[link.data.kind].label}</span>
                </span>
                <CaretRightIcon size={14} className={cn("text-[var(--color-text-tertiary)]", variant === "rows" && "row-span-2")} aria-hidden />
                {figure ? (
                  <span className={cn("body-caption tabular-nums text-[var(--color-text-secondary)]", variant === "rows" ? "col-start-2" : "col-start-1")}>
                    {figure}
                  </span>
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

/** Actions, then Close (design-system: view-mode sheet footer). */
export function SheetFooterActions({ record, actions, close }: { record: SheetRecord; actions: SheetActions; close: () => void }) {
  const { drillable } = record.data;
  // Batch records carry no link (they drill instead); a bin always opens on its board.
  const href = record.data.href ?? record.bin?.href ?? null;
  return (
    <SlideOverPanel.Footer>
      {drillable && actions.onTrace ? (
        <Button
          variant="primary"
          onClick={() => {
            close();
            actions.onTrace?.();
          }}
        >
          <TreeStructureIcon size={14} weight="bold" />
          Trace rollback
        </Button>
      ) : null}
      {href && actions.onViewRecord ? (
        <Button
          variant="default"
          onClick={() => {
            close();
            actions.onViewRecord?.(href);
          }}
        >
          <ArrowUpRightIcon size={14} weight="bold" />
          {record.bin ? "Open storage bin" : "View full record"}
        </Button>
      ) : null}
      <SlideOverPanel.FooterClose />
    </SlideOverPanel.Footer>
  );
}
