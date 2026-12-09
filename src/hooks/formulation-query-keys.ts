import type { FormulationFilterData } from "@/schemas/formulations";

export const formulationKeys = {
  all: ["formulations"] as const,
  lists: () => [...formulationKeys.all, "list"] as const,
  list: (filters?: Partial<FormulationFilterData>) =>
    [...formulationKeys.lists(), filters] as const,
  stats: (filters?: { archived?: boolean }) =>
    [...formulationKeys.all, "stats", filters] as const,
  statsPrefix: () => [...formulationKeys.all, "stats"] as const,
  details: () => [...formulationKeys.all, "detail"] as const,
  detail: (id: string) => [...formulationKeys.details(), id] as const,
  options: () => [...formulationKeys.all, "options"] as const,
  codeCheck: (code: string, excludeId?: string) =>
    [...formulationKeys.all, "codeCheck", code, excludeId] as const,
};
