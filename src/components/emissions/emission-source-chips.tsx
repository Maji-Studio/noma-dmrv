/**
 * The Sources cell of a line: where its figure comes from, as chips.
 *
 *   wash (sea fill)         records made on another page; links upstream
 *   dashed warning outline  the records source exists but holds nothing
 *   plain outline           manual entries typed on this page
 *
 * Phones drop the boxes: each source reads as icon and text (records keep
 * their link underline and ↗), so the line's state badge stays the only box
 * on the row's meta line.
 */
"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import type { Icon } from "@phosphor-icons/react";
import {
  ArrowUpRightIcon,
  GearSixIcon,
  PencilSimpleIcon,
  PlantIcon,
  TruckIcon,
  WarningIcon,
} from "@phosphor-icons/react/dist/ssr";
import { localEntryFileMissing } from "@/lib/certification/emission-entry-evidence";
import { EMISSION_LINE_STATE_LABELS } from "@/lib/certification/emission-lines";
import { cn } from "@/lib/utils";
import { RECORD_CODE_LINK } from "@/components/ui/record-code-link";
import { CENTRED_HIT_AREA, INLINE_HIT_AREA } from "@/components/ui/touch-target";
import {
  COUNTED_ON_PREFIX,
  countedOnHref,
  isCountedElsewhere,
  isRecordsGap,
  lineRecords,
  manualEntriesText,
  openRecordsLabel,
  recordsChipText,
  recordsStatusText,
  recordsHref,
  runsNotListedNote,
  recordsText,
  stoppedEntries,
  waitingRecordLink,
  valueEntries,
  type EmissionLine,
  type LineRecords,
  type RecordsSource,
} from "./emission-line-display";

export const SOURCE_ICON: Record<RecordsSource, Icon> = {
  productionRuns: GearSixIcon,
  transportLegs: TruckIcon,
  deliveries: TruckIcon,
  applications: PlantIcon,
};

const CHIP = "inline-flex min-h-28 items-center gap-6 whitespace-nowrap body-caption md:px-8";
/** A waiting status can be long: it wraps inside the column, and the icons keep their size. */
const WAITING_CHIP = "min-w-0 max-w-full whitespace-normal";
/** Phones: the records link reads like the open row's records link, underlined. */
const PHONE_LINK = "max-md:underline max-md:decoration-[color:var(--color-border-primary)] max-md:underline-offset-4";
const ICON_SIZE = 14;
const ARROW_SIZE = 12;

interface SourceChipsProps {
  line: EmissionLine;
  ids: { facilityId: string; creditBatchId: string };
  /** Opens the drawer at the entries. Omit for read-only chips (bulk grid). */
  onEntries?: () => void;
  /** Read-only chips: no links, no buttons. */
  interactive?: boolean;
  /** Show "No automatic datapoints" when there are no chips at all. */
  quietText?: boolean;
  /** Shown in place of the quiet text when there are no chips, such as Add manual entry. */
  emptyAction?: ReactNode;
  /** A read-only record: not-held records read "Not in any Removal", with no "yet". */
  readOnly?: boolean;
}

/** "Counted on CB-26-001", the code a link to that credit batch's Emissions tab. */
export function CountedOnLink({ batch, facilityId, interactive = true, wrap = false, prefix = COUNTED_ON_PREFIX }: {
  batch: { creditBatchId: string; code: string };
  facilityId: string;
  interactive?: boolean;
  /** Narrow cells let the code drop under "Counted on" rather than split the words. */
  wrap?: boolean;
  /** The words before the code; "Recorded on" names where a carried entry was made. */
  prefix?: string;
}) {
  return (
    <span className={cn("inline-flex items-center gap-x-6", wrap && "min-w-0 max-w-full flex-wrap")}>
      <span className="whitespace-nowrap">{prefix}</span>
      {interactive ? (
        <Link
          href={countedOnHref(batch.creditBatchId, facilityId)}
          onClick={(event) => event.stopPropagation()}
          aria-label={`Open credit batch ${batch.code}`}
          className={cn(RECORD_CODE_LINK, INLINE_HIT_AREA, wrap && "min-w-0 whitespace-normal [overflow-wrap:anywhere]")}
        >
          {batch.code}
        </Link>
      ) : <span className="font-mono whitespace-nowrap">{batch.code}</span>}
    </span>
  );
}

/** "Counted on CB-…" or "Recorded on CB-…" as the caption line of an entry row. */
export function CountedOnCaption(props: Parameters<typeof CountedOnLink>[0]) {
  return (
    <span className="body-caption text-[var(--color-text-secondary)]">
      <CountedOnLink {...props} wrap />
    </span>
  );
}

export function SourceChips({ line, ids, onEntries, interactive = true, quietText = true, emptyAction, readOnly = false }: SourceChipsProps) {
  if (line.state === "needsSetup") {
    return <span className="body-caption text-[var(--color-text-tertiary)]">{EMISSION_LINE_STATE_LABELS.needsSetup}</span>;
  }
  const records = lineRecords(line);
  const chips: ReactNode[] = [];
  if (records) {
    const SourceIcon = SOURCE_ICON[records.source];
    const gap = isRecordsGap(records);
    const look = gap
      ? cn("text-[var(--st-wait)] md:border md:border-dashed md:border-[var(--st-wait-border)]", WAITING_CHIP)
      : "text-[var(--color-text-primary)] md:border md:border-transparent md:bg-[var(--sea)]";
    const body = (
      <>
        <SourceIcon size={ICON_SIZE} aria-hidden="true" className="shrink-0" />
        <span className="min-w-0">{recordsChipText(records, readOnly)}</span>
        {interactive && <ArrowUpRightIcon size={ARROW_SIZE} weight="bold" aria-hidden="true" className="shrink-0 text-[var(--color-text-tertiary)]" />}
      </>
    );
    // A waiting group of one record opens that record; groups keep the list.
    const single = waitingRecordLink(records, ids.facilityId);
    chips.push(
      // A waiting record keeps the chip a link to the records: Counted on would read as handled.
      isCountedElsewhere(records) && !recordsStatusText(records, readOnly) ? (
        <span key="records" className={cn(CHIP, look)} aria-label={recordsText(records, readOnly)}>
          <SourceIcon size={ICON_SIZE} aria-hidden="true" />
          {records.countedOn.length === 1 ? (
            <CountedOnLink batch={records.countedOn[0]} facilityId={ids.facilityId} interactive={interactive} />
          ) : `${COUNTED_ON_PREFIX} ${records.countedOn.length} credit batches`}
        </span>
      ) : interactive ? (
        <Link
          key="records"
          href={single?.href ?? recordsHref(records, ids)}
          onClick={(event) => event.stopPropagation()}
          aria-label={`${recordsText(records, readOnly)}. ${runsNotListedNote(records) ?? ""} ${single?.label ?? openRecordsLabel(records)}`.replace("  ", " ")}
          className={cn(CHIP, look, CENTRED_HIT_AREA, PHONE_LINK, "md:hover:border-[var(--color-border-primary)]")}
        >
          {body}
        </Link>
      ) : (
        <span key="records" className={cn(CHIP, look)} aria-label={recordsText(records, readOnly)}>{body}</span>
      ),
    );
    const notListed = runsNotListedNote(records);
    if (notListed) chips.push(<span key="not-listed" className="body-caption text-[var(--color-text-tertiary)]">{notListed}</span>);
  }

  const entryChips: ReactNode[] = [];
  const values = valueEntries(line);
  if (values.length) {
    // A carried-in entry is the origin batch's: the receiver cannot add its file.
    const missing = values.some((entry) => localEntryFileMissing(line.filePolicy, entry));
    const text = manualEntriesText(values.length);
    entryChips.push(
      <EntryChip key="entries" label={missing ? `${text}, file missing` : text} interactive={interactive} onClick={onEntries}>
        {missing ? (
          <WarningIcon size={ICON_SIZE} weight="bold" aria-hidden="true" className="text-[var(--st-wait)]" />
        ) : (
          <PencilSimpleIcon size={ICON_SIZE} aria-hidden="true" />
        )}
        {text}
      </EntryChip>,
    );
  }
  const stopped = stoppedEntries(line);
  if (stopped.length) {
    const text = manualEntriesText(stopped.length);
    entryChips.push(
      <EntryChip key="stopped" label={`${text}, stopped counting`} interactive={interactive} onClick={onEntries} dim>
        <PencilSimpleIcon size={ICON_SIZE} aria-hidden="true" />
        <span className="line-through">{text}</span>
        <span>stopped</span>
      </EntryChip>,
    );
  }
  if (chips.length && entryChips.length) {
    // The + travels with the chip after it, so a wrap never leaves it at a line end.
    const [first, ...rest] = entryChips;
    chips.push(
      <span key="plus" className="inline-flex items-center gap-x-8 md:gap-x-6">
        <span aria-hidden="true" className="body-caption text-[var(--color-text-tertiary)]">+</span>
        {first}
      </span>,
      ...rest,
    );
  } else {
    chips.push(...entryChips);
  }

  if (!chips.length) {
    if (emptyAction) return emptyAction;
    if (!quietText) return null;
    const text = line.entryPolicy === "single" ? "One manual entry per credit batch" : "No automatic datapoints";
    return <span className="body-caption text-[var(--color-text-tertiary)]">{text}</span>;
  }
  return <span className="flex flex-wrap items-center gap-x-8 md:gap-x-6 md:gap-y-4">{chips}</span>;
}

interface EntryChipProps {
  children: ReactNode;
  label: string;
  interactive: boolean;
  onClick?: () => void;
  dim?: boolean;
}

function EntryChip({ children, label, interactive, onClick, dim }: EntryChipProps) {
  const look = cn(CHIP, "md:border md:border-[var(--color-border-tertiary)] md:bg-[var(--color-background-white)]", dim && "text-[var(--color-text-tertiary)]");
  if (!interactive || !onClick) {
    return <span className={look} aria-label={label}>{children}</span>;
  }
  return (
    <button
      type="button"
      aria-label={`${label}. Show manual entries`}
      onClick={(event) => {
        event.stopPropagation();
        onClick();
      }}
      className={cn(look, CENTRED_HIT_AREA, "md:hover:border-[var(--color-border-primary)]")}
    >
      {children}
    </button>
  );
}
