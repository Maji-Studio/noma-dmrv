export const productionSampleKeys = {
  all: ["productionSamples"] as const,
  lists: () => [...productionSampleKeys.all, "list"] as const,
  list: (productionRunId: string) =>
    [...productionSampleKeys.lists(), productionRunId] as const,
};
