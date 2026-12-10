"use client";

import { useRef, useState } from "react";
import type { DeliveryLineStatus, DeliveryLineSubmit } from "./delivery-form-types";

const NOT_REPORTED: DeliveryLineStatus = { canSave: false, submitDisabled: true };

/**
 * What the delivery form needs from each order row, which owns that order's
 * stock hooks: its save gate and draw (state, so the button and the rows after
 * it on the same bin follow it) and what to call at submit (a ref, read only in
 * the submit handler). Rows report from an effect after every commit: syncing a
 * child's derived state up to its parent is the one deliberate `useEffect`
 * here (docs/code-style.md, React), since each row owns hooks the form cannot
 * call per row. A status that did not change keeps the state as it was, so
 * reporting never loops. Rows that left the list are ignored by key.
 *
 * It also numbers each row's bin lookups, so a slow answer never lands on a
 * row that was removed or has asked again since.
 */
export function useDeliveryLineRegistry() {
  const keysAt = useRef<string[]>([]);
  const latestStatuses = useRef(new Map<string, DeliveryLineStatus>());
  const latestStatusAt = (index: number) => latestStatuses.current.get(keysAt.current[index]);
  const submits = useRef(new Map<string, DeliveryLineSubmit>());
  const prefills = useRef(new Map<string, number>());
  const [statuses, setStatuses] = useState<Record<string, DeliveryLineStatus>>({});

  const report = (key: string, index: number, status: DeliveryLineStatus, submit: DeliveryLineSubmit) => {
    keysAt.current[index] = key;
    latestStatuses.current.set(key, status);
    submits.current.set(key, submit);
    setStatuses((current) => {
      const known = current[key];
      return known && JSON.stringify(known) === JSON.stringify(status) ? current : { ...current, [key]: status };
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

  /** Starts a bin lookup for a row; only the row's latest lookup may write its answer. */
  const beginPrefill = (key: string) => {
    const token = (prefills.current.get(key) ?? 0) + 1;
    prefills.current.set(key, token);
    return token;
  };
  const isCurrentPrefill = (key: string, token: number) => prefills.current.get(key) === token;
  /** Rows leaving the list: a lookup they started is dropped. */
  const forget = (keys: readonly string[]) => {
    for (const key of keys) {
      prefills.current.delete(key);
      latestStatuses.current.delete(key);
    }
  };

  return { report, gateFor, notesFor, submitFor, statusOf, latestStatusAt, beginPrefill, isCurrentPrefill, forget };
}
