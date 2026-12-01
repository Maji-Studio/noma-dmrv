/**
 * Settings, Removal templates (Q10): a summary card for the working facility's
 * Removal template, with the setup dialog (#1276) behind its buttons.
 * Removal readiness blockers link here, so every member can read which
 * components block a Removal; only Admins set templates up.
 *
 * `?setup=` (with `template`) opens the dialog; the credit
 * "Answer in Settings" links arrive that way.
 */
"use client";

import { RemovalTemplateFactors } from "@/components/certification/removal-template-factors";
import { RemovalTemplateSummaryCard } from "@/components/certification/removal-template-summary-card";
import { SelectFacilityEmptyState } from "@/components/navigation";
import { useFacilityContext } from "@/hooks/use-facility-context";

export function RemovalTemplatesSettingsPane() {
  const { facilityId } = useFacilityContext();

  if (!facilityId) {
    return (
      <SelectFacilityEmptyState description="Choose a facility from the sidebar to review its Removal templates." />
    );
  }

  return (
    <div className="flex flex-col gap-24">
      <RemovalTemplateSummaryCard
        key={`removal-template-summary-${facilityId}`}
        facilityId={facilityId}
      />
      <RemovalTemplateFactors key={`removal-template-factors-${facilityId}`} facilityId={facilityId} />
    </div>
  );
}
