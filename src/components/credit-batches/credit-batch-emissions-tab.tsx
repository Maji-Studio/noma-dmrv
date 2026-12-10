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
import { co2eStoredOf } from "@/components/emissions/co2e-balance-model";

export function CreditBatchEmissionsTab() {
  const { batch, batchRefreshFailed, retryBatch, retryingBatch, canManage, readOnly, facilityTimeZone } = useCreditBatchPage();
  // A marked batch is closed like a sent one: entries and files are read-only, comments stay open.
  const certified = batch.certifiedAt != null;
  return (
    // No tab panel frame: the counts and the component table bring their own, as Activities does.
    <div data-testid="credit-batch-emissions-tab" className="min-w-0">
      <TemplatePermissionProvider canManage={canManage}>
        <BatchEmissions
          key={batch.id}
          facilityId={batch.facilityId}
          readOnly={!!readOnly || certified}
          commentsOpen={certified && !readOnly}
          hideOpenWork={certified}
          timeZone={facilityTimeZone}
          batch={{ creditBatchId: batch.id, code: batch.code, startDate: batch.startDate, endDate: batch.endDate }}
          // No stored figure to build a net from while the batch failed to refresh: the chart and net stay hidden, as on Traceability.
          co2eStored={batchRefreshFailed ? undefined : co2eStoredOf(batch, { readOnly: !!readOnly, certified })}
          batchRefreshError={batchRefreshFailed ? { retry: retryBatch, busy: retryingBatch } : undefined}
        />
      </TemplatePermissionProvider>
      <div className="mt-32"><EmissionAllocationSection creditBatchId={batch.id} /></div>
    </div>
  );
}
