"use client";
import { RECORD_LOCK_TOUCHES, recordLockMeta } from "./record-lock-query-keys";
import { throwActionError } from "@/lib/stale-version";
import { patchListCachesWithSavedRow } from "./list-cache-utils";

import { getLinkedOutputBinInventoryFn, getMatchingOutputBinsFn, getOutputStockHistoryFn, getOutputSubBinsFn, postOutputStockFn, previewOutputStockFn, removeOutputLossFn } from "@/fn/output-stock";
import type { LinkedOutputBinInventoryInput, OutputStockPostInput, OutputStockPreviewInput, OutputSubBinsInput } from "@/types/output-stock";
import { queryOptions, useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { creditBatchKeys } from "./credit-batch-query-keys";
import { invalidateStockEntityQueries } from "./entity-query-keys";
import { biocharProductKeys } from "./use-biochar-products";
import { orderKeys } from "./use-orders";
import { chainOfCustodyKeys } from "./use-chain-of-custody";
import { deliveryKeys } from "./use-deliveries";
import { storageLocationKeys } from "./use-storage-locations";
import { certificationKeys } from "./certification-query-keys";
import { dashboardOverviewKeys } from "./use-dashboard-overview";
import { unwrap } from "@/hooks/types";
import type { BiocharProductRecord, DeliveryWithLines } from "@/db/schema";
import type { RemoveLossData } from "@/schemas/bin-movements";
import { throwRecordLossError } from "./use-bin-movements";
import { activityKeys } from "./activity-query-keys";

export const outputStockKeys = {
  all: ["outputStock"] as const,
  preview: (input: OutputStockPreviewInput | null, group?: OutputDrawGroup | null) => ["outputStock", "preview", input, group ?? null] as const,
  balance: (storageLocationId: string, facilityId: string, occurredAt?: string) => ["outputStock", "balance", storageLocationId, facilityId, occurredAt ?? "now"] as const,
  history: (id: string) => ["outputStock", "history", id] as const,
  subBins: (input: OutputSubBinsInput | null) => ["outputStock", "subBins", input] as const,
  linkedInventory: (input: LinkedOutputBinInventoryInput | null) => [...outputStockKeys.all, "linkedInventory", input] as const,
  matching: (facilityId: string, formulationId: string) => ["outputStock", "matching", facilityId, formulationId] as const,
};

/**
 * The delivery lines that draw from one bin, in list order, and the position of
 * the line being previewed among them. The server plans the lines before it
 * first, so a later order on a shared bin previews what is left after them.
 */
export interface OutputDrawGroup {
  lines: NonNullable<Parameters<typeof previewOutputStockFn>[1]>;
  position: number;
  /** On a bin the save posts again: the saved draw its preview restores the bin's draws from. */
  restoreMovementId?: string;
}

export function useOutputStockPreview(input: OutputStockPreviewInput | null, group?: OutputDrawGroup | null) {
  return useQuery({
    queryKey: outputStockKeys.preview(input, group),
    enabled: input !== null,
    queryFn: async () => {
      if (!input) throw new Error("Choose a storage bin first.");
      return unwrap(await (group ? previewOutputStockFn(input, group.lines, group.position, group.restoreMovementId) : previewOutputStockFn(input)));
    },
    staleTime: 0,
    retry: false,
  });
}

/**
 * A bin's stock as of each fetch, or at `occurredAt` when an entry names its
 * time. Without one the instant is taken when the query runs, not when the
 * component renders, so the key stays stable and a refetch after a new entry
 * includes it.
 */
export function useOutputStockBalance(bin: { storageLocationId: string; facilityId: string } | null, occurredAt?: string) {
  return useQuery({
    queryKey: outputStockKeys.balance(bin?.storageLocationId ?? "", bin?.facilityId ?? "", occurredAt),
    enabled: bin !== null,
    queryFn: async () => {
      if (!bin) throw new Error("Choose a storage bin first.");
      return unwrap(await previewOutputStockFn({ ...bin, occurredAt: occurredAt ?? new Date().toISOString(), kind: "count", wetMassKg: 0, moisturePercent: null }));
    },
    staleTime: 0,
    retry: false,
  });
}

/**
 * A split bin's sub-bins at the entry's time, oldest first. Without
 * `occurredAt` they are read as of each fetch, like the bin balance: the
 * server takes that instant, so a batch placed just before is never left out. Keeps the last
 * answer for the same bin while the time is edited, so the reading rows do
 * not blink; another bin never shows the last bin's sub-bins.
 */
export function useOutputSubBins(input: OutputSubBinsInput | null) {
  return useQuery({
    queryKey: outputStockKeys.subBins(input),
    enabled: input !== null,
    queryFn: async () => {
      if (!input) throw new Error("Choose a storage bin first.");
      return unwrap(await getOutputSubBinsFn(input));
    },
    placeholderData: (previous, previousQuery) => previousQuery?.queryKey[2]?.storageLocationId === input?.storageLocationId ? previous : undefined,
    retry: false,
  });
}

/** Every active product bin of a formulation at a facility, with its wet stock: no search limit. */
const matchingOutputBinsQuery = (facilityId: string, formulationId: string) => queryOptions({
  queryKey: outputStockKeys.matching(facilityId, formulationId),
  queryFn: async () => unwrap(await getMatchingOutputBinsFn({ facilityId, formulationId })),
});

export function useMatchingOutputBins(facilityId: string, formulationId: string, enabled = true) {
  return useQuery({ ...matchingOutputBinsQuery(facilityId, formulationId), enabled: enabled && !!facilityId && !!formulationId });
}

/** Reads the matching bins from an event handler, through the same cache as `useMatchingOutputBins`. */
export function useMatchingOutputBinsLoader() {
  const client = useQueryClient();
  return (facilityId: string, formulationId: string) => client.fetchQuery(matchingOutputBinsQuery(facilityId, formulationId));
}

export function useOutputStockHistory(storageLocationId: string, enabled = true) {
  return useQuery({
    queryKey: outputStockKeys.history(storageLocationId),
    enabled: enabled && !!storageLocationId,
    queryFn: async () => unwrap(await getOutputStockHistoryFn(storageLocationId)),
  });
}

/**
 * A failed stock save can mean the stock moved under the form: refresh every
 * stock preview, and the credit batch previews planned on that stock (#1350),
 * so neither keeps an answer for stock that is gone.
 */
export function invalidateAfterFailedStockSave(client: QueryClient): void {
  void client.invalidateQueries({ queryKey: outputStockKeys.all });
  void client.invalidateQueries({ queryKey: creditBatchKeys.recordPreviewPrefix() });
}

export function usePostOutputStock() {
  const client = useQueryClient();
  return useMutation({
    meta: recordLockMeta(RECORD_LOCK_TOUCHES.stock),
    mutationFn: async (input: OutputStockPostInput) => {
      const result = await postOutputStockFn(input);
      if (!result.success) throwActionError(result);
      return result.data;
    },
    onSuccess: (data) => updateOutputStockCaches(client, data),
    onError: () => invalidateAfterFailedStockSave(client),
  });
}

export function useRemoveOutputLoss() {
  const client = useQueryClient();
  return useMutation({
    meta: recordLockMeta(RECORD_LOCK_TOUCHES.stock),
    mutationFn: async (input: RemoveLossData) => {
      const result = await removeOutputLossFn(input);
      if (!result.success) throwRecordLossError(result);
      return result.data;
    },
    onSuccess: (data) => updateOutputStockCaches(client, data),
    onError: () => invalidateAfterFailedStockSave(client),
  });
}

function updateOutputStockCaches(client: QueryClient, data: { savedProducts: BiocharProductRecord[]; savedDeliveries: DeliveryWithLines[] }) {
  void client.invalidateQueries({ queryKey: activityKeys.all });
  for (const row of data.savedDeliveries) {
    patchListCachesWithSavedRow(client, deliveryKeys.lists(), row);
    client.setQueriesData({ queryKey: deliveryKeys.detail(row.id) }, (old: object | undefined) => old ? { ...old, ...row } : old);
  }
  for (const row of data.savedProducts) {
    patchListCachesWithSavedRow(client, biocharProductKeys.lists(), row);
    client.setQueryData(biocharProductKeys.detail(row.id), (old: object | undefined) => old ? { ...old, ...row } : old);
  }
  for (const key of [outputStockKeys.all, storageLocationKeys.all, biocharProductKeys.all, deliveryKeys.all, orderKeys.all, dashboardOverviewKeys.all, certificationKeys.all, creditBatchKeys.all, chainOfCustodyKeys.all]) {
    void client.invalidateQueries({ queryKey: key });
  }
  invalidateStockEntityQueries(client, "delivery");
}

/** Read-only inventory for active or facility-cascade-archived output bins. */
export function useLinkedOutputBinInventory(input: LinkedOutputBinInventoryInput | null) {
  return useQuery({
    queryKey: outputStockKeys.linkedInventory(input),
    enabled: input !== null,
    queryFn: async () => {
      if (!input) throw new Error("Choose a storage bin first.");
      return unwrap(await getLinkedOutputBinInventoryFn(input));
    },
    staleTime: 0,
    retry: false,
  });
}
