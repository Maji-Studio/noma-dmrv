"use client";

/**
 * PROTOTYPE bin marks on the Flow chart. A bin is infrastructure that
 * persists, not a dated record, so it is drawn open (paper fill, accent
 * outline) where records are solid squares. Icon and accent are the storage
 * board's per-type ones (`BIN_TYPE_META`), so a bin looks the same here as on
 * `/storage-bins`.
 *
 * - `BinColumnNode` (A): an open square in its own column.
 * - `BinWaypointNode` (B, C): a small open circle on the link, in the gap.
 * - `BinLaneNode` (A): the quiet band behind a bin column.
 */
import { Handle, Position, type NodeProps } from "@xyflow/react";
import type { CSSProperties } from "react";
import { BIN_TYPE_META } from "@/components/storage-locations/bin-display";
import type { StorageLocationType } from "@/schemas/storage-locations";
import { FLOW_NODE_BOX_HEIGHT, FLOW_NODE_BOX_WIDTH, FLOW_NODE_SIZE, type LineageNodeKind } from "../chain-constants";
import type { ChainNodeData } from "../chain-node";
import { WAYPOINT_BOX_HEIGHT, WAYPOINT_BOX_WIDTH } from "./waypoint-layout";

const DIMMED_OPACITY = 0.18;
const WAYPOINT_SIZE = 20;
const WAYPOINT_ICON = 11;
const COLUMN_ICON = 15;
const RING_OFFSET = 3;
const HANDLE_CLASS = "!h-1 !w-1 !min-h-0 !min-w-0 !border-0 !bg-transparent";
const FOCUS_RING_CLASS = "in-focus-visible:[outline:1.5px_solid_var(--ink)] in-focus-visible:[outline-offset:3px]";

export const BIN_TYPE_OF_KIND: Partial<Record<LineageNodeKind, StorageLocationType>> = {
  feedstockBin: "feedstock_bin",
  biocharBin: "biochar_bin",
  productBin: "product_bin",
};

export function binMeta(kind: LineageNodeKind) {
  return BIN_TYPE_META[BIN_TYPE_OF_KIND[kind] ?? "biochar_bin"];
}

function ringStyle(on: boolean, strong: boolean): CSSProperties {
  if (!on) return {};
  return { outline: `1.5px solid ${strong ? "var(--ink)" : "var(--clr-dark-purple-40)"}`, outlineOffset: RING_OFFSET };
}

function labelClass(lit: boolean | undefined) {
  return `block max-w-full truncate text-center font-mono text-[10px] font-medium leading-none tracking-[0.04em] ${
    lit ? "text-[var(--ink)]" : "text-[var(--color-text-secondary)]"
  }`;
}

/** A: an open square in the bin's own column. */
export function BinColumnNode({ data }: NodeProps) {
  const { kind, label, shortCode, highlighted, dimmed, lit, current } = data as unknown as ChainNodeData;
  const meta = binMeta(kind);
  const inset = (FLOW_NODE_BOX_WIDTH - FLOW_NODE_SIZE) / 2;
  return (
    <div
      aria-label={`${label} ${shortCode}`}
      className="relative flex cursor-pointer flex-col items-center transition-opacity duration-150"
      style={{ width: FLOW_NODE_BOX_WIDTH, height: FLOW_NODE_BOX_HEIGHT, opacity: dimmed ? DIMMED_OPACITY : 1 }}
    >
      <Handle type="target" position={Position.Left} className={HANDLE_CLASS} style={{ left: inset, top: FLOW_NODE_SIZE / 2 }} />
      <div
        className={`grid shrink-0 place-items-center bg-[var(--paper)] ${FOCUS_RING_CLASS}`}
        style={{
          width: FLOW_NODE_SIZE,
          height: FLOW_NODE_SIZE,
          border: `2px solid ${meta.accent}`,
          ...ringStyle(Boolean(highlighted || current), Boolean(highlighted)),
        }}
      >
        <meta.Icon size={COLUMN_ICON} weight="bold" color={meta.ink} aria-hidden />
      </div>
      <span className={`mt-6 ${labelClass(lit || highlighted || current)}`}>{shortCode}</span>
      <Handle type="source" position={Position.Right} className={HANDLE_CLASS} style={{ right: inset, top: FLOW_NODE_SIZE / 2 }} />
    </div>
  );
}

/** B, C: a small open circle on the link; its box keeps a 44px hit area. */
export function BinWaypointNode({ data }: NodeProps) {
  const { kind, label, shortCode, highlighted, dimmed, lit, current } = data as unknown as ChainNodeData;
  const meta = binMeta(kind);
  const inset = (WAYPOINT_BOX_WIDTH - WAYPOINT_SIZE) / 2;
  return (
    <div
      aria-label={`${label} ${shortCode}`}
      className="relative flex cursor-pointer flex-col items-center transition-opacity duration-150"
      style={{ width: WAYPOINT_BOX_WIDTH, height: WAYPOINT_BOX_HEIGHT, opacity: dimmed ? DIMMED_OPACITY : 1 }}
    >
      <Handle type="target" position={Position.Left} className={HANDLE_CLASS} style={{ left: inset, top: FLOW_NODE_SIZE / 2 }} />
      <div className="grid place-items-center" style={{ height: FLOW_NODE_SIZE }}>
        <div
          className={`grid place-items-center rounded-full bg-[var(--paper)] ${FOCUS_RING_CLASS}`}
          style={{
            width: WAYPOINT_SIZE,
            height: WAYPOINT_SIZE,
            border: `1.5px solid ${meta.accent}`,
            ...ringStyle(Boolean(highlighted || current), Boolean(highlighted)),
          }}
        >
          <meta.Icon size={WAYPOINT_ICON} weight="bold" color={meta.ink} aria-hidden />
        </div>
      </div>
      <span className={`mt-2 ${labelClass(lit || highlighted || current)}`}>{shortCode}</span>
      <Handle type="source" position={Position.Right} className={HANDLE_CLASS} style={{ right: inset, top: FLOW_NODE_SIZE / 2 }} />
    </div>
  );
}

/** A: the band behind a bin column, so storage reads as one lane, not one more record step. */
export function BinLaneNode({ data }: NodeProps) {
  const { width, height } = data as { width: number; height: number };
  return <div aria-hidden className="pointer-events-none bg-[var(--clr-dark-purple-5)]" style={{ width, height }} />;
}
