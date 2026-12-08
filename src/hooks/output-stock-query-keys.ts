import type { LinkedOutputBinInventoryInput, OutputStockPreviewInput, OutputSubBinsInput } from "@/types/output-stock";

export const outputStockKeys = {
  all: ["outputStock"] as const,
  preview: (input: OutputStockPreviewInput | null) => ["outputStock", "preview", input] as const,
  balance: (storageLocationId: string, facilityId: string, occurredAt?: string) => ["outputStock", "balance", storageLocationId, facilityId, occurredAt ?? "now"] as const,
  history: (id: string) => ["outputStock", "history", id] as const,
  subBins: (input: OutputSubBinsInput | null) => ["outputStock", "subBins", input] as const,
  linkedInventory: (input: LinkedOutputBinInventoryInput | null) => [...outputStockKeys.all, "linkedInventory", input] as const,
  matching: (facilityId: string, formulationId: string) => ["outputStock", "matching", facilityId, formulationId] as const,
};
