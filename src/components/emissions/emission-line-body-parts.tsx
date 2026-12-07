/**
 * Pieces of an open line row: what the body reads off a line, the one quiet
 * action style for every in-body verb (and the row's empty Sources cell),
 * the records link that names its count, an entry's files and note, its
 * Add file panel, and the setup and review notices.
 */
"use client";

import { useState, type MouseEvent, type ReactNode } from "react";
import Link from "next/link";
import { ArrowUpRightIcon, ClockIcon, FileIcon, PlusIcon, WarningIcon } from "@phosphor-icons/react/dist/ssr";
import { ServerError } from "@/components/forms/server-error";
import { Button, Notice } from "@/components/ui";
import { INLINE_HIT_AREA, PHONE_TOUCH_TARGET } from "@/components/ui/touch-target";
import type { EmissionBatchScope } from "@/hooks/use-emission-entries";
import { removalTemplateSetupHref, removalTemplatesSettingsHref, DECIDE_LINES_LINK_LABEL, OPEN_REMOVAL_TEMPLATES_LINK_LABEL } from "@/lib/certification/links";
import { localEntryFileMissing } from "@/lib/certification/emission-entry-evidence";
import { entryFigures } from "@/lib/certification/late-entry-figures";
import type { FilePolicy } from "@/lib/isometric/template-observations/file-policies";
import { cn } from "@/lib/utils";
import { EntryFileUpload, useEntryFiles } from "./emission-entry-files";
import {
  NEEDS_SETUP_COPY,
  addEntryRefusal,
  formatFigure,
  hasRecordsFigure,
  isCalculatedByRegistry,
  isCountedElsewhere,
  isRecordsGap,
  lineRecords,
  lineTotalText,
  openSourceLabel,
  recordsHref,
  recordsText,
  recordsSourceText,
  recordsStatusText,
  waitingRecordLink,
  stoppedEntries,
  valueEntries,
  withCo2ePreview,
  type EmissionEntry,
  type EmissionFigure,
  type EmissionLine,
  type LineRecords,
} from "./emission-line-display";
import type { EntryMenuItem } from "./emission-ledger-entries";
import { CENTRED_HIT_AREA } from "@/components/ui/touch-target";
import { CountedOnLink, SOURCE_ICON } from "./emission-source-chips";
import { WaitStatus } from "./late-entry-status";

export const ICON = 14;

/** An entry re-entered after its Removal was sent: it counts once the Removal is resubmitted. */
export const WAITING_FOR_RESUBMIT_LABEL = "Waiting for resubmit";

/** The sent original is retired and its replacement is not sent yet. */
export function isWaitingForResubmit(entry: Pick<EmissionEntry, "heldForRemovalId" | "sentByRemovalId">): boolean {
  return !!entry.heldForRemovalId && !entry.sentByRemovalId;
}

/** What the body reads off a line before laying it out. */
export function lineBodyModel(line: EmissionLine) {
  const records = lineRecords(line);
  const values = valueEntries(line);
  const stopped = stoppedEntries(line);
  const hasSomething = !!records || values.length > 0 || stopped.length > 0;
  const recordsCount = hasRecordsFigure(records) ? 1 : 0;
  return {
    records,
    values,
    stopped,
    takesEntries: line.entryPolicy !== "none",
    /** No records source and no entries: the body says so in one sentence (the row's Sources cell holds Add). */
    nothingYet: !hasSomething && line.state !== "needsSetup",
    /** Add manual entry inside the body, only when the Sources cell shows chips instead of the link. */
    canAddInBody: hasSomething && !addEntryRefusal(line),
    /** The Total repeats the one part when only one part counts, so it shows from two parts up. */
    showTotal: recordsCount + values.length > 1 && lineTotalText(line) !== null,
    totalText: lineTotalText(line),
    totalMissing: !line.total && !isCalculatedByRegistry(line.records) && line.state !== "confirmedZero",
    reviewWithoutEntries: line.state === "needsReview" && !stopped.length,
  };
}

const QUIET_ACTION = cn(
  CENTRED_HIT_AREA,
  "inline-flex min-h-28 items-center gap-6 text-left body-small font-medium text-[var(--color-text-interaction-primary)] underline decoration-[color:var(--color-border-primary)] underline-offset-4 hover:decoration-current",
);

/** The one tertiary action style: text with a quiet underline, an optional leading icon. */
export function QuietAction({ children, icon, onClick, label, expanded, controls, className }: {
  children: ReactNode;
  icon?: ReactNode;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  /** Accessible name when the visible text needs the line's name too. */
  label?: string;
  expanded?: boolean;
  controls?: string;
  className?: string;
}) {
  return (
    <button type="button" aria-label={label} aria-expanded={expanded} aria-controls={controls} onClick={onClick} className={cn(QUIET_ACTION, className)}>
      {icon}
      {children}
    </button>
  );
}

/** Add manual entry as a quiet action: the row's empty Sources cell and the body's action group. */
export function AddEntryLink({ line, onAdd, className }: { line: EmissionLine; onAdd: () => void; className?: string }) {
  return (
    <QuietAction
      label={`Add manual entry on ${line.displayName}`}
      icon={<PlusIcon size={ICON} weight="bold" aria-hidden="true" />}
      onClick={(event) => {
        event.stopPropagation();
        onAdd();
      }}
      className={className}
    >
      Add manual entry
    </QuietAction>
  );
}

/** "3 production runs" as the link to them, with the source icon (counted elsewhere: the first counting batch, so pass one batch per row); a source that holds nothing reads in warning ink. */
export function RecordsSourceLink({ records, scope, className, readOnly = false }: { records: LineRecords; scope: EmissionBatchScope; className?: string; readOnly?: boolean }) {
  const SourceIcon = SOURCE_ICON[records.source];
  if (isCountedElsewhere(records)) {
    return (
      <span className={cn("inline-flex min-h-24 items-baseline gap-6 body-small text-[var(--color-text-primary)]", className)}>
        <SourceIcon size={ICON} aria-hidden="true" className="shrink-0 self-center" />
        {records.countedOn[0] && <CountedOnLink batch={records.countedOn[0]} facilityId={scope.facilityId} wrap />}
      </span>
    );
  }
  const gap = isRecordsGap(records);
  const text = recordsSourceText(records);
  const status = recordsStatusText(records, readOnly);
  const split = text.lastIndexOf(" ") + 1;
  const single = waitingRecordLink(records, scope.facilityId);
  const href = single?.href ?? recordsHref(records, scope);
  // Past the list's exact-id cap there is no honest link: the count reads as plain text.
  if (!href) {
    return (
      <span className={cn("inline-flex min-h-24 items-baseline gap-6 body-small text-[var(--color-text-primary)]", className)}>
        <SourceIcon size={ICON} aria-hidden="true" className="shrink-0 self-center" />
        {text}
      </span>
    );
  }
  const link = (
    <Link
      href={href}
      aria-label={`${text}. ${single?.label ?? openSourceLabel(records.source)}`}
      className={cn(
        "inline-flex min-h-24 items-baseline gap-6 body-small underline decoration-[color:var(--color-border-primary)] underline-offset-4 hover:decoration-current",
        status && INLINE_HIT_AREA,
        gap ? "text-[var(--st-wait)]" : "text-[var(--color-text-primary)]",
        !status && className,
      )}
    >
      <SourceIcon size={ICON} aria-hidden="true" className="shrink-0 self-center" />
      <span>
        {text.slice(0, split)}
        {/* The last word keeps the arrow, so a wrap never strands it alone. */}
        <span className="whitespace-nowrap">
          {text.slice(split)}
          <ArrowUpRightIcon size={12} weight="bold" aria-hidden="true" className="ml-4 inline text-[var(--color-text-tertiary)]" />
        </span>
      </span>
    </Link>
  );
  if (!status) return link;
  return (
    <span className={cn("flex flex-wrap items-baseline gap-x-12", className)}>
      {link}
      <WaitStatus text={status} />
    </span>
  );
}

/**
 * An entry's amount for a figure column: its total, with the mass × distance
 * that made it as a separate detail, or each value on its own line when the
 * entry holds a pair with no single total.
 */
/** An entry's figures; pass the line to add the CO₂e preview to a counting one-figure entry. */
export function entryAmount(entry: EmissionEntry, line?: Pick<EmissionLine, "co2eFactor" | "contract">): { figures: string[]; detail: string | null } {
  const [first] = entry.values;
  const total = (figure: EmissionFigure) => (line ? withCo2ePreview(line, figure) : formatFigure(figure));
  // Another credit batch counts it, or no Removal holds it yet: this batch counts 0.
  if (entry.countedOn || entry.waitingAfterClaim) {
    const recorded = entry.waitingAfterClaim ? entry.values.map(({ magnitude, unit }) => formatFigure({ magnitude, unit })).join(", ") : null;
    return { figures: [entry.total ? total(entry.total) : "0"], detail: recorded ? `${recorded} recorded` : null };
  }
  if (entry.total && entry.values.length === 1) {
    const md = first?.massDistanceDetail;
    return { figures: [total(entry.total)], detail: md ? `${formatFigure(md.mass)} × ${formatFigure(md.distance)}` : null };
  }
  return { figures: entryFigures(entry).map(formatFigure), detail: null };
}

/** One counting entry's actions: Edit, Add file (opens the upload in place), Delete. */
export function useEntryActions(onEdit: () => void, onDelete: () => void) {
  const [addingFile, setAddingFile] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const items: EntryMenuItem[] = [
    { label: "Edit", onSelect: onEdit },
    { label: "Add file", onSelect: () => setAddingFile(true) },
    { label: "Delete", onSelect: onDelete, destructive: true },
  ];
  return { items, addingFile, startAddFile: () => { setUploadError(null); setAddingFile(true); }, stopAddFile: () => { setUploadError(null); setAddingFile(false); }, uploadError, setUploadError };
}

function AddFilePanel({ entry, scope, actions }: { entry: EmissionEntry; scope: EmissionBatchScope; actions: ReturnType<typeof useEntryActions> }) {
  if (!actions.addingFile) return null;
  return (
    <div className="flex flex-col gap-8 pt-4">
      {/* The panel stays open until Done: closing it per file would abort the rest of a multi-file upload. */}
      <EntryFileUpload id={`entry-file-${entry.id}`} entry={entry} scope={scope} onUploaded={() => actions.setUploadError(null)} onError={actions.setUploadError} />
      {actions.uploadError && <ServerError message={actions.uploadError} />}
      <div>
        <Button size="small" variant="weak" className={PHONE_TOUCH_TARGET} onClick={actions.stopAddFile}>Done</Button>
      </div>
    </div>
  );
}

/** The warning a slot shows when proof is required and no file is there. */
export function FileMissingLabel() {
  return (
    <span className="inline-flex min-h-24 items-center gap-4 text-[var(--st-wait)]">
      <WarningIcon size={ICON} weight="bold" aria-hidden="true" />
      File missing
    </span>
  );
}

/** One file name that opens the file. */
export function FileLink({ file }: { file: { fileName: string; href: string } }) {
  return (
    <a
      href={file.href}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex min-h-24 max-w-full min-w-0 items-center gap-4 underline-offset-4 hover:text-[var(--color-text-primary)] hover:underline"
    >
      <FileIcon size={ICON} aria-hidden="true" className="shrink-0" />
      <span className="truncate">{file.fileName}</span>
    </a>
  );
}

/**
 * An entry's files (or File missing with Add file) and its note as one
 * caption line that wraps, then the upload panel. Until the file names load
 * the entry's own count stands in, so the slot never shows an empty bar.
 */
export function EntryEvidence({ entry, filePolicy, scope, actions, className, readOnly = false }: {
  entry: EmissionEntry;
  /** The component's proof setting: an entry of 0, or a component that needs no files, shows no warning. */
  filePolicy: FilePolicy;
  scope: EmissionBatchScope;
  actions: ReturnType<typeof useEntryActions>;
  className?: string;
  readOnly?: boolean;
}) {
  const { files, countText } = useEntryFiles(entry);
  // A carried-in entry is the origin batch's: the receiver cannot add its file, and "Recorded on" links to the origin.
  const missing = localEntryFileMissing(filePolicy, entry);
  const noFiles = entry.documentCount === 0;
  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <div className="flex flex-wrap items-center gap-x-16 gap-y-2 body-caption text-[var(--color-text-secondary)]">
        {isWaitingForResubmit(entry) && (
          <span className="inline-flex min-h-24 items-center gap-4 text-[var(--st-wait)]" data-entry-waiting-for-resubmit>
            <ClockIcon size={ICON} weight="bold" aria-hidden="true" />
            {WAITING_FOR_RESUBMIT_LABEL}
          </span>
        )}
        {missing ? (
          <FileMissingLabel />
        ) : noFiles ? null : files ? (
          files.map((file) => <FileLink key={file.id} file={file} />)
        ) : (
          <span className="inline-flex min-h-24 items-center gap-4 text-[var(--color-text-tertiary)]">
            <FileIcon size={ICON} aria-hidden="true" className="shrink-0" />
            {countText}
          </span>
        )}
        {noFiles && !readOnly && !actions.addingFile && (
          <QuietAction onClick={actions.startAddFile} className="min-h-24 body-caption">Add file</QuietAction>
        )}
        {entry.note && <span className="min-w-0">{entry.note}</span>}
      </div>
      <AddFilePanel entry={entry} scope={scope} actions={actions} />
    </div>
  );
}

/** The one sentence a line with no records source and no entries collapses to. */
export function NothingYet({ line, className }: { line: EmissionLine; className?: string }) {
  const text = line.entryPolicy === "single"
    ? "No manual entry yet. One manual entry counts for the whole credit batch."
    : line.entryPolicy === "none"
      ? "No automatic datapoints yet. This component takes no manual entries."
      : "No automatic datapoints and no manual entries yet.";
  return <p className={cn("body-small text-[var(--color-text-tertiary)]", className)}>{text}</p>;
}

/** "Answer in Settings" only for a line without a decision; any other template problem opens Removal templates. */
function TemplateReviewLink({ scope, undecided }: { scope: EmissionBatchScope; undecided: boolean }) {
  return (
    <Link href={undecided ? removalTemplateSetupHref(scope.facilityId) : removalTemplatesSettingsHref(scope.facilityId)} className="body-small font-medium underline underline-offset-4">
      {undecided ? DECIDE_LINES_LINK_LABEL : OPEN_REMOVAL_TEMPLATES_LINK_LABEL}
    </Link>
  );
}

/** A decided line noma cannot fill: nothing to decide, so no "Answer in Settings". */
export function SetupNotice({ scope, readOnly = false }: { scope: EmissionBatchScope; readOnly?: boolean }) {
  return <Notice tone="info" action={readOnly ? undefined : <TemplateReviewLink scope={scope} undecided={false} />}>{NEEDS_SETUP_COPY}</Notice>;
}

/** `readOnly` keeps the notice text and drops its Settings link. */
export function ReviewNotice({ line, scope, readOnly = false }: { line: EmissionLine; scope: EmissionBatchScope; readOnly?: boolean }) {
  const undecided = line.blocker?.code === "lineNeedsReview" && line.blocker.fixTarget === "templateLineReview";
  return (
    <Notice tone="warning" action={readOnly ? undefined : <TemplateReviewLink scope={scope} undecided={undecided} />}>
      {line.blocker?.message ?? (readOnly ? "This component has no decision yet." : "This component has no decision yet. An Admin answers it in Settings, Removal templates.")}
    </Notice>
  );
}
