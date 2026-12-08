export const feedstockTypeKeys = {
  all: ["feedstock-types"] as const,
  canManage: () => [...feedstockTypeKeys.all, "can-manage"] as const,
  detail: (id: string) => ["feedstock-types", "detail", id] as const,
  list: () => ["feedstock-types", "list"] as const,
};
