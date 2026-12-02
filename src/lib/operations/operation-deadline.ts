import { CLI_OPERATION_DEADLINE_MS, OPERATION_DEADLINE_MS } from "@/config/operations";
import { isCliOrgContextActive } from "@/lib/auth/cli-org-context-active";

/** The runner default: CLI runs (the seed) get the longer CLI budget, requests keep the request budget. */
export function defaultOperationDeadlineMs(): number {
  return isCliOrgContextActive() ? CLI_OPERATION_DEADLINE_MS : OPERATION_DEADLINE_MS;
}
