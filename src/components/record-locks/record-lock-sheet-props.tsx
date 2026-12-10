"use client";

import { useState, type ReactNode } from "react";
import { SubmitBlockContext, type SubmitBlock } from "@/components/ui/submit-block-context";
import { RECORD_LOCK_RETRY_LABEL, isCertifiedMarkLock, isHeldByCertifiedBatch, recordLockSaveBlock, type RecordLockStatus, type RecordLockView } from "@/lib/record-lock-view";
import { RefusalSlotContext } from "@/components/ui/refusal-slot-context";
import { RecordLockChip } from "./record-lock-chip";
import { isInterruptedLockDisplay } from "./record-lock-labels";
import { CERTIFIED_MARK_CHIP_LABEL } from "./record-lock-labels";
import { RecordLockNotice } from "./record-lock-notice";
import { RecordUsedBy, type UsedByRecord } from "./record-used-by";

export interface RecordLockSheetOptions {
  lock: RecordLockView | undefined;
  status: RecordLockStatus;
  /** From `useRecordLock`: re-reads a failed lock in place. */
  retry?: () => void;
  retrying?: boolean;
  /** Storage bins name their stock history, not a record. */
  subject?: "record" | "storageBin";
  /** The open record, so "Used by" can draw the chain it went into; storage bins omit it and keep their list. */
  record?: UsedByRecord;
  /** The form disables nothing while In use, so only Sent gets a line. */
  inUseLocksNothing?: boolean;
  /** Replaces the default "Used by" block (a Failed run's, which also reads its emissions batch, #1714). */
  usedBy?: ReactNode;
}

/** The lock's verdict on an open edit form, with the in-place retry. */
export function recordLockSubmitBlock({ lock, status, retry, retrying }: RecordLockSheetOptions): SubmitBlock | null {
  const block = recordLockSaveBlock(lock, status);
  return block && { ...block, ...(status === "error" && retry ? { retry: { label: RECORD_LOCK_RETRY_LABEL, run: retry, running: retrying } } : {}) };
}

/**
 * The record lock on an `EntitySideSheet`, in one place: the chip beside the
 * title, the lock line in view and edit mode, "Used by" after the read view,
 * and the Save block (pending and failed reads explain themselves beside
 * Save; Sent makes the form read-only). Spread it onto the sheet; keep
 * `canEdit` explicit where it combines with other rules.
 */
export function recordLockSheetProps(options: RecordLockSheetOptions) {
  const { lock, status, retry, retrying, subject, inUseLocksNothing, record, usedBy } = options;
  // In use that locks nothing has no line below, so the chip would claim a lock that isn't there.
  const showChip = !!lock && !(lock.level === "inUse" && inUseLocksNothing);
  return {
    titleBadge: showChip ? <RecordLockChip level={lock.level} interrupted={isInterruptedLockDisplay(lock)} label={isHeldByCertifiedBatch(lock) ? CERTIFIED_MARK_CHIP_LABEL : undefined} /> : undefined,
    viewModeNotice: (
      <RecordLockNotice lock={lock} status={status} onRetry={retry} retrying={retrying} subject={subject} inUseLocksNothing={inUseLocksNothing} />
    ),
    // In edit mode the pending and failed states sit beside Save instead.
    // A marked batch's line sits in its own form, so it goes once the box is unticked.
    editNotice: isCertifiedMarkLock(lock) ? undefined : <RecordLockNotice lock={lock} subject={subject} inUseLocksNothing={inUseLocksNothing} />,
    viewModeChildren: usedBy ?? <RecordUsedBy lock={lock} record={record} />,
    submitBlock: recordLockSubmitBlock(options),
  };
}

/**
 * The same lock for an edit form outside a sheet (a picker's edit dialog):
 * the lock line above the form, Save off with its reason until the lock
 * answers, and every field read-only once it is Sent.
 */
export function RecordLockFormFrame({ children, ...options }: RecordLockSheetOptions & { children: ReactNode }) {
  const block = recordLockSubmitBlock(options);
  // The refusal's place above the lock line once the record is Sent (no Save left).
  const [refusalSlot, setRefusalSlot] = useState<HTMLElement | null>(null);
  return (
    <SubmitBlockContext.Provider value={block}>
      <RefusalSlotContext.Provider value={refusalSlot}>
        <div className="flex flex-col gap-20">
          <div ref={setRefusalSlot} className="empty:hidden" />
          <RecordLockNotice lock={options.lock} subject={options.subject} inUseLocksNothing={options.inUseLocksNothing} />
          <fieldset disabled={!!block?.readOnly} className="contents">{children}</fieldset>
        </div>
      </RefusalSlotContext.Provider>
    </SubmitBlockContext.Provider>
  );
}
