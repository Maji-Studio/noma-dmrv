import { applicationKeys } from "./application-query-keys";
import { useExactIdChunkedList } from "./exact-id-chunked-list";
import { invalidateRecordedTransport } from "./transport-distance-query-keys";
import { RECORD_LOCK_TOUCHES, recordLockMeta } from "./record-lock-query-keys";
import { StaleVersionError, throwActionError } from "@/lib/stale-version";
import { patchListCachesWithSavedRow } from "./list-cache-utils";
import { invalidateAfterFailedStockSave, outputStockKeys } from "./use-output-stock";
/**
 * Deliveries React Query Hooks
 * Client-side state management for delivery operations
 */

import type {
  DeliveryLineWithNames,
  PaginatedDeliveries,
} from "@/data-access/deliveries";
import type { Delivery, DeliveryWithLines } from "@/db/schema";
import {
  createDeliveryFn,
  deleteDeliveryFn,
  getDeliveriesFn,
  getDeliveryStatsFn,
  getDeliveryWithRelationsFn,
  updateDeliveryFn,
} from "@/fn/deliveries";
import type {
  CreateDeliveryData,
  DeliveryFilterData,
  UpdateDeliveryData,
  DeleteDeliveryData,
} from "@/schemas/deliveries";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { MAX_DELIVERY_LIST_SIZE as EXACT_ID_CHUNK_SIZE } from "@/schemas/deliveries";

import { invalidateStockEntityQueries } from "./entity-query-keys";
import { biocharProductKeys } from "./use-biochar-products";
import { creditBatchKeys } from "./credit-batch-query-keys";
import { chainOfCustodyKeys } from "./use-chain-of-custody";
import { orderKeys } from "./use-orders";
import { storageLocationKeys } from "./use-storage-locations";
import { unwrap, type MutationCallbacks } from "./types";
import { invalidateCertificationReadiness } from "./stale-reads";
import { dashboardOverviewKeys } from "./use-dashboard-overview";

// ============================================
// Query Keys
// ============================================

export const deliveryKeys = {
  all: ["deliveries"] as const,
  lists: () => [...deliveryKeys.all, "list"] as const,
  list: (filters?: Partial<DeliveryFilterData>) =>
    [...deliveryKeys.lists(), filters] as const,
  details: () => [...deliveryKeys.all, "detail"] as const,
  detail: (id: string) => [...deliveryKeys.details(), id] as const,
  detailWithRelations: (id: string) =>
    [...deliveryKeys.details(), id, "relations"] as const,
  select: (orderId?: string) =>
    [...deliveryKeys.all, "select", orderId] as const,
  stats: (filters?: {
    facilityId?: string;
    creditBatchId?: string;
    fromDate?: Date;
    toDate?: Date;
  }) =>
    [...deliveryKeys.all, "stats", filters] as const,
  // Prefix that matches every stats variant regardless of filters — use for
  // invalidation so a filtered stats query (e.g. {facilityId}) is refetched.
  statsPrefix: () => [...deliveryKeys.all, "stats"] as const,
  codeCheck: (code: string, excludeId?: string) =>
    [...deliveryKeys.all, "codeCheck", code, excludeId] as const,
};

/**
 * Merges a saved delivery into a cached one. A write returns bare lines, while the cached ones carry the
 * order, product and bin names the Orders sheet reads: each saved line keeps the names its cached line had.
 * An added order has none to keep until the refetch the write also starts.
 */
function withLineNames<T extends object>(old: T, saved: DeliveryWithLines): T {
  const named = new Map(((old as { lines?: DeliveryLineWithNames[] }).lines ?? []).map((line) => [line.id, line]));
  if (!saved.lines) return { ...old, ...saved };
  return { ...old, ...saved, lines: saved.lines.map((line) => ({ ...named.get(line.id), ...line })) };
}

/** Patches every cached list row and detail read of a saved delivery, keeping its line names. */
export function patchDeliveryCachesWithSavedRow(queryClient: QueryClient, saved: DeliveryWithLines): void {
  queryClient.setQueriesData<PaginatedDeliveries>({ queryKey: deliveryKeys.lists() }, (old) => old && {
    ...old,
    items: old.items.map((item) => item.id === saved.id ? withLineNames(item, saved) : item),
  });
  // The detail prefix covers the plain detail and the relations read.
  queryClient.setQueriesData<object>({ queryKey: deliveryKeys.detail(saved.id) }, (old) => old && withLineNames(old, saved));
}

// ============================================
// Query Hooks
// ============================================

/**
 * Hook to fetch paginated list of deliveries with filtering
 */
export function useDeliveries(
  filters?: Partial<DeliveryFilterData>,
  options?: { enabled?: boolean },
) {
  return useExactIdChunkedList({
    filters,
    chunkSize: EXACT_ID_CHUNK_SIZE,
    queryKey: deliveryKeys.list,
    fetcher: async (request) => unwrap(await getDeliveriesFn(request)),
    staleTime: 30000,
    enabled: options?.enabled,
  });
}

/**
 * Hook to fetch a delivery with all its relations
 */
export function useDeliveryWithRelations(deliveryId: string, enabled = true) {
  return useQuery({
    queryKey: deliveryKeys.detailWithRelations(deliveryId),
    queryFn: async () => unwrap(await getDeliveryWithRelationsFn(deliveryId)),
    enabled: enabled && !!deliveryId,
    staleTime: 30000,
  });
}

/**
 * Reads one delivery fresh, for a sheet that must reopen its form on the
 * record's new version (after a deliberate refresh from location).
 */
export function useFetchDeliveryWithRelations() {
  const queryClient = useQueryClient();
  return (deliveryId: string) => queryClient.fetchQuery({
    queryKey: deliveryKeys.detailWithRelations(deliveryId),
    queryFn: async () => unwrap(await getDeliveryWithRelationsFn(deliveryId)),
    staleTime: 0,
  });
}

/**
 * Hook to fetch delivery statistics
 */
export function useDeliveryStats(
  filters?: {
    facilityId?: string;
    creditBatchId?: string;
    fromDate?: Date;
    toDate?: Date;
  },
  options?: { enabled?: boolean },
) {
  return useQuery({
    queryKey: deliveryKeys.stats(filters),
    queryFn: async () => unwrap(await getDeliveryStatsFn(filters)),
    staleTime: 30000,
    enabled: options?.enabled,
  });
}

// ============================================
// Mutation Hooks
// ============================================

/**
 * Hook to create a new delivery
 */
export function useCreateDelivery(
  callbacks?: MutationCallbacks<Delivery, CreateDeliveryData>
) {
  const queryClient = useQueryClient();

  return useMutation({
    meta: recordLockMeta(RECORD_LOCK_TOUCHES.delivery),
    mutationFn: async (data: CreateDeliveryData) => {
      const result = await createDeliveryFn(data);
      if (!result.success) throwActionError(result);
      return result.data;
    },
    onMutate: async (variables) => {
      await callbacks?.onMutate?.(variables);
    },
    onSuccess: async (data, variables) => {
      for (const row of data.savedProducts) {
        patchListCachesWithSavedRow(queryClient, biocharProductKeys.lists(), row);
        queryClient.setQueryData(biocharProductKeys.detail(row.id), (old: object | undefined) => old ? { ...old, ...row } : old);
      }
      void queryClient.invalidateQueries({ queryKey: biocharProductKeys.lists() });
      void queryClient.invalidateQueries({ queryKey: biocharProductKeys.statsPrefix() });
      void queryClient.invalidateQueries({ queryKey: biocharProductKeys.details() });
      // Invalidate all delivery lists
      queryClient.invalidateQueries({ queryKey: deliveryKeys.lists() });
      // Invalidate stats
      queryClient.invalidateQueries({ queryKey: deliveryKeys.statsPrefix() });
      queryClient.invalidateQueries({ queryKey: dashboardOverviewKeys.all });
      void invalidateRecordedTransport(queryClient);
      // Delivery writes resync the derived biochar distribution leg and its
      // evidence set, inputs to certification readiness.
      void invalidateCertificationReadiness(queryClient);
      void queryClient.invalidateQueries({ queryKey: outputStockKeys.all });
      invalidateStockEntityQueries(queryClient, "delivery");
      // Every delivery write moves its order's derived fulfillment: lists and the
      // `?order=` detail read alike.
      void queryClient.invalidateQueries({ queryKey: orderKeys.all });
      // Pre-populate the detail cache with the new delivery
      queryClient.setQueryData(deliveryKeys.detail(data.id), data);

      await callbacks?.onSuccess?.(data, variables);
    },
    onError: async (error, variables) => {
      invalidateAfterFailedStockSave(queryClient);
      await callbacks?.onError?.(error, variables);
    },
    onSettled: async (data, error, variables) => {
      await callbacks?.onSettled?.(data, error, variables);
    },
  });
}

/**
 * Hook to update an existing delivery
 */
export function useUpdateDelivery(
  callbacks?: MutationCallbacks<Delivery, UpdateDeliveryData>
) {
  const queryClient = useQueryClient();

  return useMutation({
    meta: recordLockMeta(RECORD_LOCK_TOUCHES.delivery),
    mutationFn: async (data: UpdateDeliveryData) => {
      const result = await updateDeliveryFn(data);
      if (!result.success) {
        throwActionError(result);
      }
      return result.data;
    },
    onMutate: async (variables) => {
      // Cancel outgoing refetches
      await queryClient.cancelQueries({
        queryKey: deliveryKeys.detail(variables.deliveryId),
      });
      await queryClient.cancelQueries({
        queryKey: deliveryKeys.lists(),
      });

      // Snapshot previous values for rollback
      const previousDelivery = queryClient.getQueryData<DeliveryWithLines>(
        deliveryKeys.detail(variables.deliveryId)
      );
      const previousLists = queryClient.getQueriesData<PaginatedDeliveries>({
        queryKey: deliveryKeys.lists(),
      });

      // Keep saved line IDs, stock-derived dry mass and relation labels until the write returns.
      const { lines: requested, ...trip } = variables;
      const optimisticRow = <T extends DeliveryWithLines>(saved: T): T => ({
        ...saved,
        ...trip,
        lines: saved.lines.map(line => {
          const change = requested?.find(input => input.id === line.id);
          return change ? { ...line, deliveredWetMassKg: change.deliveredWetMassKg, moistureContentPercent: change.moisturePercent ?? line.moistureContentPercent } : line;
        }),
        updatedAt: new Date(),
      });
      if (previousDelivery) {
        queryClient.setQueryData(deliveryKeys.detail(variables.deliveryId), optimisticRow(previousDelivery));
      }
      previousLists.forEach(([queryKey]) => {
        queryClient.setQueryData<PaginatedDeliveries>(queryKey, old => old && ({
          ...old,
          items: old.items.map(item => item.id === variables.deliveryId ? optimisticRow(item) : item),
        }));
      });
      await callbacks?.onMutate?.(variables);

      return { previousDelivery, previousLists };
    },
    onSuccess: async ({ savedProducts, ...data }, variables) => {
      if (variables.lines) {
        await Promise.all([applicationKeys.deliveryOptions(data.facilityId), applicationKeys.deliveryOptions()]
          .map(queryKey => queryClient.invalidateQueries({ queryKey })));
      }
      // A mass or moisture edit re-posted stock: merge the products' new versions, then refresh what reads stock.
      for (const row of savedProducts) {
        patchListCachesWithSavedRow(queryClient, biocharProductKeys.lists(), row);
        queryClient.setQueryData(biocharProductKeys.detail(row.id), (old: object | undefined) => old ? { ...old, ...row } : old);
      }
      if (savedProducts.length) {
        for (const key of [biocharProductKeys.all, storageLocationKeys.all, chainOfCustodyKeys.all]) {
          void queryClient.invalidateQueries({ queryKey: key });
        }
      }
      void queryClient.invalidateQueries({ queryKey: creditBatchKeys.all });
      // Update cache with actual server data, keeping the names each cached line is read by.
      patchDeliveryCachesWithSavedRow(queryClient, data);

      // Invalidate to ensure consistency
      queryClient.invalidateQueries({
        queryKey: deliveryKeys.detailWithRelations(data.id),
      });
      queryClient.invalidateQueries({ queryKey: deliveryKeys.lists() });
      queryClient.invalidateQueries({ queryKey: deliveryKeys.statsPrefix() });
      queryClient.invalidateQueries({ queryKey: dashboardOverviewKeys.all });
      void invalidateRecordedTransport(queryClient);
      // Delivery writes resync the derived biochar distribution leg and its
      // evidence set, inputs to certification readiness.
      void invalidateCertificationReadiness(queryClient);
      void queryClient.invalidateQueries({ queryKey: outputStockKeys.all });
      invalidateStockEntityQueries(queryClient, "delivery");
      // Every delivery write moves its order's derived fulfillment: lists and the
      // `?order=` detail read alike.
      void queryClient.invalidateQueries({ queryKey: orderKeys.all });

      await callbacks?.onSuccess?.(data, variables);
    },
    onError: async (error, variables, context) => {
      invalidateAfterFailedStockSave(queryClient);
      // Rollback to previous values on error
      if (context) {
        const { previousDelivery, previousLists } = context as {
          previousDelivery?: Delivery;
          previousLists?: [readonly unknown[], PaginatedDeliveries | undefined][];
        };

        if (previousDelivery) {
          queryClient.setQueryData(
            deliveryKeys.detail(variables.deliveryId),
            previousDelivery
          );
        }

        previousLists?.forEach(([queryKey, data]) => {
          if (data) {
            queryClient.setQueryData(queryKey, data);
          }
        });
      }

      await callbacks?.onError?.(error, variables);
    },
    onSettled: async (data, error, variables) => {
      queryClient.invalidateQueries({
        queryKey: deliveryKeys.detail(variables.deliveryId),
      });

      await callbacks?.onSettled?.(data, error, variables);
    },
  });
}

/**
 * Hook to delete a delivery
 */
export function useDeleteDelivery(callbacks?: MutationCallbacks<void, DeleteDeliveryData>) {
  const queryClient = useQueryClient();

  return useMutation({
    meta: recordLockMeta(RECORD_LOCK_TOUCHES.delivery),
    mutationFn: async (variables: DeleteDeliveryData) => {
      const result = await deleteDeliveryFn(variables);
      if (!result.success) {
        throwActionError(result);
      }
      return;
    },
    onMutate: async (variables) => {
      const { deliveryId } = variables;
      // Cancel outgoing refetches
      await queryClient.cancelQueries({
        queryKey: deliveryKeys.lists(),
      });

      // Snapshot previous values for rollback
      const previousDelivery = queryClient.getQueryData<Delivery>(
        deliveryKeys.detail(deliveryId)
      );
      const previousLists = queryClient.getQueriesData<PaginatedDeliveries>({
        queryKey: deliveryKeys.lists(),
      });

      // Optimistically remove delivery from all list caches
      previousLists.forEach(([queryKey]) => {
        queryClient.setQueryData<PaginatedDeliveries>(queryKey, (old) => {
          if (!old) return old;
          return {
            ...old,
            items: old.items.filter((item) => item.id !== deliveryId),
            total: Math.max(0, old.total - 1),
          };
        });
      });

      await callbacks?.onMutate?.(variables);

      return { previousDelivery, previousLists };
    },
    onSuccess: async (_, variables) => {
      const { deliveryId } = variables;
      // Remove specific delivery from cache
      queryClient.removeQueries({ queryKey: deliveryKeys.detail(deliveryId) });
      queryClient.removeQueries({
        queryKey: deliveryKeys.detailWithRelations(deliveryId),
      });
      // Invalidate lists and stats for consistency
      queryClient.invalidateQueries({ queryKey: deliveryKeys.lists() });
      queryClient.invalidateQueries({ queryKey: deliveryKeys.statsPrefix() });
      queryClient.invalidateQueries({ queryKey: dashboardOverviewKeys.all });
      void invalidateRecordedTransport(queryClient);
      void queryClient.invalidateQueries({ queryKey: biocharProductKeys.lists() });
      void queryClient.invalidateQueries({ queryKey: biocharProductKeys.statsPrefix() });
      void queryClient.invalidateQueries({ queryKey: biocharProductKeys.details() });
      void queryClient.invalidateQueries({ queryKey: storageLocationKeys.all });
      // Deleting a delivery shrinks the derived biochar leg's evidence set.
      void invalidateCertificationReadiness(queryClient);
      void queryClient.invalidateQueries({ queryKey: outputStockKeys.all });
      invalidateStockEntityQueries(queryClient, "delivery");
      // Every delivery write moves its order's derived fulfillment: lists and the
      // `?order=` detail read alike.
      void queryClient.invalidateQueries({ queryKey: orderKeys.all });

      await callbacks?.onSuccess?.(undefined, variables);
    },
    onError: async (error, variables, context) => {
      const { deliveryId } = variables;
      invalidateAfterFailedStockSave(queryClient);
      // Rollback to previous values on error
      if (context) {
        const { previousDelivery, previousLists } = context as {
          previousDelivery?: Delivery;
          previousLists?: [readonly unknown[], PaginatedDeliveries | undefined][];
        };

        if (previousDelivery) {
          queryClient.setQueryData(
            deliveryKeys.detail(deliveryId),
            previousDelivery
          );
        }

        previousLists?.forEach(([queryKey, data]) => {
          if (data) {
            queryClient.setQueryData(queryKey, data);
          }
        });
      }

      if (error instanceof StaleVersionError) {
        queryClient.invalidateQueries({ queryKey: deliveryKeys.lists() });
        queryClient.invalidateQueries({ queryKey: deliveryKeys.detail(deliveryId) });
      }
      await callbacks?.onError?.(error, variables);
    },
    onSettled: async (data, error, variables) => {
      queryClient.invalidateQueries({ queryKey: deliveryKeys.lists() });

      await callbacks?.onSettled?.(data, error, variables);
    },
  });
}

// ============================================
// Cache Invalidation Utilities
// ============================================
