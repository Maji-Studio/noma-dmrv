export const productionIncidentKeys = {
  all: ["productionIncidents"] as const,
  lists: () => [...productionIncidentKeys.all, "list"] as const,
  list: (productionRunId: string) =>
    [...productionIncidentKeys.lists(), productionRunId] as const,
};
