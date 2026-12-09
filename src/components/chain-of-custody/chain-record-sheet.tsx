"use client";

/**
 * The Flow record sheet (Kenji's pick 1, 2026-12-02): a read-only slide-over
 * opened by clicking a record or a bin on the Flow chart, so a click stays in
 * context. Every kind reads the same way: its key figure first (wet, then
 * dry; a bin's stock now), a bin's flow rows for this lineage, then "Came
 * from" and "Went to" with the mass each link moved, each row moving the
 * focus and the sheet to that record, then whatever details are left. The
 * footer holds the actions, then Close: "Trace rollback" for a batch's
 * application, "View full record" for every record with a routed page.
 */
import type { Edge, Node } from "@xyflow/react";
import { ArrowUpRightIcon, TreeStructureIcon } from "@phosphor-icons/react/dist/ssr";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { DetailField, DetailRow, DetailSection } from "@/components/ui/detail-panel";
import { SlideOverPanel } from "@/components/ui/slide-over-panel";
import { UncarbonizedBadge } from "@/components/ui/uncarbonized-badge";
import { ChainStatusBadge } from "./chain-status-badge";
import type { ChainNodeData } from "./chain-node";
import { detailText } from "./lineage-detail";
import { binFlowRows, detailRows, keyFigure, recordLinks, recordSheetHref, restatedLinkIds } from "./chain-record-links";
import { KeyFigureBlock, LinkRows, StockNowBlock } from "./chain-record-sheet-parts";

const KIND_ICON_SIZE = 13;
const ACTION_ICON_SIZE = 14;
/** A product's heading carries its blend after the code ("BP-26-001 · Pure biochar"). */
const CODE_SEPARATOR = " · ";

interface SheetRecord {
  nodeId: string;
  data: ChainNodeData;
  nodes: Node[];
  edges: Edge[];
}

export interface ChainRecordSheetProps {
  /** The open record; null closes the sheet. */
  nodeId: string | null;
  /** The graph the record sits on (bins included). */
  nodes: Node[];
  edges: Edge[];
  onClose: () => void;
  /** The lineage's facility, so "View full record" opens the record on it. */
  facilityId: string | null;
  /** A "Came from" / "Went to" row: move the focus and the sheet there. */
  onOpenNode: (nodeId: string) => void;
  onViewRecord: (href: string) => void;
  /** Batch roll-up: drill an application into its rollback. */
  onTrace?: (nodeId: string) => void;
}

function SheetHeader({ data }: { data: ChainNodeData }) {
  const { bin } = data;
  const KindIcon = data.icon;
  const blend = data.code.startsWith(`${data.shortCode}${CODE_SEPARATOR}`)
    ? data.code.slice(data.shortCode.length + CODE_SEPARATOR.length)
    : null;
  const subtitle = bin ? bin.code : [data.date, blend].filter(Boolean).join(CODE_SEPARATOR);
  return (
    <SlideOverPanel.Header>
      <div className="flex items-center justify-between gap-12">
        <span className="body-caption inline-flex min-w-0 items-center gap-6" style={{ color: data.accentInk }}>
          <KindIcon size={KIND_ICON_SIZE} weight="bold" className="shrink-0" />
          <span className="truncate">{data.label}</span>
        </span>
        <span className="flex items-center gap-6">
          {bin?.uncarbonized ? <UncarbonizedBadge /> : null}
          <ChainStatusBadge status={data.status} />
        </span>
      </div>
      {/* A bin leads with its name and its code under it, as the storage bin sheet does. */}
      <SlideOverPanel.Title>{bin ? bin.name : data.shortCode}</SlideOverPanel.Title>
      {subtitle ? <SlideOverPanel.Description>{subtitle}</SlideOverPanel.Description> : null}
    </SlideOverPanel.Header>
  );
}

function SheetFooter({ record, facilityId, close, onViewRecord, onTrace }: {
  record: SheetRecord;
  facilityId: string | null;
  close: () => void;
  onViewRecord: (href: string) => void;
  onTrace?: (nodeId: string) => void;
}) {
  const { drillable } = record.data;
  const href = recordSheetHref(record.nodeId, record.data, facilityId);
  return (
    <SlideOverPanel.Footer>
      {drillable && onTrace ? (
        <Button
          variant="primary"
          onClick={() => {
            close();
            onTrace(record.nodeId);
          }}
        >
          <TreeStructureIcon size={ACTION_ICON_SIZE} weight="bold" />
          Trace rollback
        </Button>
      ) : null}
      {href ? (
        <Button
          variant="default"
          onClick={() => {
            close();
            onViewRecord(href);
          }}
        >
          <ArrowUpRightIcon size={ACTION_ICON_SIZE} weight="bold" />
          View full record
        </Button>
      ) : null}
      <SlideOverPanel.FooterClose />
    </SlideOverPanel.Footer>
  );
}

export function ChainRecordSheet({ nodeId, nodes, edges, onClose, facilityId, onOpenNode, onViewRecord, onTrace }: ChainRecordSheetProps) {
  // Keep the last record mounted while the panel slides out.
  const [lastNodeId, setLastNodeId] = useState(nodeId);
  if (nodeId && nodeId !== lastNodeId) setLastNodeId(nodeId);
  const shownId = nodeId ?? lastNodeId;
  const node = shownId ? nodes.find((candidate) => candidate.id === shownId) : undefined;
  if (!node) return null;
  const display: SheetRecord = { nodeId: node.id, data: node.data as unknown as ChainNodeData, nodes, edges };

  const { data } = display;
  const figure = data.bin ? null : keyFigure(data);
  const links = recordLinks(display.nodeId, display.nodes, display.edges);
  const flowRows = data.bin ? binFlowRows(data) : [];
  const rest = detailRows(data, figure, links);
  const quiet = restatedLinkIds(data, figure, links);
  return (
    <SlideOverPanel.Root open={nodeId !== null} onOpenChange={(open) => !open && onClose()}>
      <SlideOverPanel.Content size="narrow">
        <SheetHeader data={data} />
        <SlideOverPanel.Body className="flex flex-col gap-24">
          {data.bin ? <StockNowBlock bin={data.bin} /> : figure ? <KeyFigureBlock figure={figure} /> : null}
          {flowRows.length > 0 ? (
            <DetailSection title="In this lineage" divider={false}>
              {flowRows.map((row) => (
                <DetailRow key={row.label}>
                  <DetailField label={row.label} value={detailText(row)} />
                </DetailRow>
              ))}
            </DetailSection>
          ) : null}
          <LinkRows key={`from:${display.nodeId}`} title="Came from" recordKind={data.kind} links={links.from} direction="from" quiet={quiet} onOpenNode={onOpenNode} />
          <LinkRows key={`to:${display.nodeId}`} title="Went to" recordKind={data.kind} links={links.to} direction="to" quiet={quiet} onOpenNode={onOpenNode} />
          {rest.length > 0 ? (
            <DetailSection title="Details" divider={false}>
              {rest.map((row) => (
                <DetailRow key={`${row.label}:${detailText(row)}`}>
                  <DetailField label={row.label} value={detailText(row)} />
                </DetailRow>
              ))}
            </DetailSection>
          ) : null}
        </SlideOverPanel.Body>
        <SheetFooter record={display} facilityId={facilityId} close={onClose} onViewRecord={onViewRecord} onTrace={onTrace} />
      </SlideOverPanel.Content>
    </SlideOverPanel.Root>
  );
}
