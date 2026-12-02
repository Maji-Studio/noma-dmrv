import { CLI_OPERATION_DEADLINE_MS, OPERATION_DEADLINE_MS } from "@/config/operations";
import { cliOrgContextStore } from "@/lib/auth/cli-org-context-store";

/** The runner default: CLI runs (the seed) get the longer CLI budget, requests keep the request budget. */
export function defaultOperationDeadlineMs(): number {
  return cliOrgContextStore.getStore() ? CLI_OPERATION_DEADLINE_MS : OPERATION_DEADLINE_MS;
}
