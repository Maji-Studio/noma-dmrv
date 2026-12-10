/**
 * The read view of a credit batch's emission lines: Line | State | Sources |
 * Total | actions, grouped by template group in template order. Each row is
 * an accordion: the name button (aria-expanded) toggles the body, and the
 * whole header is a larger click target. Add manual entry lives in the row's
 * ⋯ menu, and in the Sources cell as a quiet link while the line has no
 * source yet; the chips, links and the ⋯ menu stay separate controls.
 *
 * A list, not a table, so the row can be one click target and phones can
 * fold the same cells into the name line and one meta line.
 */
"use client";

import { Fragment, type ReactNode } from "react";
import Link from "next/link";
import { CaretDownIcon, CaretRightIcon, ChatTextIcon, DotsThreeVerticalIcon, FunnelSimpleIcon } from "@phosphor-icons/react/dist/ssr";
import { Button, DropdownMenu, EmptyState } from "@/components/ui";
import { ExplanationInfo } from "@/components/ui/explanation-info";
import { InfoHint } from "@/components/ui/tooltip";
import type { EmissionBatchScope } from "@/hooks/use-emission-entries";
import { removalTemplatesSettingsHref, OPEN_REMOVAL_TEMPLATES_LINK_LABEL } from "@/lib/certification/links";
import { cn } from "@/lib/utils";
import { EmissionLineAccordionBody } from "./emission-line-accordion-body";
import { MENU_PULL, PHONE_COLUMNS, QUIET_REASON, ROW_COLUMNS } from "./emission-line-grid";
import { EmissionLineBadge } from "./emission-line-badge";
import {
  addEntryRefusal,
  CO2E_PREVIEW_HINT,
  groupLines,
  hasCo2ePreview,
  lineRecords,
  isCalculatedByRegistry,
  isTotalMissing,
  lineTotalText,
  openRecordsLabel,
  recordsHref,
  valueEntries,
  type EmissionEntry,
  type EmissionLine,
} from "./emission-line-display";
import type { EntryFormMode } from "./manual-entry-form";
import { SourceChips } from "./emission-source-chips";
import { AddEntryLink } from "./emission-line-body-parts";

/** Where a line row sits in the page, for the waterfall and the `?line=` link that scroll to it. */
export const lineRowId = (componentId: string) => `emission-line-${componentId}`;

/**
 * Wide: Line | State | Sources | Total | actions. Phones: the name with its ⋯
 * (on the open row's columns, so it stands over every other ⋯), then one meta
 * line: state, sources and the Total at the content edge.
 */
const ROW_GRID = cn("grid gap-y-6 md:items-center", PHONE_COLUMNS, ROW_COLUMNS);
const ACTION_SIZE = "size-44";
/** The 44px ⋯ centres on the name's first line without making the row taller. */
const MENU_CELL = cn("col-start-3 row-start-1 -my-10 flex justify-end md:my-0 md:col-auto", MENU_PULL);
/**
 * The line name. Phones run it as text (inline flow), so the ⓘ and the comment
 * mark follow its last word when it wraps; wide screens keep one centred flex line.
 */
const NAME_LINE = "relative min-h-24 pl-20 body-small font-medium md:flex md:items-center";
/**
 * The caret hangs in the name's inset in a 24px box. Phones sit that box on the
 * text: its bottom 5px under the baseline puts its centre on the letters' centre.
 */
const CARET_BOX = "-ml-20 mr-6 inline-flex h-24 items-center align-[-5px] text-[var(--color-text-tertiary)]";
/** The ⓘ and the comment mark after the name, on the caret's centre line; raised above the toggle so the ⓘ takes its own press. */
const NAME_MARK = "relative ml-2 inline-flex shrink-0 align-[-5px]";
/** Every cell of the phone meta line is one 28px line high, so state, sources and Total share a centre. */
const META_CELL = "max-md:flex max-md:min-h-28 max-md:items-center";

export interface LineActions {
  /** A read-only batch: entries and comments show, nothing offers to add, edit or delete. */
  readOnly?: boolean;
  /** Comments stay writable on a read-only batch. */
  commentsOpen?: boolean;
  toggle: (line: EmissionLine) => void;
  form: (line: EmissionLine, mode: EntryFormMode) => void;
  /** Expands the row and opens its comment editor. */
  comment: (line: EmissionLine) => void;
  editingComment: (line: EmissionLine, editing: boolean) => void;
  deleteEntry: (line: EmissionLine, entry: EmissionEntry) => void;
}

/** The Undo bar of a deleted entry, shown under that row. */
export interface RowUndo { componentId: string; bar: ReactNode }

interface EmissionLineListProps {
  lines: EmissionLine[];
  grouped: boolean;
  scope: EmissionBatchScope;
  actions: LineActions;
  expanded: ReadonlySet<string>;
  editingCommentId: string | null;
  undo: RowUndo | null;
  /** Label of the active state chip, for the filtered empty state. */
  filterLabel: string | null;
  onClearFilter: () => void;
  /** False while the waterfall above already explains the preview with its own (i). */
  previewInfo?: boolean;
}

export function EmissionLineList({ lines, grouped, scope, actions, expanded, editingCommentId, undo, filterLabel, onClearFilter, previewInfo = true }: EmissionLineListProps) {
  if (!lines.length) {
    return (
      <div className="bg-[var(--paper)] p-16 [border:var(--panel-border)]">
        <EmptyState
          padding="sm"
          icon={<FunnelSimpleIcon size={32} />}
          title={filterLabel ? `No components in "${filterLabel}"` : "No components"}
          description={filterLabel ? "Clear the filter to see every component of this credit batch." : undefined}
          action={filterLabel ? <Button variant="default" onClick={onClearFilter}>Show all components</Button> : undefined}
        />
      </div>
    );
  }
  const row = (line: EmissionLine, showGroup: boolean) => (
    <LineRow
      key={line.componentId}
      line={line}
      showGroup={showGroup}
      scope={scope}
      actions={actions}
      expanded={expanded.has(line.componentId)}
      editingComment={editingCommentId === line.componentId}
      undoBar={undo?.componentId === line.componentId ? undo.bar : null}
    />
  );
  return (
    <div className="bg-[var(--paper)] [border:var(--panel-border)]">
      <div className={cn(ROW_GRID, "hidden bg-[var(--sea)] px-16 py-10 body-small font-medium text-[var(--color-text-secondary)] md:grid")}>
        <span aria-hidden="true">Component</span>
        <span aria-hidden="true">State</span>
        <span aria-hidden="true">Sources</span>
        <span className="inline-flex items-center justify-end gap-2">
          <span aria-hidden="true">Total</span>
          {/* The CO₂e preview first shows in this column: the (i) says once where it comes from (#1722), unless the waterfall's headline already does. */}
          {previewInfo && hasCo2ePreview(lines) && <ExplanationInfo title="CO₂e preview" hint={CO2E_PREVIEW_HINT} />}
        </span>
        <span />
      </div>
      <ul aria-label="Components">
        {grouped
          ? groupLines(lines).map((group) => (
              <Fragment key={group.key}>
                <li className="px-16 pt-16 pb-4 body-caption font-medium text-[var(--color-text-tertiary)] [border-top:var(--row-divider)] first:[border-top:none]">
                  {group.label}
                </li>
                {group.lines.map((line) => row(line, false))}
              </Fragment>
            ))
          : lines.map((line) => row(line, true))}
      </ul>
    </div>
  );
}

interface LineRowProps {
  line: EmissionLine;
  showGroup: boolean;
  scope: EmissionBatchScope;
  actions: LineActions;
  expanded: boolean;
  editingComment: boolean;
  undoBar: ReactNode;
}

function LineRow({ line, showGroup, scope, actions, expanded, editingComment, undoBar }: LineRowProps) {
  const total = lineTotalText(line);
  const quietTotal = isTotalMissing(line);
  const reasonTotal = isCalculatedByRegistry(line.records) && !line.total;
  const bodyId = `line-body-${line.componentId}`;
  const Caret = expanded ? CaretDownIcon : CaretRightIcon;
  return (
    <li id={lineRowId(line.componentId)} className="scroll-mt-24 [border-top:var(--row-divider)]">
      <div
        onClick={() => actions.toggle(line)}
        className={cn(
          "group cursor-pointer px-16 py-12",
          "hover:bg-[var(--row-hover-bg-solid)]",
          ROW_GRID,
        )}
      >
        <div className="col-span-2 col-start-1 row-start-1 min-w-0 md:col-span-1">
          {/*
            The name runs as text, so the ⓘ and the comment mark follow its last
            word when it wraps. The toggle is a native button laid over the name;
            the ⓘ sits above it and opens on its own press.
          */}
          <div className={NAME_LINE}>
            <button
              type="button"
              aria-label={line.displayName}
              aria-expanded={expanded}
              aria-controls={bodyId}
              onClick={(event) => {
                event.stopPropagation();
                actions.toggle(line);
              }}
              // 44px tall on a one-line name; the whole row toggles too.
              className="absolute inset-x-0 -inset-y-10"
            />
            <span aria-hidden="true" className={CARET_BOX}>
              <Caret size={14} weight="bold" />
            </span>
            <span aria-hidden="true" className="underline-offset-4 group-hover:underline">{line.displayName}</span>
            {line.description && (
              <span className={NAME_MARK} onClick={(event) => event.stopPropagation()}>
                <InfoHint label={`More about ${line.displayName}`}>
                  <span className="whitespace-pre-line">{line.description}</span>
                </InfoHint>
              </span>
            )}
            {line.comment && (
              <span className={cn(NAME_MARK, "min-h-24 items-center px-4")}>
                <ChatTextIcon size={14} aria-hidden="true" className="text-[var(--color-text-tertiary)]" />
                <span className="sr-only">Has a comment</span>
              </span>
            )}
          </div>
          {showGroup && <span className="block pl-20 body-caption text-[var(--color-text-tertiary)]">{line.groupName}</span>}
        </div>
        {/* Phones: one meta line under the name; wide, its cells join the row's columns. */}
        <div className="col-span-3 col-start-1 row-start-2 flex min-w-0 items-start gap-x-12 pl-20 max-md:flex-wrap md:contents">
          <div className={cn(META_CELL, "max-md:shrink-0 md:col-start-2 md:row-start-1 md:self-center")}>
            <EmissionLineBadge state={line.state} />
          </div>
          {/* Phones: never narrower than its widest source, so it wraps instead of running under the Total. */}
          <div className={cn(META_CELL, "max-md:flex-1 md:col-start-3 md:row-start-1 md:min-w-0")}>
            {line.state === "needsSetup" ? (actions.readOnly ? null : (
              <Link
                href={removalTemplatesSettingsHref(scope.facilityId)}
                onClick={(event) => event.stopPropagation()}
                className="body-caption text-[var(--color-text-secondary)] underline underline-offset-4 hover:text-[var(--color-text-primary)]"
              >
                {OPEN_REMOVAL_TEMPLATES_LINK_LABEL}
              </Link>
            )) : (
              <SourceChips
                line={line}
                ids={scope}
                onEntries={() => !expanded && actions.toggle(line)}
                readOnly={actions.readOnly}
                emptyAction={!actions.readOnly && !addEntryRefusal(line) ? <AddEntryLink line={line} onAdd={() => actions.form(line, { kind: "add" })} /> : undefined}
              />
            )}
          </div>
          <div
            className={cn(
              "text-right body-small font-medium tabular-nums md:col-start-4 md:row-start-1 md:self-center",
              quietTotal && "font-normal text-[var(--color-text-tertiary)]",
              // A reason is a sentence, not a figure: quiet; it wraps on two lines in the Total column and, on phones, sits on its own line.
              reasonTotal && cn(QUIET_REASON, "md:max-w-[14ch] md:justify-self-end max-md:basis-full max-md:text-left max-md:whitespace-normal"),
              // Phones drop a missing Total (the state beside it already says so) and,
              // while the row is open, the Total the sources table below states.
              quietTotal || expanded ? "max-md:hidden" : cn(META_CELL, reasonTotal ? "max-md:justify-start" : "max-md:ml-auto max-md:justify-end max-md:whitespace-nowrap"),
            )}
          >
            {total}
          </div>
        </div>
        <div className="contents md:col-start-5 md:flex md:items-center md:justify-end" onClick={(event) => event.stopPropagation()}>
          <RowMenu line={line} scope={scope} actions={actions} />
        </div>
      </div>
      {undoBar}
      {expanded && (
        <EmissionLineAccordionBody
          id={bodyId}
          line={line}
          scope={scope}
          editingComment={editingComment}
          readOnly={actions.readOnly}
          commentsOpen={actions.commentsOpen}
          onEditingComment={(editing) => actions.editingComment(line, editing)}
          onForm={(mode) => actions.form(line, mode)}
          onDeleteEntry={actions.deleteEntry}
        />
      )}
    </li>
  );
}

/** The row menu: Add (or Edit) manual entry, the records page, Open Removal templates, the comment. */
function RowMenu({ line, scope, actions }: { line: EmissionLine; scope: EmissionBatchScope; actions: LineActions }) {
  const records = lineRecords(line);
  const entry = actions.readOnly ? null : entryMenuItem(line, actions.form);
  const upstream = records ? (
    <DropdownMenu.Item key="open" render={<Link href={recordsHref(records, scope)} />}>
      {openRecordsLabel(records)}
    </DropdownMenu.Item>
  ) : null;
  const setup = line.state === "needsSetup" && !actions.readOnly ? (
    <DropdownMenu.Item key="setup" render={<Link href={removalTemplatesSettingsHref(scope.facilityId)} />}>
      {OPEN_REMOVAL_TEMPLATES_LINK_LABEL}
    </DropdownMenu.Item>
  ) : null;
  const comment = (!actions.readOnly || actions.commentsOpen) && line.state !== "needsSetup" && !line.removedFromTemplate ? (
    <DropdownMenu.Item key="comment" onClick={() => actions.comment(line)}>
      {line.comment ? "Edit comment" : "Add comment"}
    </DropdownMenu.Item>
  ) : null;
  const items = [entry, upstream, setup, comment].filter(Boolean);
  if (!items.length) return null;
  return (
    <span className={MENU_CELL}>
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        render={
          <Button
            variant="noOutline"
            size="icon"
            aria-label={`Actions for ${line.displayName}`}
            className={cn(ACTION_SIZE, "text-[var(--color-text-tertiary)] hover:text-[var(--color-text-primary)]")}
          />
        }
      >
        <DotsThreeVerticalIcon size={20} weight="bold" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Content className="max-w-[280px]">{items}</DropdownMenu.Content>
    </DropdownMenu.Root>
    </span>
  );
}

/** Add manual entry, or Edit manual entry on a one-entry line that holds its entry. */
function entryMenuItem(line: EmissionLine, onForm: LineActions["form"]): ReactNode {
  if (line.entryPolicy === "none" || line.state === "needsSetup") return null;
  const single = line.entryPolicy === "single" ? valueEntries(line).find(entry => !entry.carriedFromBatchId) : undefined;
  if (single) {
    return <DropdownMenu.Item key="entry" onClick={() => onForm(line, { kind: "edit", entry: single })}>Edit manual entry</DropdownMenu.Item>;
  }
  if (addEntryRefusal(line)) return null;
  return <DropdownMenu.Item key="entry" onClick={() => onForm(line, { kind: "add" })}>Add manual entry</DropdownMenu.Item>;
}
