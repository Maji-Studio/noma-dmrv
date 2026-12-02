import { cliOrgContextStore } from "./cli-org-context-store";

/**
 * Read-only view of the CLI org-context seam: true while a CLI (the Mafinga
 * seed) runs server actions through `runWithCliOrgContext`. Shared code may
 * import this; only `src/lib/cli/org-context.ts` writes the store.
 */
export function isCliOrgContextActive(): boolean {
  return cliOrgContextStore.getStore() !== undefined;
}
