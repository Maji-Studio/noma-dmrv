"use client";

import { useQuery } from "@tanstack/react-query";
import { getStockAvailabilityFn } from "@/fn/stock-availability";
import type { StockAvailabilityRequest } from "@/schemas/stock-availability";
import { unwrap } from "./types";
import { stockAvailabilityKeys } from "./stock-availability-query-keys";

const STOCK_AVAILABILITY_STALE_TIME_MS = 0;

export function useStockAvailability(
  request: StockAvailabilityRequest | null,
) {
  return useQuery({
    queryKey: stockAvailabilityKeys.detail(request),
    queryFn: async () => {
      if (!request) return null;
      return unwrap(await getStockAvailabilityFn(request));
    },
    enabled: request !== null,
    staleTime: STOCK_AVAILABILITY_STALE_TIME_MS,
  });
}
