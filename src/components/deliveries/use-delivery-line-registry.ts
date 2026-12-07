"use client";

import { useRef, useState } from "react";
import type { DeliveryLineStatus, DeliveryLineSubmit } from "./delivery-form-types";

const NOT_REPORTED: DeliveryLineStatus = { canSave: false, submitDisabled: true };

/**
 * What the delivery form needs from each order row, which owns that order's
 * stock hooks: its save gate (state, so the button follows it) and what to call
 * at submit (a ref, read only in the submit handler). Rows report from an
 * effect after every commit; a status that did not change keeps the state as it
 * was, so reporting never loops. Rows that left the list are ignored by key.
 */
export function useDeliveryLineRegistry() {
  const submits = useRef(new Map<string, DeliveryLineSubmit>());
  const [statuses, setStatuses] = useState<Record<string, DeliveryLineStatus>>({});

  const report = (key: string, status: DeliveryLineStatus, submit: DeliveryLineSubmit) => {
    submits.current.set(key, submit);
    setStatuses((current) => {
      const known = current[key];
      return known && known.canSave === status.canSave && known.submitDisabled === status.submitDisabled
        && known.drawChanged === status.drawChanged && known.lockedReason === status.lockedReason && known.dateBlockingMessage === status.dateBlockingMessage
        ? current
        : { ...current, [key]: status };
    });
  };

  /** The gate over the rows now in the list: every one must be savable, and the button waits on any that is not ready. */
  const gateFor = (keys: readonly string[]) => {
    const rows = keys.map((key) => statuses[key] ?? NOT_REPORTED);
    return {
      canSave: rows.every((row) => row.canSave),
      submitDisabled: rows.some((row) => row.submitDisabled),
    };
  };

  /** The first reason a saved order is locked, if any, and the first date-only refusal. */
  const notesFor = (keys: readonly string[]) => {
    const rows = keys.map((key) => statuses[key]);
    return { lockedReason: rows.find((row) => row?.lockedReason)?.lockedReason, dateBlockingMessage: rows.find((row) => row?.dateBlockingMessage)?.dateBlockingMessage };
  };

  const submitFor = (key: string) => submits.current.get(key);

  const statusOf = (key: string) => statuses[key];

  return { report, gateFor, notesFor, submitFor, statusOf };
}
