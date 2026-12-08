import type { StockAvailabilityRequest } from "@/schemas/stock-availability";

export const stockAvailabilityKeys = {
  all: ["stock-availability"] as const,
  detail: (request: StockAvailabilityRequest | null) =>
    [...stockAvailabilityKeys.all, request] as const,
};
