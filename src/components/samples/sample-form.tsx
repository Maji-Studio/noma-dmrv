/**
 * SampleForm component
 * Reusable sample form with React Hook Form integration
 *
 * Flat labeled sections (the production-run form grammar — mono section
 * labels + hairline dividers, no accordions). A sample anchors on ONE credit
 * batch (issue #309); the batch's declared durability tier is inherited, never
 * selected here — progressive disclosure only where the data demands it: the
 * 1000-year sections appear when the batch is 1000-year, nutrient fields with
 * the claim checkbox.
 *
 * The Evidence step sits outside the form so its document editor can nest
 * its own form. FormSpine numbers it on the same rail:
 * 1. Sample information - credit batch, samplingTime, lab details
 * 2. Lab analysis - carbon, ash and elemental percentages in one grid
 * 3. Physical properties - bulkDensity, pH, saltContent, moisture
 * 4. Stability ratios - O:C ratio entered, H:C and O:C derived (durability tier
 *    shown, inherited from the batch)
 * Optional 1000-year measurements: mean R₀ reflectance and TGA carbon
 * 5. Nutrient claims (conditional) - P, K, Mg, Ca, Fe
 * 6. Evidence & documents
 */
"use client";

import { useLatchedSubmit } from "@/hooks/use-latched-submit";
import { numericValue } from "@/lib/form-utils";
import { facilityTimeCue } from "@/lib/date-utils";
import { useFacilityClock, useFacilityContext } from "@/hooks/use-facility-context";
import { useBatchDurabilitySummary } from "@/hooks/use-certification";

import { useEffect, useId } from "react";
import { useForm, useController, Controller } from "react-hook-form";
import { useSaveRefusal, type SaveRefusalHandler } from "@/components/forms/use-save-refusal";
import { zodResolver } from "@hookform/resolvers/zod";
import { FlaskIcon, FireIcon, CubeIcon, CalculatorIcon, EyeIcon, ThermometerIcon } from "@phosphor-icons/react/dist/ssr";
import { FormField, FormInput, EntitySelect, FormActions, FormSection, FormSpine, MoistureField, makeCertFieldStatus, useSelectDefault } from "@/components/forms";
import { EventTimeInput } from "@/components/forms/event-time-input";
import { labOToCOrgRatioDefault, prepareSampleSubmission, resolveSamplingClock } from "./sample-form-values";
import { ResolvedErrorRevalidator } from "@/components/forms";
import { isCertifyFormField } from "@/lib/certification/certify-field-registry";
import { RATIO_MAX_MESSAGE } from "@/schemas/helpers";
import {
  formatSampleRatio,
  previewSampleRatios,
  SampleRatioCapError,
} from "@/lib/calculations/sample-ratios";
import {
  sampleFormSchema,
  formatDurabilityOption,
  getSampleCarbonReconciliationErrors,
  type SampleFormData,
} from "@/schemas/samples";
import { numberInputConstraintsFor } from "@/lib/number-input-constraints";
import { SampleDerivedRatios } from "./sample-derived-ratios";
import { SampleEligibilityAdvisory } from "./sample-eligibility-advisory";
import { SampleBatchProgress } from "./sample-batch-progress";
import { SampleCreditBatchLine } from "./sample-credit-batch-line";
import { SampleNutrientFields } from "./sample-nutrient-fields";
import { SampleEvidenceSection } from "./sample-trailing-sections";
import type { SampleWithRelations } from "@/data-access/samples";
import type { UseDeferredAttachmentsResult } from "@/hooks/use-deferred-attachments";
import {
  H_TO_C_ORG_ELIGIBILITY_MAX,
  O_TO_C_ORG_ELIGIBILITY_MAX,
} from "@/lib/calculations/biochar-eligibility";

// ============================================
// Constants
// ============================================

const NO_FACILITY_SENTINEL = "__none__";
/** Native min, max and step for each number input, read from the schema. */
const numberBounds = numberInputConstraintsFor(sampleFormSchema);

// ============================================
// Component
// ============================================

interface SampleFormProps {
  /** Existing sample data for editing (undefined for create mode) */
  sample?: SampleWithRelations;
  /** Pre-selected credit batch ID (e.g. from a batch detail deep link) */
  creditBatchId?: string;
  /** Form submission handler */
  /** `onRefusal` shows a refused save at the fields it names (#1327). */
  onSubmit: (data: SampleFormData, onRefusal: SaveRefusalHandler) => Promise<void> | void;
  /** Cancel button handler */
  onCancel?: () => void;
  /** Whether the form is currently submitting */
  isSubmitting?: boolean;
  /** Submission-level error shown with the action footer */
  errorMessage?: string;
  /** Custom label for the submit button */
  submitLabel?: string;
  deferredAttachments?: UseDeferredAttachmentsResult;
  onRetryDeferredAttachments?: (key?: string) => Promise<unknown>;
  onRemoveDeferredAttachment?: (key: string) => void;
}

export function SampleForm({
  sample,
  creditBatchId: preselectedCreditBatchId,
  onSubmit,
  onCancel,
  isSubmitting = false,
  errorMessage,
  submitLabel,
  deferredAttachments,
  onRetryDeferredAttachments,
  onRemoveDeferredAttachment,
}: SampleFormProps) {
  const latched = useLatchedSubmit();
  const formId = useId();
  const isEditMode = !!sample;
  const { facilityId: contextFacilityId } = useFacilityContext();

  const defaultValues = {
      creditBatchId: preselectedCreditBatchId || sample?.creditBatchId || "",
      // An instant; EventTimeInput shows it on the batch facility's clock.
      samplingTime: sample?.samplingTime ? new Date(sample.samplingTime).toISOString() : "",
      labName: sample?.labName ?? "",
      labAccreditation: sample?.labAccreditation ?? "",
      // null, not "": the field reads an empty date as null, so "" would read as an edit.
      analysisDate: sample?.analysisDate ?? null,
      weightGrams: sample?.weightGrams ?? undefined,
      volumeMl: sample?.volumeMl ?? undefined,
      totalCarbonPercent: sample?.totalCarbonPercent ?? undefined,
      organicCarbonPercent: sample?.organicCarbonPercent ?? undefined,
      inorganicCarbonPercent: sample?.inorganicCarbonPercent ?? undefined,
      totalHydrogenPercent: sample?.totalHydrogenPercent ?? undefined,
      totalNitrogenPercent: sample?.totalNitrogenPercent ?? undefined,
      totalOxygenPercent: sample?.totalOxygenPercent ?? undefined,
      totalSulfurPercent: sample?.totalSulfurPercent ?? undefined,
      ashContentPercent: sample?.ashContentPercent ?? undefined,
      moistureContentPercent: sample?.moistureContentPercent ?? undefined,
      bulkDensityKgPerM3: sample?.bulkDensityKgPerM3 ?? undefined,
      ph: sample?.ph ?? undefined,
      saltContentGPerKg: sample?.saltContentGPerKg ?? undefined,
      hToCOrgRatio: sample?.hToCOrgRatio ?? undefined,
      // A ratio calculated from saved oxygen is not a lab figure; the preview shows it.
      oToCOrgRatio: labOToCOrgRatioDefault(sample),
      durabilityOption: null as SampleFormData["durabilityOption"],
      randomReflectanceR0Percent: sample?.randomReflectanceR0Percent ?? undefined,
      sReflectanceFraction: sample?.sReflectanceFraction ?? undefined,
      r0MeasurementCount: sample?.r0MeasurementCount ?? undefined,
      r0AnalysisDate: sample?.r0AnalysisDate ?? "",
      reactiveCarbonPercent: sample?.reactiveCarbonPercent ?? undefined,
      residualCarbonPercent: sample?.residualCarbonPercent ?? undefined,
      tgaAnalysisDate: sample?.tgaAnalysisDate ?? "",
      nutrientClaimEnabled: sample?.nutrientClaimEnabled ?? false,
      phosphorusPercent: sample?.phosphorusPercent ?? undefined,
      potassiumPercent: sample?.potassiumPercent ?? undefined,
      magnesiumPercent: sample?.magnesiumPercent ?? undefined,
      calciumPercent: sample?.calciumPercent ?? undefined,
      ironPercent: sample?.ironPercent ?? undefined,
  };

  const {
    register,
    handleSubmit,
    control,
    trigger,
    watch,
    setValue,
    resetField,
    setError,
    formState: { errors, dirtyFields },
  } = useForm({
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    resolver: zodResolver(sampleFormSchema) as any,
    // onTouched so spine markers can flag errors on blur, not only on submit.
    mode: "onTouched",
    defaultValues,
  });

  // CERT chips reflect the saved record (frozen), neutral while creating.
  // The saved O/C, not the editable lab default, which is empty when oxygen derives it.
  const certStatus = makeCertFieldStatus(
    isEditMode ? { ...defaultValues, oToCOrgRatio: sample?.oToCOrgRatio ?? undefined } : undefined,
  );

  // Watch fields for calculated values and conditional rendering
  const watchedCreditBatchId = watch("creditBatchId");
  const watchedDurabilityOption = watch("durabilityOption");
  const watchedHydrogenPercent = watch("totalHydrogenPercent");
  const watchedOxygenPercent = watch("totalOxygenPercent");
  const watchedTotalCarbonPercent = watch("totalCarbonPercent");
  const watchedOrganicCarbonPercent = watch("organicCarbonPercent");
  const watchedInorganicCarbonPercent = watch("inorganicCarbonPercent");
  const watchedReactiveCarbonPercent = watch("reactiveCarbonPercent");
  const watchedResidualCarbonPercent = watch("residualCarbonPercent");
  const watchedOToCOrgRatio = watch("oToCOrgRatio");
  const watchedNutrientClaimEnabled = watch("nutrientClaimEnabled");

  // The durability tier is NOT selected on the sample — it's the credit batch's
  // declared tier (issue #309). Sync it into form state from the batch summary
  // (the same query the progress panel below reads) so the conditional
  // 1000-year sections and their validation follow the chosen batch.
  const { data: batchSummary, status: batchSummaryStatus } = useBatchDurabilitySummary(
    watchedCreditBatchId || "",
    !!watchedCreditBatchId,
  );
  const batchDurabilityOption = batchSummary?.durabilityOption;
  // Sampling time is entered on the credit batch facility's clock (round 7
  // Q51), and only once that batch's zone is known: the context facility's
  // clock is never a stand-in, since a deep-linked sample's batch can sit in
  // another zone.
  const contextClock = useFacilityClock(contextFacilityId);
  const samplingClock = resolveSamplingClock({
    creditBatchId: watchedCreditBatchId,
    lookup: batchSummaryStatus,
    batchTimeZone: batchSummary?.facilityTimezone,
    placeholderTimeZone: contextClock.timeZone,
    cue: facilityTimeCue,
  });
  const setSelectDefault = useSelectDefault(control);
  // resetField only acts on a registered field; this one has no input of its own.
  useController({ name: "durabilityOption", control });
  useEffect(() => {
    // Derived from the batch, not typed: it becomes the form's baseline, so an
    // untouched form stays clean (no discard prompt on Cancel).
    resetField("durabilityOption", { defaultValue: batchDurabilityOption ?? null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [batchDurabilityOption]);

  // Clear 1000-year fields when switching to 200-year
  useEffect(() => {
    if (watchedDurabilityOption === "200_year") {
      setValue("randomReflectanceR0Percent", undefined);
      setValue("sReflectanceFraction", undefined);
      setValue("r0MeasurementCount", undefined);
      setValue("r0AnalysisDate", "");
      setValue("reactiveCarbonPercent", undefined);
      setValue("residualCarbonPercent", undefined);
      setValue("tgaAnalysisDate", "");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watchedDurabilityOption]);

  // Clear nutrient fields when nutrient claims disabled
  useEffect(() => {
    if (!watchedNutrientClaimEnabled) {
      setValue("phosphorusPercent", undefined);
      setValue("potassiumPercent", undefined);
      setValue("magnesiumPercent", undefined);
      setValue("calciumPercent", undefined);
      setValue("ironPercent", undefined);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watchedNutrientClaimEnabled]);

  // The ratios this sample will be saved with, from the helper the server
  // shares (round 7 Q50): H:C org always calculated, O:C org calculated
  // whenever oxygen is entered, the lab O:C org kept only without oxygen.
  const ratioPreview = previewSampleRatios({
    totalHydrogenPercent: watchedHydrogenPercent as number | null,
    totalOxygenPercent: watchedOxygenPercent as number | null,
    organicCarbonPercent: watchedOrganicCarbonPercent as number | null,
    oToCOrgRatio: watchedOToCOrgRatio as number | null | undefined,
  });

  const is1000Year = watchedDurabilityOption === "1000_year";
  const certifyContext = { sampling: batchSummary?.sampling, durabilityOption: watchedDurabilityOption };
  const isSampleCertifyField = (field: string) =>
    isCertifyFormField("sample", field, certifyContext);
  const liveCarbonErrors = getSampleCarbonReconciliationErrors({
    totalCarbonPercent: watchedTotalCarbonPercent,
    organicCarbonPercent: watchedOrganicCarbonPercent,
    inorganicCarbonPercent: watchedInorganicCarbonPercent,
    reactiveCarbonPercent: watchedReactiveCarbonPercent,
    residualCarbonPercent: watchedResidualCarbonPercent,
  });
  const organicCarbonError =
    liveCarbonErrors.organicCarbonPercent ??
    errors.organicCarbonPercent?.message;
  const inorganicCarbonError =
    liveCarbonErrors.inorganicCarbonPercent ??
    errors.inorganicCarbonPercent?.message;
  const residualCarbonError =
    liveCarbonErrors.residualCarbonPercent ??
    errors.residualCarbonPercent?.message;

  // O:Corg is the only typed ratio; H:Corg is always derived, so it reads as a
  // figure in the derived line below rather than as an input nobody can edit.
  const stabilityRatioFields = (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-16 gap-y-20">
      <FormField
        id="oToCOrgRatio"
        label="O:C org ratio"
        error={errors.oToCOrgRatio?.message}
        helperText="Enter the lab ratio when the lab reported no oxygen. With O% entered, the ratio is calculated from O% and C_org%."
        certifyRequired={isSampleCertifyField("oToCOrgRatio")}
        certifyStatus={certStatus("oToCOrgRatio")}
      >
        <FormInput
          id="oToCOrgRatio"
          type="number"
          {...numberBounds("oToCOrgRatio")}
          placeholder={
            ratioPreview.oToCOrgSource === "calculated" && ratioPreview.oToCOrgRatio !== null
              ? formatSampleRatio(ratioPreview.oToCOrgRatio)
              : "e.g., 0.15"
          }
          disabled={isSubmitting}
          error={!!errors.oToCOrgRatio}
          {...register("oToCOrgRatio", {
            setValueAs: numericValue,
          })}
        />
      </FormField>
    </div>
  );

  const defaultSubmitLabel = isEditMode ? "Update Sample" : "Create Sample";

  const refuseSave = useSaveRefusal({ control, setError, resetField, formId });
  const handleFormSubmit = latched(handleSubmit((entered) => {
    if (!samplingClock.ready) {
      setError("samplingTime", { type: "validate", message: samplingClock.hint });
      return;
    }
    // Emptied inputs clear, and the ratios are calculated as the server will
    // store them. They are injected after the zod resolver ran, so the shared
    // helper re-checks the numeric(7,6) cap; an out-of-range ratio would
    // otherwise only surface as a generic server error.
    let submission: ReturnType<typeof prepareSampleSubmission<typeof entered>>;
    try {
      submission = prepareSampleSubmission(entered, dirtyFields);
    } catch (error) {
      if (!(error instanceof SampleRatioCapError)) throw error;
      setError(error.ratio, { type: "max", message: Number.isFinite(error.value) ? RATIO_MAX_MESSAGE : error.message });
      return;
    }
    return onSubmit(submission as unknown as SampleFormData, refuseSave);
  }));

  return (
    <div className="space-y-20">
      {/* The spine numbers the form and the Evidence step on one rail. */}
      <FormSpine control={control}>
      <form id={formId} onSubmit={handleFormSubmit}>
        <ResolvedErrorRevalidator control={control} trigger={trigger} />
        {/* ── Sample Information ── */}
        <FormSection
          title="Sample information"
          icon={<FlaskIcon size={14} weight="bold" />}
          fields={["creditBatchId", "samplingTime", "analysisDate", "labName", "labAccreditation", "weightGrams", "volumeMl"]}
        >
              <FormField
                id="creditBatchId"
                label="Credit batch"
                error={errors.creditBatchId?.message}
                required
              >
                <Controller
                  name="creditBatchId"
                  control={control}
                  render={({ field }) => (
                    <EntitySelect
                      id="creditBatchId"
                      entityType="creditBatch"
                      value={field.value}
                      onChange={field.onChange}
                      // The select's own pick of a facility's only batch is a default, not an edit.
                      onAutoSelect={(id) => setSelectDefault("creditBatchId", id, field.onChange)}
                      placeholder={contextFacilityId ? "Select a credit batch..." : "Select a facility first"}
                      disabled={isSubmitting || !!preselectedCreditBatchId || !contextFacilityId}
                      error={!!errors.creditBatchId}
                      // A batch marked as already certified takes no new Samples; an existing Sample still shows its batch through the by-id lookup.
                      filterBy={{ facilityId: contextFacilityId ?? NO_FACILITY_SENTINEL, excludeCertified: "true" }}
                      autoSelectSingle
                    />
                  )}
                />
              </FormField>

              {/* Live ≥3 sampling progress for the chosen batch (ADR 0016) */}
              <SampleBatchProgress creditBatchId={watchedCreditBatchId} />

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-16 gap-y-20">
                <FormField
                  id="samplingTime"
                  label="Sampling time"
                  error={errors.samplingTime?.message}
                  cue={samplingClock.hint}
                  required
                >
                  <EventTimeInput
                    control={control}
                    name="samplingTime"
                    id="samplingTime"
                    timeZone={samplingClock.timeZone}
                    disabled={isSubmitting || !samplingClock.ready}
                  />
                </FormField>

                <FormField
                  id="analysisDate"
                  label="Analysis date"
                  error={errors.analysisDate?.message}
                >
                  <FormInput
                    id="analysisDate"
                    type="date"
                    disabled={isSubmitting}
                    error={!!errors.analysisDate}
                    {...register("analysisDate", {
                      setValueAs: (v) => (v ? new Date(v) : null),
                    })}
                  />
                </FormField>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-16 gap-y-20">
                <FormField
                  id="labName"
                  label="Lab name"
                  error={errors.labName?.message}
                >
                  <FormInput
                    id="labName"
                    type="text"
                    placeholder="e.g., SGS Laboratories"
                    disabled={isSubmitting}
                    error={!!errors.labName}
                    {...register("labName")}
                  />
                </FormField>

                <FormField
                  id="labAccreditation"
                  label="Lab accreditation"
                  error={errors.labAccreditation?.message}
                >
                  <FormInput
                    id="labAccreditation"
                    type="text"
                    placeholder="e.g., ISO 17025"
                    disabled={isSubmitting}
                    error={!!errors.labAccreditation}
                    {...register("labAccreditation")}
                  />
                </FormField>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-16 gap-y-20">
                <FormField
                  id="weightGrams"
                  label="Sample weight (g)"
                  error={errors.weightGrams?.message}
                >
                  <FormInput
                    id="weightGrams"
                    type="number"
                    {...numberBounds("weightGrams")}
                    placeholder="e.g., 50"
                    disabled={isSubmitting}
                    error={!!errors.weightGrams}
                    {...register("weightGrams", {
                      setValueAs: numericValue,
                    })}
                  />
                </FormField>

                <FormField
                  id="volumeMl"
                  label="Sample volume (mL)"
                  error={errors.volumeMl?.message}
                >
                  <FormInput
                    id="volumeMl"
                    type="number"
                    {...numberBounds("volumeMl")}
                    placeholder="e.g., 100"
                    disabled={isSubmitting}
                    error={!!errors.volumeMl}
                    {...register("volumeMl", {
                      setValueAs: numericValue,
                    })}
                  />
                </FormField>
              </div>
        </FormSection>

        {/* ── Lab analysis: carbon, elemental and proximate results in one grid ── */}
        <FormSection
          title="Lab analysis"
          icon={<FireIcon size={14} weight="bold" />}
          fields={["totalCarbonPercent", "organicCarbonPercent", "inorganicCarbonPercent", "ashContentPercent", "totalHydrogenPercent", "totalNitrogenPercent", "totalOxygenPercent", "totalSulfurPercent"]}
        >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-16 gap-y-20">
                <FormField
                  id="totalCarbonPercent"
                  label="Total carbon"
                  unit="%"
                  error={errors.totalCarbonPercent?.message}
                  required
                  certifyRequired={isSampleCertifyField("totalCarbonPercent")}
                  certifyStatus={certStatus("totalCarbonPercent")}
                >
                  <FormInput
                    id="totalCarbonPercent"
                    type="number"
                    {...numberBounds("totalCarbonPercent")}
                    placeholder="e.g., 75.5"
                    disabled={isSubmitting}
                    error={!!errors.totalCarbonPercent}
                    {...register("totalCarbonPercent", {
                      setValueAs: numericValue,
                    })}
                  />
                </FormField>

                <FormField
                  id="organicCarbonPercent"
                  label="Organic carbon"
                  unit="%"
                  error={organicCarbonError}
                  helperText="Basis for the H:Corg / O:Corg eligibility ratios and durable-carbon accounting (both tiers)."
                  required
                  certifyRequired={isSampleCertifyField("organicCarbonPercent")}
                  certifyStatus={certStatus("organicCarbonPercent")}
                >
                  <FormInput
                    id="organicCarbonPercent"
                    type="number"
                    {...numberBounds("organicCarbonPercent")}
                    placeholder="e.g., 72.0"
                    disabled={isSubmitting}
                    error={!!organicCarbonError}
                    {...register("organicCarbonPercent", {
                      setValueAs: numericValue,
                    })}
                  />
                </FormField>

                <FormField
                  id="inorganicCarbonPercent"
                  label="Inorganic carbon"
                  unit="%"
                  error={inorganicCarbonError}
                  certifyRequired={isSampleCertifyField("inorganicCarbonPercent")}
                  certifyStatus={certStatus("inorganicCarbonPercent")}
                >
                  <FormInput
                    id="inorganicCarbonPercent"
                    type="number"
                    {...numberBounds("inorganicCarbonPercent")}
                    placeholder="e.g., 3.5"
                    disabled={isSubmitting}
                    error={!!inorganicCarbonError}
                    {...register("inorganicCarbonPercent", {
                      setValueAs: numericValue,
                    })}
                  />
                </FormField>

                <FormField
                  id="ashContentPercent"
                  label="Ash content"
                  unit="%"
                  error={errors.ashContentPercent?.message}
                >
                  <FormInput
                    id="ashContentPercent"
                    type="number"
                    {...numberBounds("ashContentPercent")}
                    placeholder="e.g., 8.5"
                    disabled={isSubmitting}
                    error={!!errors.ashContentPercent}
                    {...register("ashContentPercent", {
                      setValueAs: numericValue,
                    })}
                  />
                </FormField>

                <FormField
                  id="totalHydrogenPercent"
                  label="Hydrogen"
                  unit="%"
                  error={errors.totalHydrogenPercent?.message}
                  certifyRequired={isSampleCertifyField("totalHydrogenPercent")}
                  certifyStatus={certStatus("totalHydrogenPercent")}
                >
                  <FormInput
                    id="totalHydrogenPercent"
                    type="number"
                    {...numberBounds("totalHydrogenPercent")}
                    placeholder="e.g., 2.5"
                    disabled={isSubmitting}
                    error={!!errors.totalHydrogenPercent}
                    {...register("totalHydrogenPercent", {
                      setValueAs: numericValue,
                    })}
                  />
                </FormField>

                <FormField
                  id="totalNitrogenPercent"
                  label="Nitrogen"
                  unit="%"
                  error={errors.totalNitrogenPercent?.message}
                >
                  <FormInput
                    id="totalNitrogenPercent"
                    type="number"
                    {...numberBounds("totalNitrogenPercent")}
                    placeholder="e.g., 0.8"
                    disabled={isSubmitting}
                    error={!!errors.totalNitrogenPercent}
                    {...register("totalNitrogenPercent", {
                      setValueAs: numericValue,
                    })}
                  />
                </FormField>

                <FormField
                  id="totalOxygenPercent"
                  label="Oxygen"
                  unit="%"
                  error={errors.totalOxygenPercent?.message}
                  helperText="Used to calculate required O:C org when no lab ratio is entered."
                >
                  <FormInput
                    id="totalOxygenPercent"
                    type="number"
                    {...numberBounds("totalOxygenPercent")}
                    placeholder="e.g., 12.0"
                    disabled={isSubmitting}
                    error={!!errors.totalOxygenPercent}
                    {...register("totalOxygenPercent", {
                      setValueAs: numericValue,
                    })}
                  />
                </FormField>

                <FormField
                  id="totalSulfurPercent"
                  label="Sulfur"
                  unit="%"
                  error={errors.totalSulfurPercent?.message}
                >
                  <FormInput
                    id="totalSulfurPercent"
                    type="number"
                    {...numberBounds("totalSulfurPercent")}
                    placeholder="e.g., 0.1"
                    disabled={isSubmitting}
                    error={!!errors.totalSulfurPercent}
                    {...register("totalSulfurPercent", {
                      setValueAs: numericValue,
                    })}
                  />
                </FormField>
              </div>
        </FormSection>

        {/* ── Physical Properties ── */}
        <FormSection
          title="Physical properties"
          icon={<CubeIcon size={14} weight="bold" />}
          fields={["bulkDensityKgPerM3", "ph", "saltContentGPerKg", "moistureContentPercent"]}
        >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-16 gap-y-20">
                <FormField
                  id="bulkDensityKgPerM3"
                  label="Bulk density (kg/m³)"
                  error={errors.bulkDensityKgPerM3?.message}
                >
                  <FormInput
                    id="bulkDensityKgPerM3"
                    type="number"
                    {...numberBounds("bulkDensityKgPerM3")}
                    placeholder="e.g., 350"
                    disabled={isSubmitting}
                    error={!!errors.bulkDensityKgPerM3}
                    {...register("bulkDensityKgPerM3", {
                      setValueAs: numericValue,
                    })}
                  />
                </FormField>

                <FormField
                  id="ph"
                  label="pH"
                  error={errors.ph?.message}
                >
                  <FormInput
                    id="ph"
                    type="number"
                    {...numberBounds("ph")}
                    placeholder="e.g., 9.5"
                    disabled={isSubmitting}
                    error={!!errors.ph}
                    {...register("ph", {
                      setValueAs: numericValue,
                    })}
                  />
                </FormField>

                <FormField
                  id="saltContentGPerKg"
                  label="Salt content (g/kg)"
                  error={errors.saltContentGPerKg?.message}
                >
                  <FormInput
                    id="saltContentGPerKg"
                    type="number"
                    {...numberBounds("saltContentGPerKg")}
                    placeholder="e.g., 5.0"
                    disabled={isSubmitting}
                    error={!!errors.saltContentGPerKg}
                    {...register("saltContentGPerKg", {
                      setValueAs: numericValue,
                    })}
                  />
                </FormField>

                <MoistureField
                  id="moistureContentPercent"
                  certifyRequired={isSampleCertifyField("moistureContentPercent")}
                  certifyStatus={certStatus("moistureContentPercent")}
                  error={errors.moistureContentPercent?.message}
                  disabled={isSubmitting}
                  placeholder="e.g. 5.0"
                  step="any"
                  registration={register("moistureContentPercent", {
                    setValueAs: numericValue,
                  })}
                />
              </div>
        </FormSection>

        {/* ── Stability Ratios ── */}
        <FormSection
          title="Stability ratios"
          hint={
            is1000Year
              ? `These ratios are not used for the 1000-year durability estimate, but remain required for the universal eligibility check (H/C_org < ${H_TO_C_ORG_ELIGIBILITY_MAX}, O/C_org < ${O_TO_C_ORG_ELIGIBILITY_MAX}). A sample without both ratios does not count toward the credit batch's minimum number of replicates.`
              : undefined
          }
          icon={<CalculatorIcon size={14} weight="bold" />}
          fields={["hToCOrgRatio", "oToCOrgRatio"]}
        >
              {/* The durability tier is the credit batch's declared choice —
                  shown here (it decides which analyses follow), never edited. */}
              <p className="body-caption text-[var(--color-text-secondary)]">
                {watchedCreditBatchId && watchedDurabilityOption
                  ? `${formatDurabilityOption(watchedDurabilityOption)} durability, inherited from the selected credit batch.`
                  : "The durability tier is inherited from the selected credit batch."}
              </p>

              {stabilityRatioFields}

              <SampleDerivedRatios
                hToCOrgRatio={ratioPreview.hToCOrgRatio}
                oToCOrgRatio={ratioPreview.oToCOrgRatio}
                hydrogenPercent={(watchedHydrogenPercent as number | null) ?? null}
                oxygenPercent={(watchedOxygenPercent as number | null) ?? null}
                organicCarbonPercent={(watchedOrganicCarbonPercent as number | null) ?? null}
                oToCFromLab={ratioPreview.oToCOrgSource === "lab"}
                error={errors.hToCOrgRatio?.message}
                certifyRequired={isSampleCertifyField}
                certifyStatus={certStatus}
              />

              <SampleEligibilityAdvisory
                hToCOrgRatio={ratioPreview.hToCOrgRatio}
                oToCOrgRatio={ratioPreview.oToCOrgRatio}
              />
        </FormSection>

        {/* ── 1000-Year Durability (conditional, two flat sibling sections) ── */}
        {watchedDurabilityOption === "1000_year" && (
          <>
            <FormSection
              title="1000-year durability · R₀ reflectance"
              icon={<EyeIcon size={14} weight="bold" />}
              fields={["randomReflectanceR0Percent", "sReflectanceFraction", "r0MeasurementCount", "r0AnalysisDate"]}
            >
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-16 gap-y-20">
                  <FormField
                    id="randomReflectanceR0Percent"
                    label="Mean random reflectance R₀"
                    unit="%"
                    error={errors.randomReflectanceR0Percent?.message}
                    certifyRequired={isSampleCertifyField("randomReflectanceR0Percent")}
                    certifyStatus={certStatus("randomReflectanceR0Percent")}
                  >
                    <FormInput
                      id="randomReflectanceR0Percent"
                      type="number"
                      {...numberBounds("randomReflectanceR0Percent")}
                      placeholder="e.g., 2.5"
                      disabled={isSubmitting}
                      error={!!errors.randomReflectanceR0Percent}
                      {...register("randomReflectanceR0Percent", {
                        setValueAs: numericValue,
                      })}
                    />
                  </FormField>

                  <FormField
                    id="sReflectanceFraction"
                    label="R₀ readings ≥ 2%"
                    unit="%"
                    helperText="Share of ISO 7404-5 reflectance readings meeting the 1000-year threshold."
                    error={errors.sReflectanceFraction?.message}
                    certifyRequired={isSampleCertifyField("sReflectanceFraction")}
                    certifyStatus={certStatus("sReflectanceFraction")}
                  >
                    <Controller
                      name="sReflectanceFraction"
                      control={control}
                      render={({ field }) => (
                        <FormInput
                          id="sReflectanceFraction"
                          name={field.name}
                          ref={field.ref}
                          type="number"
                          min="0"
                          max="100"
                          step="any"
                          placeholder="e.g., 92"
                          disabled={isSubmitting}
                          error={!!errors.sReflectanceFraction}
                          value={typeof field.value === "number" ? field.value * 100 : ""}
                          onBlur={field.onBlur}
                          onChange={(event) => {
                            const percentage = numericValue(event.target.value);
                            field.onChange(percentage == null ? percentage : percentage / 100);
                          }}
                        />
                      )}
                    />
                  </FormField>

                  <FormField
                    id="r0MeasurementCount"
                    label="Measurement count"
                    error={errors.r0MeasurementCount?.message}
                  >
                    <FormInput
                      id="r0MeasurementCount"
                      type="number"
                      {...numberBounds("r0MeasurementCount")}
                      placeholder="e.g., 100"
                      disabled={isSubmitting}
                      error={!!errors.r0MeasurementCount}
                      {...register("r0MeasurementCount")}
                    />
                  </FormField>
                </div>

                <FormField
                  id="r0AnalysisDate"
                  label="R₀ analysis date"
                  error={errors.r0AnalysisDate?.message}
                >
                  <FormInput
                    id="r0AnalysisDate"
                    type="date"
                    disabled={isSubmitting}
                    error={!!errors.r0AnalysisDate}
                    {...register("r0AnalysisDate", {
                      setValueAs: (v) => (v ? new Date(v) : null),
                    })}
                  />
                </FormField>
            </FormSection>

            <FormSection
              title="TGA non-reactive carbon"
              icon={<ThermometerIcon size={14} weight="bold" />}
              fields={["reactiveCarbonPercent", "residualCarbonPercent", "tgaAnalysisDate"]}
            >
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-16 gap-y-20">
                  <FormField
                    id="reactiveCarbonPercent"
                    label="Reactive carbon"
                    unit="%"
                    error={errors.reactiveCarbonPercent?.message}
                    certifyRequired={isSampleCertifyField("reactiveCarbonPercent")}
                    certifyStatus={certStatus("reactiveCarbonPercent")}
                  >
                    <FormInput
                      id="reactiveCarbonPercent"
                      type="number"
                      {...numberBounds("reactiveCarbonPercent")}
                      placeholder="e.g., 15.0"
                      disabled={isSubmitting}
                      error={!!errors.reactiveCarbonPercent}
                      {...register("reactiveCarbonPercent", {
                        setValueAs: numericValue,
                      })}
                    />
                  </FormField>

                  <FormField
                    id="residualCarbonPercent"
                    label="Residual carbon"
                    unit="%"
                    error={residualCarbonError}
                    certifyRequired={isSampleCertifyField("residualCarbonPercent")}
                    certifyStatus={certStatus("residualCarbonPercent")}
                  >
                    <FormInput
                      id="residualCarbonPercent"
                      type="number"
                      {...numberBounds("residualCarbonPercent")}
                      placeholder="e.g., 85.0"
                      disabled={isSubmitting}
                      error={!!residualCarbonError}
                      {...register("residualCarbonPercent", {
                        setValueAs: numericValue,
                      })}
                    />
                  </FormField>
                </div>

                <FormField
                  id="tgaAnalysisDate"
                  label="TGA analysis date"
                  error={errors.tgaAnalysisDate?.message}
                >
                  <FormInput
                    id="tgaAnalysisDate"
                    type="date"
                    disabled={isSubmitting}
                    error={!!errors.tgaAnalysisDate}
                    {...register("tgaAnalysisDate", {
                      setValueAs: (v) => (v ? new Date(v) : null),
                    })}
                  />
                </FormField>
            </FormSection>
          </>
        )}

        <SampleNutrientFields
          enabled={watchedNutrientClaimEnabled}
          isSubmitting={isSubmitting}
          enabledRegistration={register("nutrientClaimEnabled")}
          phosphorus={{ registration: register("phosphorusPercent", { setValueAs: numericValue }), error: errors.phosphorusPercent?.message }}
          potassium={{ registration: register("potassiumPercent", { setValueAs: numericValue }), error: errors.potassiumPercent?.message }}
          magnesium={{ registration: register("magnesiumPercent", { setValueAs: numericValue }), error: errors.magnesiumPercent?.message }}
          calcium={{ registration: register("calciumPercent", { setValueAs: numericValue }), error: errors.calciumPercent?.message }}
          iron={{ registration: register("ironPercent", { setValueAs: numericValue }), error: errors.ironPercent?.message }}
        />

      </form>

      {/* Evidence stays outside the form because its editor nests a form. */}
      <SampleEvidenceSection
        sample={sample}
        isEditMode={isEditMode}
        certifyContext={certifyContext}
        deferredAttachments={deferredAttachments}
        onRetryAttachments={onRetryDeferredAttachments}
        onRemoveAttachment={onRemoveDeferredAttachment}
        isSubmitting={isSubmitting}
      />
      </FormSpine>

      <FormActions
        control={control}
        formId={formId}
        onCancel={onCancel}
        isSubmitting={isSubmitting}
        errorMessage={errorMessage}
        submitLabel={submitLabel}
        defaultSubmitLabel={defaultSubmitLabel}
        preview={<SampleCreditBatchLine creditBatchId={watchedCreditBatchId} />}
      />
    </div>
  );
}
