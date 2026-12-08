import { feedstockBinStockKeys } from "./feedstock-bin-stock-keys";
import { chainOfCustodyKeys } from "./chain-of-custody-query-keys";
import type { QueryClient } from "@tanstack/react-query";
import type { EntityType } from "@/components/forms/entity-select/types";

export const entityKeys = {
  lists: () => ["entities"] as const,
  listPrefix: (entityType: EntityType) =>
    [...entityKeys.lists(), entityType] as const,
  list: (
    entityType: EntityType,
    search?: string,
    filterBy?: Record<string, string>,
  ) => [...entityKeys.listPrefix(entityType), search, filterBy] as const,
  details: () => ["entity"] as const,
  detailPrefix: (entityType: EntityType) =>
    [...entityKeys.details(), entityType] as const,
  detail: (
    entityType: EntityType,
    id: string | undefined,
    filterBy?: Record<string, string>,
  ) =>
    [...entityKeys.detailPrefix(entityType), id, ...(filterBy ? [filterBy] : [])] as const,
};

export const ENTITY_LIST_STALE_TIME_MS = 30_000;
export const ENTITY_DETAIL_STALE_TIME_MS = 60_000;

const stockEntityDependencies = {
  feedstock: ["storageLocation"],
  productionRun: ["storageLocation"],
  biocharProduct: ["storageLocation", "biocharProduct"],
  delivery: ["storageLocation", "biocharProduct", "order"],
  order: ["order"],
  binMovement: ["storageLocation"],
} as const satisfies Record<string, readonly EntityType[]>;

export type StockMutationType = keyof typeof stockEntityDependencies;

/**
 * Refresh every EntitySelect cache for one entity type (its option lists and
 * its by-id details) so the pickers never serve a stale or deleted option.
 */
export function invalidateEntityTypeQueries(
  queryClient: QueryClient,
  entityType: EntityType,
) {
  void queryClient.invalidateQueries({
    queryKey: entityKeys.listPrefix(entityType),
  });
  void queryClient.invalidateQueries({
    queryKey: entityKeys.detailPrefix(entityType),
  });
}

/** Refresh EntitySelect stock captions after a successful inventory mutation. */
export function invalidateStockEntityQueries(
  queryClient: QueryClient,
  mutationType: StockMutationType,
) {
  if (mutationType === "feedstock" || mutationType === "productionRun" || mutationType === "biocharProduct" || mutationType === "binMovement") {
    void queryClient.invalidateQueries({ queryKey: feedstockBinStockKeys.all });
  }
  // A trace shows its bins' Stock now, which any stock movement changes, even
  // one outside that trace's lineage.
  void queryClient.invalidateQueries({ queryKey: chainOfCustodyKeys.all });
  for (const entityType of stockEntityDependencies[mutationType]) {
    invalidateEntityTypeQueries(queryClient, entityType);
  }
}
