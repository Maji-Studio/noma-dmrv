export const productionRunReadingKeys = {
  all: ["productionRunReadings"] as const,
  lists: () => [...productionRunReadingKeys.all, "list"] as const,
  list: (productionRunId?: string, facilityId?: string) =>
    [...productionRunReadingKeys.lists(), productionRunId, facilityId] as const,
};
