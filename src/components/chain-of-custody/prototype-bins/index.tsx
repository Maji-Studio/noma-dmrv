"use client";

/**
 * PROTOTYPE entry (storage bins on Traceability, round 1). The page reads
 * everything prototype-specific through this file; delete the folder and the
 * marked lines in `traceability-page.tsx` once Kenji picks.
 */
import type { Edge, Node } from "@xyflow/react";
import type { ChainOfCustodyData } from "@/data-access/chain-of-custody";
import type { CreditBatchChainData } from "@/data-access/chain-of-custody-batch";
import type { ChainRunRollForward } from "@/data-access/chain-of-custody-roll-forward";
import { useChainOfCustodyGeo, useCreditBatchChainGeo } from "@/hooks/use-chain-of-custody";
import type { CreditBatchSankeyData } from "@/lib/chain-of-custody/sankey";
import { ChainNodeSheet, type ChainNodeSheetNode } from "../chain-node-sheet";
import type { ChainNodeData } from "../chain-node";
import { collapseStorageBins } from "../chain-graph-bins";
import { useBatchChainGraph, useChainGraph } from "../use-chain-graph";
import { binsByNodeId, mapGraphWithBinRows, sankeyWithBinNames } from "./lineage-links";
import type { PrototypeParams } from "./params";
import { MapValuesSheet, RecordPeek, RecordSheet } from "./record-sheets";
import type { SheetRecord } from "./sheet-parts";
import { withoutBins } from "./scenarios";

export { usePrototypeParams } from "./params";
export { PrototypeSwitcher } from "./switcher";
export { ProtoFlowGraph } from "./proto-flow-graph";
export { applyBatchScenario, applyChainScenario } from "./scenarios";

/** The same lineage without bins: where B and C place the record columns. */
export function useRestGraphs(
  chain: ChainOfCustodyData | undefined,
  lineages: ChainOfCustodyData[] | undefined,
  rollForwards: ChainRunRollForward[] | undefined,
  timeZone: string,
) {
  const application = useChainGraph(chain ? withoutBins([chain])?.[0] : undefined, { timeZone, disableLinks: true });
  const batch = useBatchChainGraph(withoutBins(lineages), withoutBins(rollForwards), { timeZone, disableLinks: true });
  return { application, batch };
}

/** The maps: as built today for "Now"; every variant names the bin on the records next to it. */
export function prototypeMapGraph(params: PrototypeParams, nodes: Node[], edges: Edge[]) {
  return params.variant === "current" ? collapseStorageBins(nodes, edges) : mapGraphWithBinRows(nodes, edges);
}

/** The Sankey: A and B name the product bin on the "In storage" rows; C and "Now" say nothing about bins. */
export function prototypeSankey(params: PrototypeParams, sankey: CreditBatchSankeyData, batch: CreditBatchChainData): CreditBatchSankeyData {
  return params.variant === "a" || params.variant === "b" ? sankeyWithBinNames(sankey, batch) : sankey;
}

function sheetRecord(nodeId: string | null, nodes: Node[], edges: Edge[], bins: ReturnType<typeof binsByNodeId>): SheetRecord | null {
  if (!nodeId) return null;
  const node = nodes.find((candidate) => candidate.id === nodeId);
  if (!node) return null;
  return { nodeId, data: node.data as unknown as ChainNodeData, nodes, edges, bin: bins.get(nodeId) ?? null };
}

export interface PrototypeSheetsProps {
  params: PrototypeParams;
  /** The legacy sheet's node; its id picks the record for the new sheets. */
  sheetNode: ChainNodeSheetNode | null;
  peekNodeId: string | null;
  nodes: Node[];
  edges: Edge[];
  batch: CreditBatchChainData | undefined;
  chain: ChainOfCustodyData | undefined;
  batchId: string | null;
  runId: string | null;
  applicationId: string | null;
  onClose: () => void;
  onOpenNode: (nodeId: string) => void;
  onViewRecord: (href: string) => void;
  onTrace: (nodeId: string) => void;
}

export function PrototypeSheets(props: PrototypeSheetsProps) {
  const { params, sheetNode, nodes, edges, batch, chain, onClose } = props;
  const wantsGeo = params.sheet === "2";
  const batchGeo = useCreditBatchChainGeo(wantsGeo && !props.applicationId ? props.batchId : null, props.runId);
  const applicationGeo = useChainOfCustodyGeo(wantsGeo && props.applicationId && params.scenario !== "many" ? props.applicationId : null);
  const bins = binsByNodeId(batch, chain);
  const record = sheetRecord(sheetNode?.id ?? null, nodes, edges, bins);
  const actions = {
    onOpenNode: props.onOpenNode,
    onViewRecord: props.onViewRecord,
    onTrace: sheetNode ? () => props.onTrace(sheetNode.id) : undefined,
  };
  if (params.sheet === "current") {
    return (
      <ChainNodeSheet
        node={sheetNode}
        onOpenChange={(open) => !open && onClose()}
        onViewRecord={sheetNode?.href ? () => props.onViewRecord(sheetNode.href!) : undefined}
        onTrace={sheetNode?.drillable ? () => props.onTrace(sheetNode.id) : undefined}
      />
    );
  }
  if (params.sheet === "2") {
    const facility = (props.applicationId ? chain?.facility : batch?.facility) ?? null;
    const geo = props.applicationId ? applicationGeo.data : batchGeo.data;
    return <MapValuesSheet record={record} actions={actions} onClose={onClose} geo={geo} facility={facility} />;
  }
  // 1, and 3's "Details".
  return <RecordSheet record={record} actions={actions} onClose={onClose} />;
}

/** `?sheet=3`: the peek's content for the Flow chart to anchor. */
export function usePeekRenderer(
  props: Pick<PrototypeSheetsProps, "nodes" | "edges" | "batch" | "chain"> & {
    onDetails: (nodeId: string) => void;
    onTrace: (nodeId: string) => void;
    onClose: () => void;
  },
) {
  const bins = binsByNodeId(props.batch, props.chain);
  return function renderPeek(nodeId: string) {
    const record = sheetRecord(nodeId, props.nodes, props.edges, bins);
    if (!record) return null;
    return (
      <RecordPeek
        record={record}
        onDetails={() => props.onDetails(nodeId)}
        onTrace={() => props.onTrace(nodeId)}
        onClose={props.onClose}
      />
    );
  };
}
