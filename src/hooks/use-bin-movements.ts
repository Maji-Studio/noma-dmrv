import { outputStockKeys } from "./output-stock-query-keys";
/**
 * Bin Movements React Query Hooks (issue #194)
 *
 * Feedstock stock query + append-only stock-take / loss mutations.
 * Successful writes invalidate the storage-location caches so derived stock
 * (and the negative-stock badge) refresh immediately.
 */

import { RECORD_LOCK_TOUCHES, recordLockMeta } from "./record-lock-query-keys";
import { feedstockBinStockKeys } from "./feedstock-bin-stock-keys";
import { ActionError, type ActionFailure } from "@/lib/action-error";
import type { ConflictRef } from "@/lib/conflict-ref";
import {
  getFeedstockBinStockFn,
  recordLossFn,
  removeLossFn,
  recordStockTakeFn,
} from "@/fn/bin-movements";
import { stockAvailabilityKeys } from "@/hooks/stock-availability-query-keys";
import { storageLocationKeys } from "@/hooks/storage-locations-query-keys";
import type {
  RecordLossData,
  RemoveLossData,
  RecordStockTakeData,
} from "@/schemas/bin-movements";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { invalidateStockEntityQueries } from "./entity-query-keys";
import { invalidateAfterFeedstockReplan } from "./feedstock-replan-invalidation";
import { unwrap } from "@/hooks/types";

/** Client-side carrier for a structured loss action field error. */
export class RecordLossFieldError extends Error {
  readonly field: "lossMassKg" | "occurredAt";

  constructor(message: string, field: "lossMassKg" | "occurredAt") {
    super(message);
    this.name = "RecordLossFieldError";
    this.field = field;
  }
}

/** The blocking record a conflicting loss request points back at. */
export type RecordLossConflict = ConflictRef;

/**
 * Client-side carrier for a loss request-key conflict (issue #773).
 *
 * The action answers a reused key with `{ conflict }` per the `ActionResult`
 * contract; the form needs that payload to rotate its key so an edited
 * resubmit is a fresh request instead of the same conflict again.
 */
export class RecordLossConflictError extends Error {
  readonly conflict: RecordLossConflict;
  readonly blockers?: ConflictRef[];

  constructor(message: string, conflict: RecordLossConflict, blockers?: ConflictRef[]) {
    super(message);
    this.name = "RecordLossConflictError";
    this.conflict = conflict;
    this.blockers = blockers;
  }
}

/** Turn a failed loss action into a thrown error, keeping its structure. */
export function throwRecordLossError(result: ActionFailure & { field?: "lossMassKg" }): never {
  const timeIssue = result.issues?.find(issue => issue.path[0] === "occurredAt");
  if (timeIssue) throw new RecordLossFieldError(timeIssue.message, "occurredAt");
  if (result.field) {
    throw new RecordLossFieldError(result.error, result.field);
  }
  // Only a reused request key is a conflict; a locked entry carries its bin too but reads as its own message.
  if (result.conflict && (result.code === undefined || result.code === "conflict")) {
    throw new RecordLossConflictError(result.error, result.conflict, result.blockers);
  }
  // Not throwActionError: it would turn the locked entry's `conflict` (its bin) into a ConflictError, reading as a reused key.
  // Any other refusal keeps its issues, so the form can show them at its fields.
  throw new ActionError(result);
}

/** Client-side carrier for a structured stock-take action field error. */
export class RecordStockTakeFieldError extends Error {
  readonly field: "counted";

  constructor(message: string) {
    super(message);
    this.name = "RecordStockTakeFieldError";
    this.field = "counted";
  }
}

/** Invalidate the caches a movement affects (history + all derived stock). */
function useInvalidateAfterMovement() {
  const queryClient = useQueryClient();
  return (storageLocationId: string) => {
    // Derived stock lives on the storage-location lists/details.
    queryClient.invalidateQueries({ queryKey: storageLocationKeys.lists() });
    queryClient.invalidateQueries({
      queryKey: storageLocationKeys.detailWithFacility(storageLocationId),
    });
    void queryClient.invalidateQueries({ queryKey: outputStockKeys.all });
    void queryClient.invalidateQueries({
      queryKey: stockAvailabilityKeys.all,
    });
    invalidateStockEntityQueries(queryClient, "binMovement");
    invalidateAfterFeedstockReplan(queryClient);
  };
}

export function useRecordStockTake() {
  const invalidate = useInvalidateAfterMovement();
  return useMutation({
    meta: recordLockMeta(RECORD_LOCK_TOUCHES.stock),
    mutationFn: async (data: RecordStockTakeData) => {
      const result = await recordStockTakeFn(data);
      if (!result.success) {
        if (result.field) {
          throw new RecordStockTakeFieldError(result.error);
        }
        throw new Error(result.error);
      }
      return result.data;
    },
    onSuccess: (_data, variables) => invalidate(variables.storageLocationId),
  });
}

export function useRecordLoss() {
  const invalidate = useInvalidateAfterMovement();
  return useMutation({
    meta: recordLockMeta(RECORD_LOCK_TOUCHES.stock),
    mutationFn: async (data: RecordLossData) => {
      const result = await recordLossFn(data);
      if (!result.success) {
        throwRecordLossError(result);
      }
      return result.data;
    },
    onSuccess: (_data, variables) => invalidate(variables.storageLocationId),
  });
}

export function useRemoveLoss() {
  const invalidate = useInvalidateAfterMovement();
  return useMutation({
    meta: recordLockMeta(RECORD_LOCK_TOUCHES.stock),
    mutationFn: async (data: RemoveLossData) => {
      const result = await removeLossFn(data);
      if (!result.success) throwRecordLossError(result);
      return result.data;
    },
    onSuccess: (_data, variables) => invalidate(variables.storageLocationId),
  });
}

/** A feedstock bin's stock timeline and proportional intake split. */
export function useFeedstockBinStock(storageLocationId: string, enabled = true) {
  return useQuery({
    queryKey: feedstockBinStockKeys.detail(storageLocationId),
    queryFn: async () => unwrap(await getFeedstockBinStockFn(storageLocationId)),
    enabled: enabled && !!storageLocationId,
  });
}
