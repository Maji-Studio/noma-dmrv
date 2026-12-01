"use server";

import { getCertifierProjectByFacility } from "@/data-access/certification";
import { listPinnedRemovalTemplateIds } from "@/data-access/credit-batch-removal-template";
import { getLatestTemplateObservation } from "@/data-access/removal-template-observations";
import { requireOrgFacility } from "@/data-access/utils";
import { removalTemplateFactors } from "@/lib/certification/removal-template-factors";
import { ISOMETRIC_PROVIDER } from "@/lib/certification/shared";
import { loadRemovalTemplateReviewSchema } from "@/schemas/removal-template-review";
import { withAction } from "../with-action";

/**
 * The facility's Removal template as noma last read it, with each component's
 * fixed CO₂e factor. Local only: no Isometric call, so it reads the same with
 * or without a live connection. Null when no template has been read yet.
 */
export async function loadRemovalTemplateFactors(facilityId: string) {
  return withAction(async (ctx) => {
    const id = loadRemovalTemplateReviewSchema.parse(facilityId);
    await requireOrgFacility(ctx, id);
    const mapping = await getCertifierProjectByFacility(ctx, id, ISOMETRIC_PROVIDER);
    const templateId = mapping?.removalTemplateId ?? (await listPinnedRemovalTemplateIds(ctx, id))[0] ?? null;
    if (!templateId) return null;
    const observation = await getLatestTemplateObservation(ctx, ISOMETRIC_PROVIDER, templateId);
    return observation ? removalTemplateFactors(observation) : null;
  });
}
