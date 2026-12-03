/**
 * The sources table of an open line: every part that adds to the line is one
 * row, records first, then the manual entries, then the Total when two or
 * more parts add up. It runs on the row's own column grid, so Date sits under
 * State, Files and note under Sources, Amount under Total and each entry's ⋯
 * under the row's ⋯. "Manual entries" names the group once; the rows under it
 * are told apart by their dates. Phones fold the date under the source and
 * the files and note under the row.
 */
"use client";

import { PencilSimpleIcon } from "@phosphor-icons/react/dist/ssr";
import type { ReactNode } from "react";
import { ServerError } from "@/components/forms/server-error";
import { Button } from "@/components/ui";
import type { EmissionBatchScope } from "@/hooks/use-emission-entries";
import { cn } from "@/lib/utils";
import { EntryEvidence, ICON, RecordsSourceLink, entryAmount, lineBodyModel, useEntryActions } from "./emission-line-body-parts";
import { ExplanationInfo } from "@/components/ui/explanation-info";
import { CO2E_SEPARATOR, hasRecordsFigure, recordsMassNote, isCalculatedByRegistry, isCountedElsewhere, isRecordsGap, recordsFigureText, splitCo2ePreview, withCo2ePreview, type EmissionEntry, type EmissionLine, type LineRecords } from "./emission-line-display";
import { CountedOnLink } from "./emission-source-chips";
import { LateEntryStatus, useDestinationNamesBatch } from "./late-entry-status";
import { EntryMenu, entryDateText, stoppedEntryMessage, useStoppedEntry } from "./emission-ledger-entries";
import { MENU_PULL, NAME_INSET, QUIET_REASON, TABLE_ROW } from "./emission-line-grid";
import { LineFileDialogs, LineFileEvidence, useLineFileSlot, type LineFile } from "./emission-line-file-slot";
import type { EntryFormMode } from "./manual-entry-form";

const CELL_Y = "py-10";
const SOURCE_CELL = cn("col-start-1 row-start-1 flex min-w-0 flex-col", CELL_Y, NAME_INSET);
const DATE_CELL = cn("hidden md:col-start-2 md:row-start-1 md:block body-small text-[var(--color-text-secondary)]", CELL_Y);
const AMOUNT_CELL = cn("col-start-2 row-start-1 md:col-start-4 flex flex-col items-end text-right body-small tabular-nums", CELL_Y);
/** The ⋯ centres on the first text line without making the row taller. */
const MENU_CELL = cn("col-start-3 row-start-1 md:col-start-5 -mt-2 -mb-12 flex justify-end self-start", MENU_PULL);
/** Phones: a full-width line under the row; wide: the Sources column. */
const DETAIL_CELL = cn("col-span-2 col-start-1 row-start-2 min-w-0 pb-10 md:col-span-1 md:col-start-3 md:row-start-1 md:pb-0", NAME_INSET, "md:pl-0", "md:py-10");
const DIVIDER = "[border-top:var(--row-divider)]";
const RECORDS_DATE = "Whole credit batch";

/**
 * The batch's own records row (when it has records or some no Removal holds), then one row per trip another
 * batch carries: each trip keeps its own zero figure, in the transport unit, so a missing local reading never blanks it.
 */
function recordRows(records: LineRecords): { key: string; records: LineRecords }[] {
  const trips = records.tripsCountedOn?.length
    ? records.tripsCountedOn.map(trip => ({ key: trip.key, batch: trip, figure: trip.figure }))
    : (records.countedOn ?? []).map(batch => ({ key: batch.creditBatchId, batch, figure: { magnitude: "0", unit: records.figure?.unit ?? "" } }));
  if (!trips.length) return [{ key: "own", records }];
  const own = records.count || records.notHeld?.length ? [{ key: "own", records: { ...records, countedOn: undefined, tripsCountedOn: undefined } }] : [];
  return [...own, ...trips.map(({ key, batch, figure }) => ({
    key: `trip-${key}`,
    records: { ...records, count: 0, notHeld: undefined, awaitingFirstSend: undefined, figure: { ...figure, magnitude: "0" }, countedOn: [batch], tripsCountedOn: undefined },
  }))];
}

interface SourcesTableProps {
  line: EmissionLine;
  scope: EmissionBatchScope;
  model: ReturnType<typeof lineBodyModel>;
  readOnly?: boolean;
  onForm: (mode: EntryFormMode) => void;
  onDeleteEntry: (line: EmissionLine, entry: EmissionEntry) => void;
}

export function SourcesTable({ line, scope, model, readOnly = false, onForm, onDeleteEntry }: SourcesTableProps) {
  const { records } = model;
  const entryCount = model.values.length + model.stopped.length;
  const groupLabel = entryCount > 1 ? "Manual entries" : "Manual entry";
  return (
    <div role="table" aria-label={`Sources of ${line.displayName}`} className="flex flex-col">
      <div role="row" className={cn(TABLE_ROW, "body-small font-medium text-[var(--color-text-secondary)]")}>
        <span role="columnheader" className={cn("col-start-1 row-start-1 pb-6", NAME_INSET)}>Source</span>
        <span role="columnheader" className="hidden pb-6 md:col-start-2 md:row-start-1 md:block">Date</span>
        <span role="columnheader" className="hidden pb-6 md:col-start-3 md:row-start-1 md:block">Files and note</span>
        <span role="columnheader" className="col-start-2 row-start-1 pb-6 text-right md:col-start-4">Amount</span>
        <span role="columnheader" className="col-start-3 row-start-1 md:col-start-5"><span className="sr-only">Actions</span></span>
      </div>
      {records && recordRows(records).map((row) => (
        <RecordsRow key={row.key} line={line} records={row.records} scope={scope} readOnly={readOnly} />
      ))}
      {model.values.map((entry, index) => (
        <EntryRow
          key={entry.id}
          line={line}
          entry={entry}
          scope={scope}
          groupLabel={index === 0 ? groupLabel : null}
          readOnly={readOnly || !!entry.carriedFromBatchId}
          onEdit={() => onForm({ kind: "edit", entry })}
          onDelete={() => onDeleteEntry(line, entry)}
        />
      ))}
      {model.stopped.map((entry, index) => (
        <StoppedRow
          key={entry.id}
          line={line}
          entry={entry}
          scope={scope}
          groupLabel={!model.values.length && index === 0 ? groupLabel : null}
          canEnterAgain={model.takesEntries && !readOnly && !entry.carriedFromBatchId}
          readOnly={readOnly || !!entry.carriedFromBatchId}
          onEnterAgain={() => onForm({ kind: "again", entry })}
          onDelete={() => onDeleteEntry(line, entry)}
        />
      ))}
      {model.showTotal && (
        <div role="row" className={cn(TABLE_ROW, "[border-top:var(--hair-2)]")}>
          <span role="rowheader" className={cn(CELL_Y, NAME_INSET, "col-start-1 row-start-1 body-small font-medium md:col-start-3 md:pl-0 md:text-right")}>Total</span>
          <span role="cell" className={cn(AMOUNT_CELL, model.totalMissing ? "text-[var(--color-text-tertiary)]" : !line.total && isCalculatedByRegistry(line.records) ? QUIET_REASON : "font-medium")}>{model.totalText && <AmountText text={model.totalText} />}</span>
        </div>
      )}
    </div>
  );
}

/**
 * "480 t·km · 111.8 kg CO₂e": on phones the CO₂e part drops under the figure, as in the collapsed row; wide screens keep one line.
 * `figureNote` is what the figure is of: it sits right under the figure, before the CO₂e on phones so it never reads as qualifying the CO₂e,
 * and beneath the one-line amount on wide screens.
 */
function AmountText({ text, figureNote }: { text: string; figureNote?: string | null }) {
  const { figure, co2e } = splitCo2ePreview(text);
  if (!figureNote) {
    if (!co2e) return <span>{text}</span>;
    return (
      <span>
        {figure}
        <span className="hidden md:inline">{CO2E_SEPARATOR}</span>
        <span className="block md:inline">{co2e}</span>
      </span>
    );
  }
  return (
    <span className="flex flex-col items-end md:flex-row md:flex-wrap md:justify-end">
      <span className="order-1">{figure}</span>
      {co2e && <span className="order-3 hidden whitespace-pre md:inline">{CO2E_SEPARATOR}</span>}
      <span className="body-caption order-2 text-[var(--color-text-tertiary)] md:order-4 md:basis-full">{figureNote}</span>
      {co2e && <span className="order-3">{co2e}</span>}
    </span>
  );
}

/** A records row. A component with a proof setting of one file per credit batch holds that file here, like an entry holds its own. */
function RecordsRow({ line, records, scope, readOnly }: { line: EmissionLine; records: LineRecords; scope: EmissionBatchScope; readOnly: boolean }) {
  // Counted elsewhere: the file belongs to the batch that counts the records.
  const lineFile = isCountedElsewhere(records) ? null : line.lineFile;
  const note = recordsMassNote(line, records);
  const amount = (
    <span role="cell" className={cn(AMOUNT_CELL, isRecordsGap(records) && "text-[var(--color-text-tertiary)]", isCalculatedByRegistry(records) && QUIET_REASON)}>
      <AmountText text={hasRecordsFigure(records) ? withCo2ePreview(line, records.figure) : recordsFigureText(records)} figureNote={note?.inline} />
    </span>
  );
  return (
    <div role="row" className={cn(TABLE_ROW, DIVIDER)}>
      <span role="cell" className={SOURCE_CELL}>
        <span className="flex flex-wrap items-center gap-x-4">
          <RecordsSourceLink records={records} scope={scope} className="self-start" readOnly={readOnly} />
          {note && <ExplanationInfo title={line.displayName} hint={note.hint} />}
        </span>
        <span className="body-small text-[var(--color-text-secondary)] md:hidden">{RECORDS_DATE}</span>
      </span>
      <span role="cell" className={DATE_CELL}>{RECORDS_DATE}</span>
      {lineFile ? <RecordsFileCells line={line} lineFile={lineFile} scope={scope} readOnly={readOnly} amount={amount} /> : amount}
    </div>
  );
}

/** Files, Amount, then the ⋯, in the column headers' order. */
function RecordsFileCells({ line, lineFile, scope, readOnly, amount }: { line: EmissionLine; lineFile: LineFile; scope: EmissionBatchScope; readOnly: boolean; amount: ReactNode }) {
  const slot = useLineFileSlot(line, lineFile, scope, readOnly);
  return (
    <>
      <span role="cell" className={DETAIL_CELL}>
        <LineFileEvidence line={line} lineFile={lineFile} scope={scope} slot={slot} />
      </span>
      {amount}
      <span role="cell" className={MENU_CELL}>
        {slot.items.length > 0 && <EntryMenu label={`Actions for the records, ${line.displayName}`} items={slot.items} />}
      </span>
      <LineFileDialogs line={line} lineFile={lineFile} slot={slot} />
    </>
  );
}

/** The Source cell of an entry: the group name on the first entry, the date on phones. */
function EntrySource({ groupLabel, dateText, muted }: { groupLabel: string | null; dateText: string; muted?: boolean }) {
  return (
    <span role="cell" className={SOURCE_CELL}>
      {groupLabel && (
        <span className={cn("inline-flex items-center gap-6 body-small", muted && "text-[var(--color-text-tertiary)]")}>
          <PencilSimpleIcon size={ICON} aria-hidden="true" className="shrink-0" />
          {groupLabel}
        </span>
      )}
      <span className="body-small text-[var(--color-text-secondary)] md:hidden">
        {dateText}
      </span>
    </span>
  );
}

function EntryRow({ line, entry, scope, groupLabel, readOnly, onEdit, onDelete }: {
  line: EmissionLine;
  entry: EmissionEntry;
  scope: EmissionBatchScope;
  groupLabel: string | null;
  readOnly: boolean;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const actions = useEntryActions(onEdit, onDelete);
  const dateText = entryDateText(line, entry);
  const { figures, detail } = entryAmount(entry, line);
  // The destination line may already name the batch that counts the entry: then only it shows.
  const namedByStatus = useDestinationNamesBatch(entry, scope.facilityId, entry.countedOn?.code ?? "");
  return (
    <div role="row" className={cn(TABLE_ROW, DIVIDER)}>
      <EntrySource groupLabel={groupLabel} dateText={dateText} />
      <span role="cell" className={DATE_CELL}>{dateText}</span>
      <span role="cell" className={DETAIL_CELL}>
        <EntryEvidence entry={entry} filePolicy={line.filePolicy} scope={scope} actions={actions} readOnly={readOnly} />
        {entry.countedOn && !namedByStatus && <CountedOnLink batch={entry.countedOn} facilityId={scope.facilityId} wrap />}
        {entry.carriedFromBatchId && (
          <span className="body-caption text-[var(--color-text-secondary)]">
            {/* The entry facts carry the origin batch id, not its code: the link reads "another credit batch" until they do. */}
            <CountedOnLink batch={{ creditBatchId: entry.carriedFromBatchId, code: entry.carriedFromBatchCode ?? null }} facilityId={scope.facilityId} prefix="Recorded on" wrap />
          </span>
        )}
        <LateEntryStatus entry={entry} facilityId={scope.facilityId} className="pt-4" readOnly={readOnly} withDestination={!entry.carriedFromBatchId} />
      </span>
      <span role="cell" className={AMOUNT_CELL}>
        {figures.map((figure) => <AmountText key={figure} text={figure} />)}
        {/* How a mass × distance figure was made, under the figure it explains. */}
        {detail && <span className="body-caption text-[var(--color-text-tertiary)]">{detail}</span>}
      </span>
      <span role="cell" className={MENU_CELL}>
        {!readOnly && <EntryMenu label={`Actions for the manual entry, ${dateText}`} items={actions.items} />}
      </span>
    </div>
  );
}

function StoppedRow({ line, entry, scope, groupLabel, canEnterAgain, readOnly, onEnterAgain, onDelete }: {
  line: EmissionLine;
  entry: EmissionEntry;
  scope: EmissionBatchScope;
  groupLabel: string | null;
  canEnterAgain: boolean;
  readOnly: boolean;
  onEnterAgain: () => void;
  onDelete: () => void;
}) {
  const { confirmEntry, confirming, error } = useStoppedEntry(line, entry, scope);
  const dateText = entryDateText(line, entry);
  const { figures } = entryAmount(entry);
  return (
    <div role="row" className={cn(TABLE_ROW, DIVIDER)}>
      <EntrySource groupLabel={groupLabel} dateText={dateText} muted />
      <span role="cell" className={cn(DATE_CELL, "text-[var(--color-text-tertiary)]")}>{dateText}</span>
      <span role="cell" className={cn(DETAIL_CELL, "flex flex-col items-start gap-8")}>
        <span className="body-caption text-[var(--st-wait)]">{stoppedEntryMessage(entry, canEnterAgain, readOnly)}</span>
        {!readOnly && entry.canConfirm && <Button size="small" variant="primary" busy={confirming} onClick={() => void confirmEntry()}>Confirm</Button>}
        {!readOnly && !entry.canConfirm && canEnterAgain && <Button size="small" variant="primary" onClick={onEnterAgain}>Enter again</Button>}
        {error && <ServerError message={error} />}
      </span>
      <span role="cell" className={cn(AMOUNT_CELL, "text-[var(--color-text-tertiary)] line-through")}>
        {figures.map((figure) => <span key={figure}>{figure}</span>)}
      </span>
      <span role="cell" className={MENU_CELL}>
        {!readOnly && <EntryMenu label={`Actions for the stopped manual entry, ${dateText}`} items={[{ label: "Delete", onSelect: onDelete, destructive: true }]} />}
      </span>
    </div>
  );
}
