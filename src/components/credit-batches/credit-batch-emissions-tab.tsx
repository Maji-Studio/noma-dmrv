"use client";

/**
 * The batch page's Emissions tab: the one place a credit batch's emissions are
 * read and recorded (KPI strip, lines, manual entries, previous / next batch
 * when opened from the Emissions list).
 */
import { EmissionAllocationSection } from "@/components/emissions/allocation";
import { BatchEmissions } from "@/components/emissions/batch-emissions";
import { TemplatePermissionProvider } from "@/components/emissions/template-permission";
import { useCreditBatchPage } from "./credit-batch-page-context";
import { carbonEstimateGap } from "@/lib/certification/carbon-estimate-gap";

export function CreditBatchEmissionsTab() {
  const { batch, canManage, readOnly, facilityTimeZone } = useCreditBatchPage();
  return (
    // No tab panel frame: the counts and the component table bring their own, as Activities does.
    <div data-testid="credit-batch-emissions-tab" className="min-w-0">
      <TemplatePermissionProvider canManage={canManage}>
        <BatchEmissions
          key={batch.id}
          facilityId={batch.facilityId}
          readOnly={!!readOnly}
          timeZone={facilityTimeZone}
          batch={{ creditBatchId: batch.id, code: batch.code, startDate: batch.startDate, endDate: batch.endDate }}
          co2eStored={{
            tonnes: batch.co2eStoredPreview?.co2eStoredTonnes ?? null,
            gap: carbonEstimateGap(batch.co2eStoredPreview?.missingInputs ?? []),
          }}
        />
      </TemplatePermissionProvider>
      <div className="mt-32"><EmissionAllocationSection creditBatchId={batch.id} /></div>
    </div>
  );
}
