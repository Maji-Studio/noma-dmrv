import { creditBatchKeys } from "./credit-batch-query-keys";

export const linkedCreditBatchMemberKeys = {
  detail: (id: string) => [...creditBatchKeys.all, "linked-credit-batch-members", id] as const,
};
