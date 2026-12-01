import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { applyRemovalTemplateSetup, loadRemovalTemplateSetup } from "@/fn/certification/removal-template-setup";
import { loadRemovalTemplateFactors } from "@/fn/certification/removal-template-factors";
import type { ApplyRemovalTemplateSetupInput } from "@/schemas/removal-template-setup";
import { certificationKeys } from "./certification-query-keys";
import { invalidateCertificationReadiness } from "./stale-reads";
import { creditBatchKeys } from "./credit-batch-query-keys";
import { activityKeys } from "./activity-query-keys";
import { invalidateOnboardingProgress } from "./use-onboarding";
import { throwActionError } from "@/lib/stale-version";
import { unwrap } from "./types";

async function refreshRemovalTemplateFactors(client: QueryClient, facilityId: string) {
  const filters = { queryKey: certificationKeys.removalTemplateFactors(facilityId) };
  // An initial factor read can still be in flight with the previous observation.
  await client.cancelQueries(filters);
  void client.invalidateQueries(filters);
}

export function useRemovalTemplateSetup(facilityId: string, enabled = true) {
  const client = useQueryClient();
  return useQuery({ queryKey: certificationKeys.removalTemplateSetup(facilityId),
    queryFn: async () => {
      try {
        return unwrap(await loadRemovalTemplateSetup(facilityId));
      } finally {
        await refreshRemovalTemplateFactors(client, facilityId);
      }
    },
    enabled: enabled && !!facilityId, staleTime: 0 });
}

/** Each component's fixed CO₂e factor, from the template as noma last read it (#1722). */
export function useRemovalTemplateFactors(facilityId: string) {
  return useQuery({ queryKey: certificationKeys.removalTemplateFactors(facilityId),
    queryFn: async () => unwrap(await loadRemovalTemplateFactors(facilityId)), enabled: !!facilityId });
}

export function useApplyRemovalTemplateSetup() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (input: ApplyRemovalTemplateSetupInput) => {
      const result = await applyRemovalTemplateSetup(input);
      if (!result.success) throwActionError(result);
      return result.data;
    },
    onSuccess: async (_data, input) => {
      // Readiness already invalidates all certification queries, including factors.
      await client.cancelQueries({ queryKey: certificationKeys.removalTemplateFactors(input.facilityId) });
      invalidateOnboardingProgress(client, input.facilityId);
      await Promise.all([
        invalidateCertificationReadiness(client),
        client.invalidateQueries({ queryKey: creditBatchKeys.all }),
        client.invalidateQueries({ queryKey: activityKeys.all }),
      ]);
    },
    // The observation can be refreshed before the apply action rejects stale input.
    onError: (_error, input) => refreshRemovalTemplateFactors(client, input.facilityId),
  });
}
