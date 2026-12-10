/**
 * The Emissions tab of a credit batch (epic #1058, design C3c "Source chips"):
 * KPI strip, state chips and sort, then the lines grouped by template group. A
 * row expands as an accordion (From records + Manual entries = Total, then the
 * line comment). The batch page owns the title, dates and breadcrumb; the
 * previous / next pager shows only when the tab was opened from the Emissions list.
 */
"use client";

import { useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { Button, Notice } from "@/components/ui";
import { DeleteConfirmDialog } from "@/components/ui/delete-confirm-dialog";
import { Skeleton } from "@/components/ui/loading-skeleton";
import { useToast } from "@/components/ui/toast";
import {
  useBatchEmissionLines,
  useDeleteEmissionEntry,
  useRestoreEmissionEntry,
  type EmissionBatchScope,
} from "@/hooks/use-emission-entries";
import { useFacilityClock } from "@/hooks/use-facility-context";
import { TRY_AGAIN_LABEL } from "@/lib/copy-utils";
import { formatFacilityDate } from "@/lib/date-utils";
import { toSaveErrorMessage } from "@/lib/stale-version";
import { useBatchLineQuery, useOpenedFromEmissionsList } from "./batch-emissions-query";
import { BatchEmissionsPager } from "./batch-emissions-pager";
import { BatchKpiStrip, LineToolbar, effectiveLineFilter, lineChipLabel, type BatchKpis } from "./batch-emissions-toolbar";
import { EmissionEntryFormPanel } from "./emission-entry-form-panel";
import type { EntryFormMode } from "./manual-entry-form";
import { EmissionLineList, lineRowId } from "./emission-line-list";
import { buildCo2eBalance, notInRemovalLine, type Co2eStored } from "./co2e-balance-model";
import { MUTED } from "./co2e-parts";
import { cn } from "@/lib/utils";
import { GroupFilterLine } from "./co2e-group-filter-line";
import { Co2eWaterfall, type Co2eSelection } from "./co2e-waterfall";
import {
  isOpen,
  lineCounts,
  lineMatches,
  sortLines,
  valueEntries,
  type EmissionBatch,
  type EmissionEntry,
  type EmissionLine,
} from "./emission-line-display";
import { EmissionsUndoBar } from "./emissions-undo-bar";
import { TemplateSetupNotice } from "./template-setup-notice";
import { isEmissionLinesBlocked } from "@/lib/certification/emission-lines-blocked-error";
import { MONTH_PREFIX_LENGTH } from "./emissions-overview-query";

const LIST_SKELETON = "h-320 w-full";

/** `version` is the deleted entry's version, which the restore expects. */
type UndoState = { id: number; line: EmissionLine; entry: EmissionEntry; version: number };
type EntryTarget = { line: EmissionLine; entry: EmissionEntry };

export function batchKpis(lines: EmissionLine[], timeZone: string, today: string): BatchKpis {
  const entries = lines.flatMap(valueEntries).filter(entry => !entry.carriedFromBatchId);
  const month = today.slice(0, MONTH_PREFIX_LENGTH);
  return {
    open: lines.filter(isOpen).length,
    total: lines.length,
    filesMissing: lines.filter((line) => line.state === "missingEvidence").length,
    entriesThisMonth: entries.filter((entry) => formatFacilityDate(new Date(entry.createdAt), timeZone).startsWith(month)).length,
    lastEntryAt: entries.reduce<Date | null>((latest, entry) => {
      const at = new Date(entry.createdAt);
      return !latest || at > latest ? at : latest;
    }, null),
  };
}

interface BatchEmissionsProps {
  facilityId: string;
  batch: EmissionBatch;
  /** The credit batch page is read only: entries and comments show, nothing can be added, edited or deleted. */
  readOnly?: boolean;
  /** Entries are read-only but line comments stay writable (a batch marked as already certified). */
  commentsOpen?: boolean;
  /** Hides the open-work counts (a batch marked as already certified has none). */
  hideOpenWork?: boolean;
  /** The batch's own facility zone when that facility is archived and outside the facility list. */
  timeZone?: string;
  /** CO₂e stored on the batch, for the CO₂e waterfall above the lines (#1723). */
  co2eStored?: Co2eStored;
  /** The last refresh of the batch failed, so its stored CO₂e is out of date: the chart gives way to a notice with this retry. */
  batchRefreshError?: { retry: () => void; busy: boolean };
}

/** Scrolls to a row once React has drawn the change that reveals it; `focusTrigger` also moves focus to the row's accordion button. */
function scrollToRow(id: string, block: ScrollLogicalPosition = "start", focusTrigger = false) {
  requestAnimationFrame(() => setTimeout(() => {
    const row = document.getElementById(id);
    row?.scrollIntoView({ behavior: "smooth", block });
    // The scroll already runs; focusing must not start a second, instant one.
    if (focusTrigger) row?.querySelector<HTMLElement>("button[aria-expanded]")?.focus({ preventScroll: true });
  }, 0));
}

export function BatchEmissions({ facilityId, batch, readOnly = false, commentsOpen = false, hideOpenWork = false, timeZone: zone, co2eStored, batchRefreshError }: BatchEmissionsProps) {
  const scope: EmissionBatchScope = { facilityId, creditBatchId: batch.creditBatchId };
  const toast = useToast();
  const { timeZone } = useFacilityClock(scope.facilityId, { timeZone: zone });
  const today = formatFacilityDate(new Date(), timeZone);
  const fromEmissionsList = useOpenedFromEmissionsList();
  const linesQuery = useBatchEmissionLines(scope);
  const { filter: queryFilter, sort, setFilter, setSort } = useBatchLineQuery();
  // A marked batch hides the Open and File missing chips, so a link to either reads as All.
  const filter = hideOpenWork ? effectiveLineFilter(queryFilter) : queryFilter;
  const [form, setForm] = useState<{ componentId: string; mode: EntryFormMode } | null>(null);
  // `?line=` opens one line on arrival (the Traceability CO₂e records link here).
  const lineParam = useSearchParams()?.get("line") ?? null;
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set(lineParam ? [lineParam] : []));
  const scrolledToParam = useRef(false);
  // The waterfall's selected step: the list below narrows to its template group.
  const [selection, setSelection] = useState<Co2eSelection | null>(null);
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
  const [undo, setUndo] = useState<UndoState | null>(null);
  const [undoing, setUndoing] = useState(false);
  const [stoppedDelete, setStoppedDelete] = useState<EntryTarget | null>(null);
  const [stoppedDeleteError, setStoppedDeleteError] = useState<string | null>(null);
  const deleteEntry = useDeleteEmissionEntry(scope);
  const restoreEntry = useRestoreEmissionEntry(scope);
  const lines = linesQuery.data ?? [];
  const formLine = form ? (lines.find((line) => line.componentId === form.componentId) ?? null) : null;
  const balance = co2eStored ? buildCo2eBalance(lines, co2eStored) : null;
  const selectedGroup = balance?.groups.find((group) => group.key === selection?.groupKey);
  const selectedStepExists =
    selectedGroup?.lines.some((step) => step.componentId === selection?.key)
    || selectedGroup?.notInPreview.some((step) => step.componentId === selection?.key);
  const activeSelection = selection?.groupKey && !selectedStepExists ? null : selection;
  const groupPick = activeSelection?.groupKey ?? null;
  const visible = sortLines(lines.filter((line) => lineMatches(line, filter) && (!groupPick || line.groupKey === groupPick)), sort);
  const setExpandedLine = (line: EmissionLine, open: boolean) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (open) next.add(line.componentId);
      else next.delete(line.componentId);
      return next;
    });
  /** A chart step opens its line below: clear a filter that hides it, open it, scroll to it. */
  const openLine = (componentId: string, focusTrigger = false) => {
    const line = lines.find((candidate) => candidate.componentId === componentId);
    if (!line) return;
    if (!lineMatches(line, filter)) setFilter(null);
    setExpandedLine(line, true);
    scrollToRow(lineRowId(componentId), "start", focusTrigger);
  };
  /** A step narrows the list to its template group and opens its line; the stored or net column, or the step again, shows every group. */
  const selectStep = (next: Co2eSelection | null, { viaKeyboard = false }: { viaKeyboard?: boolean } = {}) => {
    setSelection(next);
    // A keyboard press moves focus with the opened component; a pointer click leaves it where it is.
    if (next?.groupKey) openLine(next.key, viaKeyboard);
  };
  const toggleLine = (line: EmissionLine) => {
    const open = !expanded.has(line.componentId);
    setExpandedLine(line, open);
    if (!open && editingCommentId === line.componentId) setEditingCommentId(null);
  };
  const deleteFailed = (line: EmissionLine, error: unknown) =>
    toSaveErrorMessage(error, `The manual entry on ${line.displayName} was not deleted. Try again.`);
  const removeEntry = async (line: EmissionLine, entry: EmissionEntry) => {
    // A stopped entry cannot be restored against the current template, so it gets no Undo: confirm first.
    if (!entry.counts) {
      setStoppedDeleteError(null);
      setStoppedDelete({ line, entry });
      return;
    }
    try {
      const deleted = await deleteEntry.mutateAsync({ id: entry.id, expectedVersion: entry.version });
      // Undo shows under the row; its button takes focus because the entry's menu is gone.
      setUndo({ id: Date.now(), line, entry, version: deleted.version });
    } catch (error) {
      toast.error(deleteFailed(line, error));
    }
  };
  const confirmStoppedDelete = async () => {
    if (!stoppedDelete) return;
    const { line, entry } = stoppedDelete;
    try {
      await deleteEntry.mutateAsync({ id: entry.id, expectedVersion: entry.version });
      setStoppedDelete(null);
      toast.success(`Manual entry deleted on ${line.displayName}.`);
    } catch (error) {
      setStoppedDeleteError(deleteFailed(line, error));
    }
  };
  const undoLast = async () => {
    if (!undo) return;
    setUndoing(true);
    try {
      await restoreEntry.mutateAsync({ id: undo.entry.id, expectedVersion: undo.version });
      setUndo(null);
    } catch (error) {
      toast.error(toSaveErrorMessage(error, "The change was not undone. Try again."));
    } finally {
      setUndoing(false);
    }
  };
  const undoMessage = undo ? `Manual entry deleted on ${undo.line.displayName}.${undo.entry.documentCount ? " Undo brings back the values and the files." : ""}` : "";
  // Under its row while the row is listed; floating when the delete moved the line out of the filter or off the template.
  const undoInline = !!undo && visible.some((line) => line.componentId === undo.line.componentId);
  const undoBar = undo ? (
    <EmissionsUndoBar key={undo.id} inline={undoInline} message={undoMessage} undoing={undoing} onUndo={() => void undoLast()} onDismiss={() => setUndo(null)} />
  ) : null;
  const counts = lineCounts(lines);
  const retryAction = <Button size="small" variant="default" onClick={() => void linesQuery.refetch()}>{TRY_AGAIN_LABEL}</Button>;
  // The batch read still knows which applications no Removal holds: say it beside a failed or blocked emissions read (#1779).
  const outsideLine = co2eStored ? notInRemovalLine({ notInRemoval: co2eStored.notInRemoval ?? null }) : null;
  const withOutside = (notice: ReactNode) => outsideLine
    ? <div className="flex flex-col gap-8">{notice}<p className={cn("body-small", MUTED)}>{outsideLine}</p></div>
    : notice;
  return (
    <div className="flex min-w-0 flex-col gap-24">
      {fromEmissionsList && (
        <BatchEmissionsPager creditBatchId={scope.creditBatchId} facilityId={scope.facilityId} lineFilter={filter} lineSort={sort} timeZone={timeZone} />
      )}
      {isEmissionLinesBlocked(linesQuery.error) ? withOutside(
        <TemplateSetupNotice
          blocker={linesQuery.error.blocker} facilityId={scope.facilityId} creditBatchId={scope.creditBatchId} readOnly={readOnly}
          retryAction={linesQuery.error.blocker.code === "templateNotFullyRead" ? retryAction : undefined}
        />,
      ) : linesQuery.error && !linesQuery.data ? withOutside(
        <Notice tone="error" action={retryAction}>
          {linesQuery.error.message || "The components could not be loaded."}
        </Notice>,
      ) : linesQuery.isLoading ? (
        <Skeleton className={LIST_SKELETON} />
      ) : (
        <>
          {/* A failed refetch keeps the cached list but not a net drawn from it: say so, and offer another try. */}
          {linesQuery.isError ? withOutside(
            <Notice tone="error" action={retryAction}>
              {linesQuery.error.message || "The components could not be loaded."}
            </Notice>,
          ) : batchRefreshError ? (
            <Notice tone="error" action={<Button size="small" variant="default" busy={batchRefreshError.busy} onClick={batchRefreshError.retry}>{TRY_AGAIN_LABEL}</Button>}>
              The credit batch could not be refreshed, so the CO₂e preview is hidden.
            </Notice>
          ) : balance && <Co2eWaterfall balance={balance} selection={activeSelection} onSelect={selectStep} />}
          <BatchKpiStrip kpis={batchKpis(lines, timeZone, today)} timeZone={timeZone} filter={filter} onFilter={setFilter} hideOpenWork={hideOpenWork} />
          <div
            className="flex flex-col gap-12"
            ref={(element) => {
              if (!element || !lineParam || scrolledToParam.current) return;
              scrolledToParam.current = true;
              scrollToRow(lineRowId(lineParam), "center");
            }}
          >
            <LineToolbar counts={counts} filter={filter} sort={sort} onFilter={setFilter} onSort={setSort} hideOpenWork={hideOpenWork} />
            {groupPick && (
              <GroupFilterLine label={lines.find((line) => line.groupKey === groupPick)?.groupName ?? ""} onClear={() => setSelection(null)} />
            )}
            <EmissionLineList
              lines={visible}
              grouped={sort === "template"}
              scope={scope}
              expanded={expanded}
              editingCommentId={editingCommentId}
              undo={undo && undoInline ? { componentId: undo.line.componentId, bar: undoBar } : null}
              filterLabel={lineChipLabel(filter)}
              onClearFilter={() => setFilter(null)}
              previewInfo={!balance?.hasPreview}
              actions={{
                readOnly,
                commentsOpen,
                toggle: toggleLine,
                form: (line, mode) => setForm({ componentId: line.componentId, mode }),
                comment: (line) => {
                  setExpandedLine(line, true);
                  setEditingCommentId(line.componentId);
                },
                editingComment: (line, editing) => setEditingCommentId(editing ? line.componentId : null),
                deleteEntry: (line, entry) => void removeEntry(line, entry),
              }}
            />
            {undo && !undoInline && undoBar}
          </div>
          <DeleteConfirmDialog
            isOpen={!!stoppedDelete}
            title="Delete this manual entry?"
            message={stoppedDelete ? `The stopped manual entry on ${stoppedDelete.line.displayName} is deleted. It cannot be undone.` : ""}
            onConfirm={() => void confirmStoppedDelete()}
            onCancel={() => setStoppedDelete(null)}
            isPending={deleteEntry.isPending}
            errorMessage={stoppedDeleteError ?? undefined}
          />
          <EmissionEntryFormPanel
            line={formLine}
            mode={form?.mode ?? null}
            batch={batch}
            scope={scope}
            today={today}
            onClose={() => setForm(null)}
            onSaved={(line, warning) => (warning ? toast.warning(warning) : toast.success(`Manual entry saved on ${line.displayName}.`))}
          />
        </>
      )}
    </div>
  );
}
