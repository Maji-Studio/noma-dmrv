"use client";

/**
 * PROTOTYPE click variants (`?sheet=`):
 *
 * 1. Record sheet: per kind, the key figure first (wet, then dry; a bin's
 *    stock now), what this lineage moved through a bin, then "Came from" and
 *    "Went to" with the mass on each link; a row moves the focus.
 * 2. Same as the map: the map walk's own record values (`RecordValues`), so
 *    the Flow sheet and the map say one thing one way, plus the neighbours.
 * 3. Peek: a light card beside the node; "Details" opens sheet 1.
 */
import { XIcon } from "@phosphor-icons/react/dist/ssr";
import { useState } from "react";
import type { ChainOfCustodyGeoData } from "@/data-access/chain-of-custody-geo";
import { Button } from "@/components/ui/button";
import { DetailField, DetailRow, DetailSection } from "@/components/ui/detail-panel";
import { SlideOverPanel } from "@/components/ui/slide-over-panel";
import { UncarbonizedBadge } from "@/components/ui/uncarbonized-badge";
import { ICON_BUTTON_TOUCH_PROPS } from "@/components/ui/touch-target";
import { cn } from "@/lib/utils";
import { LINEAGE_NODE_STYLES } from "../chain-constants";
import { ChainStatusBadge } from "../chain-status-badge";
import { buildTraceModel, type TraceRecord } from "../map/trace-model";
import { RecordValues } from "../map/trace-record-values";
import { TraceTile } from "../map/trace-tile";
import { binMeta } from "./bin-nodes";
import { linkMassText, mapGraphWithBinRows, recordLinks } from "./lineage-links";
import {
  binFlowRows,
  keyFigure,
  KeyFigureBlock,
  KindTile,
  LinkRows,
  remainingRows,
  SheetFooterActions,
  stockNowText,
  StockNowBlock,
  type SheetActions,
  type SheetRecord,
} from "./sheet-parts";

interface SheetProps {
  record: SheetRecord | null;
  actions: SheetActions;
  onClose: () => void;
}

/** Keeps the last record mounted while the panel slides out. */
function useDisplayed(record: SheetRecord | null) {
  const [display, setDisplay] = useState<SheetRecord | null>(record);
  if (record && record !== display) setDisplay(record);
  return display;
}

function SheetHeader({ record }: { record: SheetRecord }) {
  const { data, bin } = record;
  const ink = bin ? binMeta(data.kind).ink : data.accentInk;
  const KindIcon = bin ? binMeta(data.kind).Icon : data.icon;
  // A product's long heading carries its blend after the code ("BP-26-001 · Pure biochar").
  const blend = data.code.startsWith(`${data.shortCode} · `) ? data.code.slice(data.shortCode.length + 3) : null;
  const subtitle = [data.date, blend].filter(Boolean).join(" · ");
  return (
    <SlideOverPanel.Header>
      <div className="flex items-center justify-between gap-12">
        <span className="inline-flex min-w-0 items-center gap-6 body-caption" style={{ color: ink }}>
          <KindIcon size={13} weight="bold" className="shrink-0" />
          <span className="truncate">{data.label}</span>
        </span>
        <span className="flex items-center gap-6">
          {bin?.uncarbonized ? <UncarbonizedBadge /> : null}
          <ChainStatusBadge status={data.status} />
        </span>
      </div>
      {/* A bin leads with its name, its code under it (the storage bin sheet's rule); a record with its code and date. */}
      <SlideOverPanel.Title>{bin ? bin.name : data.shortCode}</SlideOverPanel.Title>
      {bin ? <SlideOverPanel.Description>{bin.code}</SlideOverPanel.Description> : subtitle ? <SlideOverPanel.Description>{subtitle}</SlideOverPanel.Description> : null}
    </SlideOverPanel.Header>
  );
}

/** 1: the record sheet. */
export function RecordSheet({ record, actions, onClose }: SheetProps) {
  const display = useDisplayed(record);
  if (!display) return null;
  const figure = display.bin ? null : keyFigure(display);
  const links = recordLinks(display.nodeId, display.nodes, display.edges);
  const flowRows = display.bin ? binFlowRows(display) : [];
  const rest = remainingRows(display, figure);
  return (
    <SlideOverPanel.Root open={record !== null} onOpenChange={(open) => !open && onClose()}>
      <SlideOverPanel.Content size="narrow">
        <SheetHeader record={display} />
        <SlideOverPanel.Body className="flex flex-col gap-24">
          {display.bin ? <StockNowBlock bin={display.bin} /> : figure ? <KeyFigureBlock figure={figure} /> : null}
          {flowRows.length > 0 ? (
            <DetailSection title="In this lineage" divider={false}>
              {flowRows.map((row) => (
                <DetailRow key={row.label}>
                  <DetailField label={row.label} value={row.value} />
                </DetailRow>
              ))}
            </DetailSection>
          ) : null}
          <LinkRows title="Came from" record={display} links={links.from} direction="from" onOpenNode={actions.onOpenNode} />
          <LinkRows title="Went to" record={display} links={links.to} direction="to" onOpenNode={actions.onOpenNode} />
          {rest.length > 0 ? (
            <DetailSection title="Details" divider={false}>
              {rest.map((row) => (
                <DetailRow key={`${row.label}:${row.value}`}>
                  <DetailField label={row.label} value={row.value} />
                </DetailRow>
              ))}
            </DetailSection>
          ) : null}
        </SlideOverPanel.Body>
        <SheetFooterActions record={display} actions={actions} close={onClose} />
      </SlideOverPanel.Content>
    </SlideOverPanel.Root>
  );
}

function stubGeo(facility: { id: string; code: string; name: string }): ChainOfCustodyGeoData {
  return { facility: { ...facility, lat: null, lng: null }, nodes: [], legs: [], warnings: [] };
}

/** A bin is not on the map's stages, so its values record is built here, at the facility. */
function binTraceRecord(record: SheetRecord): TraceRecord {
  const { data, bin } = record;
  const meta = binMeta(data.kind);
  return {
    id: record.nodeId, kind: data.kind, label: data.label, shortCode: data.shortCode, code: data.code,
    date: null, status: data.status ?? null, href: null, drillable: false,
    // A bin named after what it holds says it once, in its title.
    details: data.details.filter((row) => !(row.label === "Holds" && row.value === bin?.name)),
    icon: meta.Icon, accent: meta.accent, accentInk: meta.ink, position: null, positionSource: "facility",
    sub: null, geoCode: bin?.code ?? null,
  };
}

/** 2: the map walk's record values, in the sheet. */
export function MapValuesSheet({
  record,
  actions,
  onClose,
  geo,
  facility,
}: SheetProps & { geo: ChainOfCustodyGeoData | undefined; facility: { id: string; code: string; name: string } | null }) {
  const display = useDisplayed(record);
  if (!display || !facility) return null;
  const mapGraph = mapGraphWithBinRows(display.nodes, display.edges);
  const model = buildTraceModel(mapGraph.nodes, mapGraph.edges, geo ?? stubGeo(facility));
  const traced = model.records.get(display.nodeId);
  // The bin rows the map adds say what "Came from" and "Went to" say below: one place.
  const binLabels = new Set(["Feedstock bin", "Biochar bin", "Product bin"]);
  const values: TraceRecord | null = display.bin
    ? binTraceRecord(display)
    : traced
      ? { ...traced, href: null, drillable: false, details: traced.details.filter((row) => !binLabels.has(row.label)) }
      : null;
  const links = recordLinks(display.nodeId, display.nodes, display.edges);
  const tile = display.bin ? binMeta(display.data.kind) : null;
  return (
    <SlideOverPanel.Root open={record !== null} onOpenChange={(open) => !open && onClose()}>
      <SlideOverPanel.Content size="narrow">
        <SlideOverPanel.Header>
          <div className="flex items-start gap-12">
            <TraceTile
              icon={tile ? tile.Icon : display.data.icon}
              accent={tile ? tile.accent : display.data.accent}
              accentInk={tile ? tile.ink : display.data.accentInk}
              ghost={Boolean(tile)}
            />
            <div className="flex min-w-0 flex-col">
              <span className="body-caption truncate" style={{ color: tile ? tile.ink : display.data.accentInk }}>
                {display.data.label}
                {display.data.date ? <span className="text-[var(--color-text-tertiary)]"> · {display.data.date}</span> : null}
              </span>
              <SlideOverPanel.Title>{display.data.shortCode}</SlideOverPanel.Title>
            </div>
            {display.bin?.uncarbonized ? <UncarbonizedBadge className="ml-auto" /> : null}
          </div>
        </SlideOverPanel.Header>
        <SlideOverPanel.Body className="flex flex-col gap-24">
          {values ? <RecordValues model={model} record={values} /> : null}
          <LinkRows title="Came from" record={display} links={links.from} direction="from" onOpenNode={actions.onOpenNode} variant="walk" />
          <LinkRows title="Went to" record={display} links={links.to} direction="to" onOpenNode={actions.onOpenNode} variant="walk" />
        </SlideOverPanel.Body>
        <SheetFooterActions record={display} actions={actions} close={onClose} />
      </SlideOverPanel.Content>
    </SlideOverPanel.Root>
  );
}

/** 3: the peek beside the node. Light: who, the key figure, where from and to; the sheet is one step away. */
export function RecordPeek({
  record,
  onDetails,
  onTrace,
  onClose,
}: {
  record: SheetRecord;
  onDetails: () => void;
  onTrace?: () => void;
  onClose: () => void;
}) {
  const { data, bin } = record;
  const figure = bin ? null : keyFigure(record);
  const figureText = bin
    ? stockNowText(bin)
    : figure ? [`${figure.wet} wet`, figure.dry ? `${figure.dry} dry` : null].filter(Boolean).join(" · ") : null;
  const links = recordLinks(record.nodeId, record.nodes, record.edges);
  const names = (list: typeof links.from) => list.filter((link) => !link.equipment).map((link) => link.data.shortCode);
  const from = names(links.from);
  const to = names(links.to);
  const summary = (list: string[]) => (list.length > 2 ? `${list.slice(0, 2).join(", ")} and ${list.length - 2} more` : list.join(", "));
  const firstOut = links.to.find((link) => !link.equipment);
  const outMass = bin && firstOut && links.to.length === 1 ? linkMassText(firstOut) : null;
  return (
    <div
      role="dialog"
      aria-label={`${data.label} ${data.shortCode}`}
      onKeyDown={(event) => {
        if (event.key === "Escape") onClose();
      }}
      className="nodrag nopan w-full border-[1.5px] border-[var(--ink)] bg-[var(--paper)] p-12 shadow-[0_2px_12px_rgba(23,6,38,0.12)] md:w-[288px]"
    >
      <div className="flex items-start gap-8">
        <KindTile data={data} />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="body-caption truncate text-[var(--color-text-secondary)]">
            {LINEAGE_NODE_STYLES[data.kind].label}
            {data.date ? ` · ${data.date}` : ""}
          </span>
          <span className="truncate font-mono text-[14px] font-medium text-[var(--color-text-primary)]">{data.shortCode}</span>
        </div>
        <Button variant="noOutline" aria-label="Close" onClick={onClose} {...ICON_BUTTON_TOUCH_PROPS} className={cn(ICON_BUTTON_TOUCH_PROPS.className, "-mt-4 -mr-4")}>
          <XIcon size={14} weight="bold" />
        </Button>
      </div>
      <dl className="mt-10 flex flex-col gap-4 border-t border-[var(--clr-dark-purple-10)] pt-10">
        {figureText ? (
          <div className="flex items-baseline justify-between gap-12">
            <dt className="body-caption shrink-0 text-[var(--color-text-tertiary)]">{bin ? "Stock now" : figure?.label}</dt>
            <dd className="body-small m-0 truncate text-right tabular-nums text-[var(--color-text-primary)]">{figureText}</dd>
          </div>
        ) : null}
        {from.length > 0 ? (
          <div className="flex items-baseline justify-between gap-12">
            <dt className="body-caption shrink-0 text-[var(--color-text-tertiary)]">From</dt>
            <dd className="body-small m-0 truncate text-right text-[var(--color-text-primary)]">{summary(from)}</dd>
          </div>
        ) : null}
        {to.length > 0 ? (
          <div className="flex items-baseline justify-between gap-12">
            <dt className="body-caption shrink-0 text-[var(--color-text-tertiary)]">To</dt>
            <dd className="body-small m-0 truncate text-right text-[var(--color-text-primary)]">
              {summary(to)}
              {outMass ? <span className="text-[var(--color-text-tertiary)]"> · {outMass}</span> : null}
            </dd>
          </div>
        ) : null}
      </dl>
      <div className="mt-12 flex flex-wrap gap-8">
        <Button variant="primary" size="small" className="min-h-44 md:min-h-0" onClick={onDetails}>
          Details
        </Button>
        {data.drillable && onTrace ? (
          <Button variant="default" size="small" className="min-h-44 md:min-h-0" onClick={onTrace}>
            Trace rollback
          </Button>
        ) : null}
      </div>
    </div>
  );
}
