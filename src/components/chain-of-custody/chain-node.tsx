"use client";

import { Button } from "@/components/ui/button";
import type { Icon } from "@phosphor-icons/react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import type { CSSProperties } from "react";
import type { ChainStorageBinLineage } from "@/data-access/chain-of-custody";
import {
  FLOW_HEADER_WIDTH,
  FLOW_ICON_SIZE,
  FLOW_NODE_BOX_HEIGHT,
  FLOW_NODE_BOX_WIDTH,
  FLOW_NODE_SIZE,
  FLOW_WAYPOINT_BOX_HEIGHT,
  FLOW_WAYPOINT_BOX_WIDTH,
  FLOW_WAYPOINT_SIZE,
  FLOW_WAYPOINT_TAGGED_BOX_HEIGHT,
  UNCARBONIZED_WORD,
  type LineageNodeKind,
} from "./chain-constants";
import type { LineageDetailRow, RowMass } from "./use-chain-graph";

/** Lighting the Flow chart stamps on at render. */
export interface FlowLighting {
  /** Outside the focused record's lineage: fade back. */
  dimmed?: boolean;
  /** On the focused record's lineage. */
  lit?: boolean;
  /** The hovered record, or the group holding the focused record. */
  current?: boolean;
}

export interface ChainNodeData extends FlowLighting {
  kind: LineageNodeKind;
  /** Kind label ("Feedstock", "Production run"). */
  label: string;
  /** Sheet heading. */
  code: string;
  /** The record's own code, shown under its node. */
  shortCode: string;
  icon: Icon;
  /** Display fill for the node square. */
  accent: string;
  /** Ink variant: kind label text in the sheet (always passes contrast). */
  accentInk: string;
  href: string | null;
  status?: string | null;
  date: string | null;
  details: LineageDetailRow[];
  /** The shared selection (map marker, rail, chip or a click here). */
  highlighted?: boolean;
  /** Batch Flow application record: its sheet offers "Trace rollback". */
  drillable?: boolean;
  /** A storage bin's own record: its stock now and its Uncarbonized tag. */
  bin?: ChainStorageBinLineage;
  /** The figures behind the mass rows, by row label (use-chain-graph.ts `RowMass`). */
  masses?: Record<string, RowMass>;
  [key: string]: unknown;
}

export interface FlowGroupNodeData extends FlowLighting {
  kind: LineageNodeKind;
  /** "34 feedstocks" */
  title: string;
  memberIds: string[];
  icon: Icon;
  accent: string;
  [key: string]: unknown;
}

export interface FlowColumnNodeData {
  kind: LineageNodeKind;
  title: string;
  count: number;
  /** Off for a single record and for a collapsed column (its group counts). */
  showCount: boolean;
  /** Expanded past the group threshold: offers to collapse again. */
  onCollapse?: () => void;
  [key: string]: unknown;
}

const DIMMED_OPACITY = 0.18;
const WAYPOINT_ICON_SIZE = 11;
const WAYPOINT_INSET = (FLOW_WAYPOINT_BOX_WIDTH - FLOW_WAYPOINT_SIZE) / 2;
const SQUARE_INSET = (FLOW_NODE_BOX_WIDTH - FLOW_NODE_SIZE) / 2;
const STACK_OFFSETS = [4, 2] as const;
const RING_OFFSET = 3;
/** Keyboard focus on the node wrapper rings the square, like a selection. */
const FOCUS_RING_CLASS =
  "in-focus-visible:[outline:1.5px_solid_var(--ink)] in-focus-visible:[outline-offset:3px]";

// Edges meet the square's sides, not the wider label box.
const TARGET_HANDLE_STYLE: CSSProperties = { left: SQUARE_INSET, top: FLOW_NODE_SIZE / 2 };
const SOURCE_HANDLE_STYLE: CSSProperties = { right: SQUARE_INSET, top: FLOW_NODE_SIZE / 2 };
const HANDLE_CLASS = "!h-1 !w-1 !min-h-0 !min-w-0 !border-0 !bg-transparent";

function ringStyle(on: boolean, strong: boolean): CSSProperties {
  if (!on) return {};
  return {
    outline: `1.5px solid ${strong ? "var(--ink)" : "var(--clr-dark-purple-40)"}`,
    outlineOffset: RING_OFFSET,
  };
}

function labelClass(lit: boolean | undefined, gap = "mt-6") {
  return `${gap} block max-w-full truncate text-center font-mono text-[10px] font-medium leading-none tracking-[0.04em] ${
    lit ? "text-[var(--ink)]" : "text-[var(--color-text-secondary)]"
  }`;
}

function NodeShell({
  dimmed,
  ariaLabel,
  children,
}: {
  dimmed?: boolean;
  ariaLabel: string;
  children: React.ReactNode;
}) {
  return (
    <div
      aria-label={ariaLabel}
      className="relative flex cursor-pointer flex-col items-center transition-opacity duration-150"
      style={{
        width: FLOW_NODE_BOX_WIDTH,
        height: FLOW_NODE_BOX_HEIGHT,
        opacity: dimmed ? DIMMED_OPACITY : 1,
      }}
    >
      <Handle type="target" position={Position.Left} className={HANDLE_CLASS} style={TARGET_HANDLE_STYLE} />
      {children}
      <Handle type="source" position={Position.Right} className={HANDLE_CLASS} style={SOURCE_HANDLE_STYLE} />
    </div>
  );
}

/** One record: a square in its kind's colour with the kind's icon, code below. */
export function ChainNode({ data }: NodeProps) {
  const { label, shortCode, icon: KindIcon, accent, highlighted, dimmed, lit, current } =
    data as unknown as ChainNodeData;
  return (
    <NodeShell dimmed={dimmed} ariaLabel={`${label} ${shortCode}`}>
      <div
        data-highlighted={highlighted ? "true" : undefined}
        className={`grid shrink-0 place-items-center ${FOCUS_RING_CLASS}`}
        style={{
          width: FLOW_NODE_SIZE,
          height: FLOW_NODE_SIZE,
          background: accent,
          ...ringStyle(Boolean(highlighted || current), Boolean(highlighted)),
        }}
      >
        <KindIcon size={FLOW_ICON_SIZE} weight="bold" color="var(--paper)" aria-hidden />
      </div>
      <span className={labelClass(lit || highlighted || current)}>{shortCode}</span>
    </NodeShell>
  );
}

/**
 * A storage bin as a waypoint on the links (Kenji's pick B, 2026-12-02): a
 * small open circle in the bin type's accent with its name under it. A bin is
 * a place material waits, not a dated record, so it is drawn open where
 * records are solid squares. The node box keeps a 48px hit area; an
 * Uncarbonized bin says so in words on a second line, so the chart needs no
 * legend for it.
 */
export function BinWaypointNode({ data }: NodeProps) {
  const { shortCode, icon: KindIcon, accent, accentInk, highlighted, dimmed, lit, current, bin } =
    data as unknown as ChainNodeData;
  const tagged = bin?.uncarbonized === true;
  const handleTop = FLOW_NODE_SIZE / 2;
  return (
    <div
      className="relative flex cursor-pointer flex-col items-center transition-opacity duration-150"
      style={{
        width: FLOW_WAYPOINT_BOX_WIDTH,
        height: tagged ? FLOW_WAYPOINT_TAGGED_BOX_HEIGHT : FLOW_WAYPOINT_BOX_HEIGHT,
        opacity: dimmed ? DIMMED_OPACITY : 1,
      }}
    >
      <Handle type="target" position={Position.Left} className={HANDLE_CLASS} style={{ left: WAYPOINT_INSET, top: handleTop }} />
      <div className="grid shrink-0 place-items-center" style={{ height: FLOW_NODE_SIZE }}>
        <div
          data-highlighted={highlighted ? "true" : undefined}
          className={`grid place-items-center rounded-full bg-[var(--paper)] ${FOCUS_RING_CLASS}`}
          style={{
            width: FLOW_WAYPOINT_SIZE,
            height: FLOW_WAYPOINT_SIZE,
            border: `1.5px solid ${accent}`,
            ...ringStyle(Boolean(highlighted || current), Boolean(highlighted)),
          }}
        >
          <KindIcon size={WAYPOINT_ICON_SIZE} weight="bold" color={accentInk} aria-hidden />
        </div>
      </div>
      <span className={labelClass(lit || highlighted || current, "mt-2")}>{shortCode}</span>
      {tagged ? (
        <span className={labelClass(false, "mt-2")}>{UNCARBONIZED_WORD}</span>
      ) : null}
      <Handle type="source" position={Position.Right} className={HANDLE_CLASS} style={{ right: WAYPOINT_INSET, top: handleTop }} />
    </div>
  );
}

/** A collapsed column: a stacked square with the count. A click lists them. */
export function FlowGroupNode({ data }: NodeProps) {
  const { title, icon: KindIcon, accent, dimmed, lit, current } = data as unknown as FlowGroupNodeData;
  return (
    <NodeShell dimmed={dimmed} ariaLabel={`Show all ${title}`}>
      <div className="relative shrink-0" style={{ width: FLOW_NODE_SIZE, height: FLOW_NODE_SIZE }}>
        {STACK_OFFSETS.map((offset) => (
          <span
            key={offset}
            aria-hidden
            className="absolute inset-0 border border-[var(--clr-dark-purple-30)] bg-[var(--paper)]"
            style={{ transform: `translate(${offset}px, ${-offset}px)` }}
          />
        ))}
        <div
          className={`relative grid h-full w-full place-items-center ${FOCUS_RING_CLASS}`}
          style={{ background: accent, ...ringStyle(Boolean(current), true) }}
        >
          <KindIcon size={FLOW_ICON_SIZE} weight="bold" color="var(--paper)" aria-hidden />
        </div>
      </div>
      <span className={labelClass(true)}>{title}</span>
      {lit ? <span className="sr-only">On the focused lineage</span> : null}
    </NodeShell>
  );
}

/** Column header: the kind and how many records it holds. */
export function FlowColumnNode({ data }: NodeProps) {
  const { title, count, showCount, onCollapse } = data as unknown as FlowColumnNodeData;
  // Sentence case like the Sankey's column labels; codes stay mono below.
  return (
    <div
      className="flex cursor-default flex-col items-center gap-4 text-center"
      style={{ width: FLOW_HEADER_WIDTH }}
    >
      <span className="body-small font-medium text-[var(--color-text-secondary)]">{title}</span>
      {showCount ? (
        <span className="body-caption text-[var(--color-text-tertiary)]">{count} records</span>
      ) : null}
      {onCollapse ? (
        <Button
          variant="noOutline"
          size="small"
          onClick={(event) => {
            event.stopPropagation();
            onCollapse();
          }}
          // 44px tall: a touch target at the phone's zoom of 1.
          className="nodrag nopan h-44"
        >
          Collapse
        </Button>
      ) : null}
    </div>
  );
}
