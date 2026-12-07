/**
 * ProductionRunForm component
 * Reusable production run form with React Hook Form integration
 * Uses bin-based feedstock selection with proportional allocation
 */
"use client";

import { useFeatureSwitches } from "@/components/providers/feature-switches-provider";
import { recordHref } from "@/lib/record-links";
import { useLatchedSubmit } from "@/hooks/use-latched-submit";
import { MoistureSplit } from "@/components/ui/moisture-split";
import { nullableNumericValue } from "@/lib/form-utils";
import { RUN_OUTPUT_LABEL } from "@/lib/mass-moisture";
import { resolveFacilityTimezone } from "@/lib/date-utils";
import {
  buildProductionRunResolver,
  buildProductionRunWindow,
  productionRunTimezoneHelperText,
  productionRunTimingDefaults,
} from "./production-run-timing";
import { useProductionRunTimingZoneSync } from "./use-production-run-timing-zone-sync";
import { deriveMassDryKg } from "@/lib/calculations/mass-dry";
import { useFacilityContext } from "@/hooks/use-facility-context";
import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { useFieldArray, useForm, useWatch, Controller, type Resolver } from "react-hook-form";
import { useSaveRefusal, type SaveRefusalHandler } from "@/components/forms/use-save-refusal";
import { getRunConflict, type RunConflict } from "@/lib/production-runs/overlap-conflict";
import { FactoryIcon, PlantIcon, LightningIcon, PackageIcon, PlusIcon } from "@phosphor-icons/react/dist/ssr";
import { FormField, FormInput, FormTextarea, MassMoistureFields, MoistureField, FormActions, FormError, FormSection, FormSpine, ResolvedErrorRevalidator, makeCertFieldStatus, type CertFieldStatus } from "@/components/forms";
import { Button } from "@/components/ui/button";
import { ProductionReadingsField } from "./production-readings-field";
import { SegmentedControl } from "@/components/forms/segmented-control";
import {
  EntitySelect,
  StorageLocationQuickAddDialog,
  useQuickAddDialog,
  useSelectDefault,
} from "@/components/forms/entity-select";
import { useEntityById } from "@/hooks/use-entities";
import { isCertifyFormField } from "@/lib/certification/certify-field-registry";
import { createIntentHref } from "@/lib/create-intent";
import {
  formatProductionRunStatus,
  productionRunFormSchema,
  type ProductionRunFormData,
  type ProductionRunStatus,
} from "@/schemas/production-runs";
import { ProcessFlowPreview } from "./production-run-process-flow-preview";
import { ProductionRunCreditBatchPreview } from "./production-run-credit-batch-preview";

import {
  productionRunMassBalanceFeedback,
} from "./production-run-mass-balance";
import {
  allowedProductionRunStatusesFrom,
  isTerminalProductionRunStatus,
  PRODUCTION_RUN_CREATE_STATUSES,
  shouldClearProductionRunEndTime,
  shouldIncludeProductionRunEndTime,
} from "@/lib/production-runs/lifecycle";
import type { ProductionRunWithRelations } from "@/data-access/production-runs";
import type { UseDeferredAttachmentsResult } from "@/hooks/use-deferred-attachments";
import type { StorageLocationType } from "@/schemas/storage-locations";
import { ProductionRunFeedstockDrawRow } from "./production-run-feedstock-draw-row";
import { ProductionRunMixBinNotice } from "./production-run-mix-bin-notice";
import { summarizeFeedstockWetInput } from "./production-run-feedstock-input";
import { isProductionRunOutputLocked, type RecordLockView } from "@/lib/record-lock-view";
import { numberInputConstraintsFor } from "@/lib/number-input-constraints";

/** Native min, max and step for each number input, read from the schema. */
const numberBounds = numberInputConstraintsFor(productionRunFormSchema);

// ============================================
// Constants for select options
// ============================================

const isProductionRunCertifyField = (field: string) =>
  isCertifyFormField("productionRun", field);

const REACTORS_LIST_PATH = "/reactors";
const NO_REACTORS_HINT = { message: "This facility has no reactors yet." };
// Quick-add on the Biochar Storage select only mints biochar bins (the run's
// output lands here), mirroring how the biochar-product form scopes its bin.
const BIOCHAR_BIN_QUICK_ADD_TYPES = ["biochar_bin"] as const satisfies readonly StorageLocationType[];
const SET_VALUE_OPTS = { shouldDirty: true, shouldTouch: true, shouldValidate: true } as const;
const EMPTY_FEEDSTOCK_DRAW = { storageLocationId: "", wetMassKg: undefined };

// ============================================
// Component
// ============================================

/** The server reports each run time as one instant; the form edits it as a date and a time. */
const RUN_SPLIT_FIELDS = {
  startTime: ["startDate", "startTime"],
  endTime: ["endDate", "endTime"],
} as const;

export type ProductionRunSubmitData = Omit<ProductionRunFormData, "endTime"> & {
  endTime?: ProductionRunFormData["endTime"] | null;
  expectedVersion?: number;
};

interface ProductionRunFormProps {
  /** Existing production run data for editing (undefined for create mode) */
  productionRun?: ProductionRunWithRelations;
  /** Form submission handler; the form hands `onRefusal` on, in create and edit, so a refused save shows at its fields (#1298). */
  onSubmit: (data: ProductionRunSubmitData, onRefusal: SaveRefusalHandler) => Promise<void> | void;
  /** Cancel button handler */
  onCancel?: () => void;
  /** Whether the form is currently submitting */
  isSubmitting?: boolean;
  /** Submission-level error shown with the action footer */
  errorMessage?: string;
  /** Custom label for the submit button */
  submitLabel?: string;
  /**
   * Extension content (e.g. readings/samples/incidents tables) rendered
   * between the form fields and the CTA row — outside the `<form>` element,
   * so it may contain its own forms. Nothing ever renders after the CTA.
   */
  children?: React.ReactNode;
  deferredAttachments?: UseDeferredAttachmentsResult;
  /** The saved run's lock: a product, stock entry or count fixes its output basis. */
  lock?: RecordLockView;
}
const OUTPUT_FIELDS = ["biocharStorageLocationId", "biocharOutputKg", "biocharMoisturePercent"] as const;
const FAILED_OUTPUT_BIN_HINT = "A failed run's output goes into an uncarbonized bin. It never goes into products.";

export function ProductionRunForm({
  productionRun,
  onSubmit,
  onCancel,
  isSubmitting = false,
  errorMessage,
  submitLabel,
  children,
  deferredAttachments,
  lock,
}: ProductionRunFormProps) {
  const latched = useLatchedSubmit();
  const formId = useId();
  const isEditMode = !!productionRun;
  // `assertProductionRunOutputBasisChange` refuses these once stock is used.
  // Fail closed: the output basis waits for the lock to answer.
  const outputLocked = isEditMode && (!lock || isProductionRunOutputLocked(lock));
  const transitionFrom = (productionRun?.status as ProductionRunStatus) ?? "running";
  const statusOptions = (isEditMode
    ? allowedProductionRunStatusesFrom(transitionFrom)
    : PRODUCTION_RUN_CREATE_STATUSES).map(
    (status) => ({ value: status, label: formatProductionRunStatus(status) }),
  );
  const { facilityId: contextFacilityId, facilities } = useFacilityContext();

  // Start/end are read back in the FACILITY's zone, never the browser's — see
  // ./production-run-timing.ts for the QA F-2 data loss this prevents.
  const defaultValues = {
    facilityId: productionRun?.facilityId || contextFacilityId || "",
    reactorId: productionRun?.reactorId ?? "",
    status: (productionRun?.status as ProductionRunStatus) ?? "running",
    cancellationReason: productionRun?.cancellationReason ?? "",
    ...productionRunTimingDefaults(
      productionRun,
      resolveFacilityTimezone(facilities, productionRun?.facilityId ?? contextFacilityId),
    ),
    operatorId: productionRun?.operatorId ?? "",
    feedstockDraws:
      productionRun?.feedstockDraws.length
        ? productionRun.feedstockDraws.map((draw) => ({
            storageLocationId: draw.storageLocationId,
            wetMassKg: draw.wetMassKg,
          }))
        : [{ ...EMPTY_FEEDSTOCK_DRAW }],
    feedstockMoisturePercent: productionRun?.feedstockMoisturePercent ?? null,
    feedingRateKgHr: productionRun?.feedingRateKgHr ?? null,
    // "", not undefined: the input has no setValueAs, so it reads empty as
    // "", and a field with no default would read as edited.
    residenceTimeMinutes: productionRun?.residenceTimeMinutes ?? "",
    dieselOperationLiters: productionRun?.dieselOperationLiters ?? null,
    dieselGensetLiters: productionRun?.dieselGensetLiters ?? null,
    preprocessingFuelLiters: productionRun?.preprocessingFuelLiters ?? null,
    electricityKwh: productionRun?.electricityKwh ?? null,
    biocharOutputKg: productionRun?.biocharOutputKg ?? null,
    biocharMoisturePercent: productionRun?.biocharMoisturePercent ?? null,
    biocharStorageLocationId: productionRun?.biocharStorageLocationId ?? "",
  };
  type ProductionRunFormValues = typeof defaultValues;
  const resolver: Resolver<
    ProductionRunFormValues,
    unknown,
    ProductionRunFormData
  > = (values, context, options) =>
    (
      buildProductionRunResolver(
        resolveFacilityTimezone(facilities, values.facilityId),
        productionRun?.status,
      ) as unknown as Resolver<
        ProductionRunFormValues,
        unknown,
        ProductionRunFormData
      >
    )(values, context, options);
  const {
    register,
    handleSubmit,
    control,
    trigger,
    setValue,
    getValues,
    resetField,
    setError,
    clearErrors,
    formState: { errors, dirtyFields },
  } = useForm<ProductionRunFormValues, unknown, ProductionRunFormData>({
    // The timing cross-field checks must resolve start/end in the same zone the
    // submit path writes them in, so the schema is rebuilt per validation from
    // the facility currently chosen in the form (the facility select can differ
    // from the context facility). RHF refreshes `resolver` on every render.
    resolver,
    // onTouched so the spine markers can turn red on blur, not just on submit.
    mode: "onTouched",
    defaultValues,
  });
  const {
    fields: feedstockDrawFields,
    append: appendFeedstockDraw,
    remove: removeFeedstockDraw,
  } = useFieldArray({ control, name: "feedstockDraws" });

  const { multiBinRuns } = useFeatureSwitches();

  // The run this run's window overlaps, if the server rejected the save (#259).
  const [overlapConflict, setOverlapConflict] = useState<RunConflict | null>(null);

  // CERT chips reflect the saved record (frozen), neutral while creating.
  const certStatus = makeCertFieldStatus(isEditMode ? defaultValues : undefined);
  // The run-status chip is satisfied only once the saved run is marked Complete
  // (a run must be Complete before it's certification-ready), not merely set.
  const runStatusCertStatus: CertFieldStatus = !isEditMode
    ? "neutral"
    : productionRun?.status === "complete"
      ? "satisfied"
      : "missing";
  // Watch facility to filter reactors and storage locations
  const watchedFacilityId = useWatch({ control, name: "facilityId" });
  const watchedStatus = useWatch({ control, name: "status" });
  const terminal = isTerminalProductionRunStatus(watchedStatus);
  // A failed run's output goes into an uncarbonized bin, any other run's into an untagged one.
  const failedRun = watchedStatus === "failed";

  // The zone the entered start/end are interpreted in — the facility picked in
  // the form, which can differ from the context facility.
  const formTimezone = resolveFacilityTimezone(facilities, watchedFacilityId);
  const timezoneHelperText = productionRunTimezoneHelperText(facilities, watchedFacilityId);

  // Watch fields for flow preview
  const watchedReactorId = useWatch({ control, name: "reactorId" });
  const watchedFeedstockDraws = useWatch({ control, name: "feedstockDraws" }) ?? [];
  const watchedSourceBinId = watchedFeedstockDraws.find(
    (draw) => !!draw?.storageLocationId,
  )?.storageLocationId;
  const feedstockWetInput = summarizeFeedstockWetInput(watchedFeedstockDraws);
  const selectedFeedstockDrawCount = feedstockWetInput.binCount;
  const watchedDestBinId = useWatch({ control, name: "biocharStorageLocationId" });
  const watchedStartDate = useWatch({ control, name: "startDate" });
  const watchedEndDate = useWatch({ control, name: "endDate" });
  const watchedEndTime = useWatch({ control, name: "endTime" });
  const watchedBiocharKg = useWatch({ control, name: "biocharOutputKg" });
  const watchedBiocharMoisture = useWatch({ control, name: "biocharMoisturePercent" });

  // Entity lookups for flow preview labels
  const { data: selectedReactor } = useEntityById("reactor", watchedReactorId || undefined);
  const { data: selectedSourceBin } = useEntityById("storageLocation", watchedSourceBinId || undefined);
  const { data: selectedDestBin } = useEntityById("storageLocation", watchedDestBinId || undefined);
  const sourceBinPreviewName = selectedSourceBin?.name
    ? selectedFeedstockDrawCount > 1
      ? `${selectedSourceBin.name} + ${selectedFeedstockDrawCount - 1} more`
      : selectedSourceBin.name
    : null;

  // Inline quick-add for the Biochar Storage select.
  const biocharBinDialog = useQuickAddDialog();

  // Every row is wet/as-received mass. The run-level moisture reading applies
  // once to their summed input.
  const watchWetMass = feedstockWetInput.totalWetMassKg;
  const watchMoisture = useWatch({ control, name: "feedstockMoisturePercent" });

  const previewDryMass =
    typeof watchWetMass === "number" &&
    typeof watchMoisture === "number" &&
    watchWetMass >= 0 &&
    watchMoisture >= 0 &&
    watchMoisture <= 100
      ? deriveMassDryKg(watchWetMass, watchMoisture)
      : null;

  const previewBiocharDryMass =
    typeof watchedBiocharKg === "number" &&
    typeof watchedBiocharMoisture === "number" &&
    watchedBiocharKg >= 0 &&
    watchedBiocharMoisture >= 0 &&
    watchedBiocharMoisture <= 100
      ? deriveMassDryKg(watchedBiocharKg, watchedBiocharMoisture)
      : null;
  const massBalanceFeedback = productionRunMassBalanceFeedback({
    feedstockWetMassKg: watchWetMass,
    feedstockMoisturePercent: watchMoisture,
    biocharOutputKg: watchedBiocharKg,
    biocharMoisturePercent: watchedBiocharMoisture,
  });
  const biocharOutputError =
    errors.biocharOutputKg?.message ?? massBalanceFeedback.dryError;

  // Track previous facility to detect real changes
  const prevFacilityRef = useRef(watchedFacilityId);

  // Sync facilityId from context when creating (context may load after mount)
  useEffect(() => {
    if (!productionRun && contextFacilityId && contextFacilityId !== watchedFacilityId) {
      setValue("facilityId", contextFacilityId);
    }
  }, [productionRun, contextFacilityId, watchedFacilityId, setValue]);

  // Clear dependent fields when facility actually changes
  useEffect(() => {
    if (prevFacilityRef.current && watchedFacilityId !== prevFacilityRef.current && !productionRun) {
      setValue("reactorId", "");
      setValue("feedstockDraws", [{ ...EMPTY_FEEDSTOCK_DRAW }]);
      setValue("biocharStorageLocationId", "");
    }
    prevFacilityRef.current = watchedFacilityId;
  }, [watchedFacilityId, setValue, productionRun]);
  useProductionRunTimingZoneSync({
    timeZone: formTimezone,
    productionRun,
    dirtyFields,
    resetField,
  });
  const setSelectDefault = useSelectDefault(control);

  const defaultSubmitLabel = isEditMode ? "Update production run" : "Create production run";

  const refuseSave = useSaveRefusal({ control, setError, resetField, formId, splitFields: RUN_SPLIT_FIELDS });

  const handleFormSubmit = latched(handleSubmit(async (data) => {
    // A touched value or newly entered physical outcome submits that Date;
    // otherwise undefined means "unchanged", so a no-op edit of an already
    // terminal run never rewrites the stored end.
    const endTouched = !!dirtyFields.endDate || !!dirtyFields.endTime;
    const includeEndTime = shouldIncludeProductionRunEndTime({
      endFieldsTouched: endTouched,
      from: transitionFrom,
      to: data.status,
    });
    const clearEndTime = shouldClearProductionRunEndTime({
      from: transitionFrom,
      to: data.status,
      existingEndTime: productionRun?.endTime,
    });
    const runWindow = buildProductionRunWindow({
      ...data,
      includeEndTime,
      clearEndTime,
      timeZone: formTimezone,
    });
    if (!runWindow.ok) {
      setError(runWindow.field, { type: "validate", message: runWindow.message });
      return;
    }
    const combined: ProductionRunSubmitData = {
      ...data,
      expectedVersion: productionRun?.version,
      startTime: runWindow.startTime,
      endTime: runWindow.endTime,
    };

    // Clear any prior overlap state before re-submitting.
    setOverlapConflict(null);
    clearErrors("startTime");
    try {
      await onSubmit(combined, refuseSave);
    } catch (error) {
      const conflict = getRunConflict(error);
      if (conflict) {
        setError("startTime", {
          type: "server",
          message: error instanceof Error ? error.message : "Overlaps another run on this reactor",
        });
        setOverlapConflict(conflict);
        return;
      }
      throw error;
    }
  }));

  return (
    <div className="space-y-20">
      <form id={formId} onSubmit={handleFormSubmit}>
      <ResolvedErrorRevalidator control={control} trigger={trigger} />
      <FormSpine control={control}>
      {/* ── Run setup ── */}
      <FormSection
        title="Run setup"
        icon={<FactoryIcon size={14} weight="bold" />}
        fields={["reactorId", "status", "cancellationReason", "startDate", "startTime", "endDate", "endTime", "operatorId"]}
      >

        <FormField
          id="status"
          label="Status"
          error={errors.status?.message}
          helperText="Mark finished runs Complete before certification."
          certifyRequired
          certifyStatus={runStatusCertStatus}
        >
          <SegmentedControl
            id="status"
            legend="Run status"
            options={statusOptions}
            disabled={isSubmitting || outputLocked}
            error={!!errors.status}
            {...register("status", {
              // The bin list flips with the status, so a bin picked for the other kind no longer fits.
              onChange: (event) => {
                if ((event.target.value === "failed") !== failedRun && getValues("biocharStorageLocationId")) {
                  setValue("biocharStorageLocationId", "", SET_VALUE_OPTS);
                }
              },
            })}
          />
        </FormField>

        {watchedStatus === "cancelled" && (
          <FormField
            id="cancellationReason"
            label="Cancellation reason"
            error={errors.cancellationReason?.message}
            required
            helperText="Explain why this run did not take place."
          >
            <FormTextarea
              id="cancellationReason"
              rows={3}
              disabled={isSubmitting}
              error={!!errors.cancellationReason}
              {...register("cancellationReason")}
            />
          </FormField>
        )}

        <div className="grid grid-cols-1 gap-x-16 gap-y-20">
          <FormField id="reactorId" label="Reactor" error={errors.reactorId?.message} required>
            <Controller
              name="reactorId"
              control={control}
              render={({ field }) => (
                <EntitySelect
                  id="reactorId"
                  entityType="reactor"
                  allowEdit
                  value={field.value}
                  onChange={field.onChange}
                  // The select's own pick of a facility's only reactor is a default, not an edit.
                  onAutoSelect={(id) => setSelectDefault("reactorId", id, field.onChange)}
                  placeholder="Select a reactor..."
                  disabled={isSubmitting || !watchedFacilityId || outputLocked}
                  error={!!errors.reactorId}
                  filterBy={watchedFacilityId ? { facilityId: watchedFacilityId } : undefined}
                  autoSelectSingle
                  allowCreate
                  createHref={watchedFacilityId ? createIntentHref(REACTORS_LIST_PATH, watchedFacilityId) : undefined}
                  emptyHint={NO_REACTORS_HINT}
                />
              )}
            />
          </FormField>

          <FormField id="operatorId" label="Operator" error={errors.operatorId?.message}>
            <Controller
              name="operatorId"
              control={control}
              render={({ field }) => (
                <EntitySelect
                  id="operatorId"
                  entityType="operator"
                  allowEdit
                  value={field.value || undefined}
                  onChange={field.onChange}
                  placeholder="Select operator..."
                  disabled={isSubmitting}
                  error={!!errors.operatorId}
                />
              )}
            />
          </FormField>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-x-16 gap-y-20">
          <FormField
            id="startDate"
            label="Start date"
            error={errors.startDate?.message}
            cue={timezoneHelperText}
            required
          >
            <FormInput id="startDate" type="date" disabled={isSubmitting || outputLocked} error={!!errors.startDate} {...register("startDate")} />
          </FormField>

          <FormField id="startTime" label="Start time" error={errors.startTime?.message} required>
            <FormInput
              id="startTime"
              type="time"
              disabled={isSubmitting || outputLocked}
              error={!!errors.startTime}
              {...register("startTime")}
            />
          </FormField>
        </div>

        {overlapConflict && watchedFacilityId && (
          <p className="body-caption text-[var(--color-text-secondary)]">
            <Link
              href={recordHref("productionRun", overlapConflict.id, { facilityId: watchedFacilityId })}
              className="text-[var(--clr-dark-purple)] underline"
            >
              Open {overlapConflict.code}
            </Link>{" "}
            to adjust its time window.
          </p>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-x-16 gap-y-20">
          <FormField
            id="endDate"
            label="End date"
            error={errors.endDate?.message}
            helperText="Leave the end blank until the run finishes. For an overnight run, set the next day."
          >
            <FormInput
              id="endDate"
              type="date"
              disabled={isSubmitting || outputLocked}
              error={!!errors.endDate}
              {...register("endDate")}
            />
          </FormField>

          <FormField id="endTime" label="End time" required={terminal} error={errors.endTime?.message}>
            <FormInput
              id="endTime"
              type="time"
              disabled={isSubmitting || outputLocked}
              error={!!errors.endTime}
              {...register("endTime")}
            />
          </FormField>
        </div>

      </FormSection>

      {/* ── Feedstock & processing ── */}
      <FormSection
        title="Feedstock & processing"
        icon={<PlantIcon size={14} weight="bold" />}
        fields={[
          "feedstockDraws",
          "feedstockMoisturePercent",
          "feedingRateKgHr",
          "residenceTimeMinutes",
        ]}
        actions={
          multiBinRuns || feedstockDrawFields.length === 0 ? (
            <Button
              type="button"
              variant="default"
              size="small"
              onClick={() => appendFeedstockDraw({ ...EMPTY_FEEDSTOCK_DRAW })}
              disabled={isSubmitting || !watchedFacilityId}
            >
              <PlusIcon size={16} weight="bold" />
              Add source
            </Button>
          ) : undefined
        }
      >

        {!watchedFacilityId && (
          <p className="body-caption text-[var(--color-text-tertiary)]">
            Select a facility in the sidebar to choose a feedstock source bin.
          </p>
        )}
        {feedstockDrawFields.length === 0 && (
          <p className="body-caption text-[var(--color-text-tertiary)]">
            Add a source bin and the wet mass drawn from it.
          </p>
        )}
        <FormError
          id="feedstockDraws-error"
          message={errors.feedstockDraws?.message}
        />

        {feedstockDrawFields.map((drawField, index) => (
          <Controller
            key={drawField.id}
            name={`feedstockDraws.${index}.storageLocationId`}
            control={control}
            render={({ field: storageLocationField }) => (
              <Controller
                name={`feedstockDraws.${index}.wetMassKg`}
                control={control}
                render={({ field: wetMassField }) => (
                  <ProductionRunFeedstockDrawRow
                    index={index}
                    facilityId={watchedFacilityId}
                    productionRunId={productionRun?.id}
                    storageLocationId={storageLocationField.value}
                    wetMassKg={
                      typeof wetMassField.value === "number"
                        ? wetMassField.value
                        : null
                    }
                    selectedStorageLocationIds={watchedFeedstockDraws
                      .map((draw) => draw?.storageLocationId)
                      .filter((id): id is string => !!id)}
                    storageLocationError={
                      errors.feedstockDraws?.[index]?.storageLocationId?.message
                    }
                    wetMassError={
                      errors.feedstockDraws?.[index]?.wetMassKg?.message
                    }
                    disabled={isSubmitting}
                    onStorageLocationChange={storageLocationField.onChange}
                    onWetMassChange={wetMassField.onChange}
                    onStorageLocationBlur={storageLocationField.onBlur}
                    onWetMassBlur={wetMassField.onBlur}
                    storageLocationName={storageLocationField.name}
                    wetMassName={wetMassField.name}
                    storageLocationRef={storageLocationField.ref}
                    wetMassRef={wetMassField.ref}
                    onRemove={() => removeFeedstockDraw(index)}
                  />
                )}
              />
            )}
          />
        ))}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-x-16 gap-y-20">
          <MoistureField
            id="feedstockMoisturePercent"
            materialLabel="Feedstock"
            required={terminal}
            error={errors.feedstockMoisturePercent?.message}
            disabled={isSubmitting}
            certifyRequired={isProductionRunCertifyField("feedstockMoisturePercent")}
            certifyStatus={certStatus("feedstockMoisturePercent")}
            registration={register("feedstockMoisturePercent", {
              setValueAs: nullableNumericValue,
            })}
          />
          {/* Nothing to show until a first value arrives: the unresolved bar would only explain what will appear. */}
          {(watchWetMass != null || watchMoisture != null) && (
            <MoistureSplit className="md:col-span-2" wetMassKg={watchWetMass} moisturePercent={watchMoisture} materialLabel="Feedstock" />
          )}
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-x-16 gap-y-20">
          <FormField id="feedingRateKgHr" label="Feed rate (kg/hr)" error={errors.feedingRateKgHr?.message}>
            <FormInput
              id="feedingRateKgHr"
              type="number"
              {...numberBounds("feedingRateKgHr")}
              placeholder="e.g. 420"
              disabled={isSubmitting}
              error={!!errors.feedingRateKgHr}
              {...register("feedingRateKgHr", {
                setValueAs: nullableNumericValue,
              })}
            />
          </FormField>

          <FormField id="residenceTimeMinutes" label="Residence time (min)" error={errors.residenceTimeMinutes?.message}>
            <FormInput
              id="residenceTimeMinutes"
              type="number"
              {...numberBounds("residenceTimeMinutes")}
              placeholder="e.g. 30"
              disabled={isSubmitting}
              error={!!errors.residenceTimeMinutes}
              {...register("residenceTimeMinutes")}
            />
          </FormField>
        </div>
      </FormSection>

      {/* ── Output (a failed run's goes into an uncarbonized bin) ── */}
      <FormSection
        title="Output"
        icon={<PackageIcon size={14} weight="bold" />}
        fields={[...OUTPUT_FIELDS]}
      >

        <FormField
          id="biocharStorageLocationId"
          label="Biochar storage bin"
          helperText={failedRun ? FAILED_OUTPUT_BIN_HINT : undefined}
          required={terminal}
          error={errors.biocharStorageLocationId?.message}
        >
          <Controller
            name="biocharStorageLocationId"
            control={control}
            render={({ field }) => (
              <EntitySelect
                id="biocharStorageLocationId"
                entityType="storageLocation"
                allowEdit
                value={field.value || undefined}
                onChange={field.onChange}
                disabled={isSubmitting || !watchedFacilityId || outputLocked}
                error={!!errors.biocharStorageLocationId}
                filterBy={watchedFacilityId ? { facilityId: watchedFacilityId, type: "biochar_bin", uncarbonized: failedRun ? "true" : "false" } : undefined}
                allowCreate={!!watchedFacilityId}
                onCreateNew={() => biocharBinDialog.open()}
              />
            )}
          />
        </FormField>
        <ProductionRunMixBinNotice binId={watchedDestBinId} facilityId={watchedFacilityId} startDate={watchedStartDate} endDate={watchedEndDate} endTime={watchedEndTime} timeZone={formTimezone} complete={terminal && (productionRun?.status !== watchedStatus || !!dirtyFields.endDate || !!dirtyFields.endTime || !!dirtyFields.biocharStorageLocationId)} />

        <MassMoistureFields
          materialLabel={RUN_OUTPUT_LABEL}
          wetMassKg={watchedBiocharKg}
          moisturePercent={watchedBiocharMoisture}
          wet={{
            id: "biocharOutputKg",
            required: terminal,
            error: biocharOutputError,
            warning: massBalanceFeedback.wetWarning,
            disabled: isSubmitting || outputLocked,
            placeholder: "e.g. 150",
            certifyRequired: !failedRun && isProductionRunCertifyField("biocharOutputKg"),
            certifyStatus: certStatus("biocharOutputKg"),
            registration: register("biocharOutputKg", { setValueAs: nullableNumericValue }),
          }}
          moisture={{
            id: "biocharMoisturePercent",
            required: terminal,
            error: errors.biocharMoisturePercent?.message,
            disabled: isSubmitting || outputLocked,
            placeholder: "e.g. 1.5",
            certifyRequired: !failedRun && isProductionRunCertifyField("biocharMoisturePercent"),
            certifyStatus: certStatus("biocharMoisturePercent"),
            registration: register("biocharMoisturePercent", { setValueAs: nullableNumericValue }),
          }}
        />

        {/* The rail spans three sections' fields, and the biochar output is the
            last of them, so it sits here: every input it draws on is above it,
            and it is still inside the section whose numbers complete it. */}
        {(watchedReactorId || watchedSourceBinId || watchedDestBinId) && (
          <ProcessFlowPreview
            sourceBinName={sourceBinPreviewName}
            feedstockKg={watchWetMass}
            feedstockMoisturePercent={typeof watchMoisture === "number" ? watchMoisture : null}
            feedstockDryKg={previewDryMass}
            reactorName={selectedReactor?.name ?? null}
            biocharKg={typeof watchedBiocharKg === "number" ? watchedBiocharKg : null}
            biocharMoisturePercent={typeof watchedBiocharMoisture === "number" ? watchedBiocharMoisture : null}
            biocharDryKg={previewBiocharDryMass}
            destinationBinName={selectedDestBin?.name ?? null}
            hideYield={failedRun}
          />
        )}
      </FormSection>

      {/* ── Energy ── */}
      <FormSection
        title="Energy"
        icon={<LightningIcon size={14} weight="bold" />}
        fields={[
          "dieselOperationLiters",
          "dieselGensetLiters",
          "preprocessingFuelLiters",
          "electricityKwh",
        ]}
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-16 gap-y-20">
          <FormField
            id="dieselOperationLiters"
            label="Startup / plant diesel (L)"
            hint="Diesel used for reactor startup and on-site plant equipment during this run. Do not include generator diesel."
            error={errors.dieselOperationLiters?.message}
            certifyRequired={isProductionRunCertifyField("dieselOperationLiters")}
            certifyStatus={certStatus("dieselOperationLiters")}
          >
            <FormInput
              id="dieselOperationLiters"
              type="number"
              {...numberBounds("dieselOperationLiters")}
              placeholder="e.g. 50"
              disabled={isSubmitting}
              error={!!errors.dieselOperationLiters}
              {...register("dieselOperationLiters", {
                setValueAs: nullableNumericValue,
              })}
            />
          </FormField>

          <FormField
            id="dieselGensetLiters"
            label="Genset diesel (L)"
            hint="Diesel burned by the generator that supplied this run's electricity."
            error={errors.dieselGensetLiters?.message}
            certifyRequired={isProductionRunCertifyField("dieselGensetLiters")}
            certifyStatus={certStatus("dieselGensetLiters")}
          >
            <FormInput
              id="dieselGensetLiters"
              type="number"
              {...numberBounds("dieselGensetLiters")}
              placeholder="e.g. 25"
              disabled={isSubmitting}
              error={!!errors.dieselGensetLiters}
              {...register("dieselGensetLiters", {
                setValueAs: nullableNumericValue,
              })}
            />
          </FormField>

          <FormField
            id="preprocessingFuelLiters"
            label="Preprocess fuel (L)"
            hint="Fuel used to dry, chip, or otherwise prepare the feedstock before pyrolysis."
            error={errors.preprocessingFuelLiters?.message}
            certifyRequired={isProductionRunCertifyField("preprocessingFuelLiters")}
            certifyStatus={certStatus("preprocessingFuelLiters")}
          >
            <FormInput
              id="preprocessingFuelLiters"
              type="number"
              {...numberBounds("preprocessingFuelLiters")}
              placeholder="e.g. 10"
              disabled={isSubmitting}
              error={!!errors.preprocessingFuelLiters}
              {...register("preprocessingFuelLiters", {
                setValueAs: nullableNumericValue,
              })}
            />
          </FormField>

          <FormField
            id="electricityKwh"
            label="Electricity (kWh)"
            hint="Grid (or other non-generator) electricity consumed during this run."
            error={errors.electricityKwh?.message}
            certifyRequired={isProductionRunCertifyField("electricityKwh")}
            certifyStatus={certStatus("electricityKwh")}
          >
            <FormInput
              id="electricityKwh"
              type="number"
              {...numberBounds("electricityKwh")}
              placeholder="e.g. 100"
              disabled={isSubmitting}
              error={!!errors.electricityKwh}
              {...register("electricityKwh", {
                setValueAs: nullableNumericValue,
              })}
            />
          </FormField>
        </div>

      </FormSection>

      <ProductionReadingsField
        productionRunId={productionRun?.id}
        deferredAttachments={deferredAttachments}
        disabled={isSubmitting}
      />
      </FormSpine>

      </form>

      {watchedFacilityId && (
        <StorageLocationQuickAddDialog
          isOpen={biocharBinDialog.isOpen}
          onClose={biocharBinDialog.close}
          onSuccess={(entity) => {
            setValue("biocharStorageLocationId", entity.id, SET_VALUE_OPTS);
            biocharBinDialog.close();
          }}
          defaultBinType="biochar_bin"
          uncarbonized={failedRun}
          allowedTypes={BIOCHAR_BIN_QUICK_ADD_TYPES}
          facilityId={watchedFacilityId}
        />
      )}

      {/* ── Extension content (e.g. readings/samples/incidents) — always before the CTA ── */}
      {children}

      <FormActions
        control={control}
        formId={formId}
        onCancel={onCancel}
        isSubmitting={isSubmitting}
        errorMessage={errorMessage}
        submitLabel={submitLabel}
        defaultSubmitLabel={defaultSubmitLabel}
        preview={
          <ProductionRunCreditBatchPreview
            control={control}
            facilityId={watchedFacilityId}
            productionRunId={productionRun?.id}
            saved={productionRun ? { facilityId: productionRun.facilityId, values: defaultValues } : undefined}
            timeZone={formTimezone}
            clearEndTime={shouldClearProductionRunEndTime({
              from: transitionFrom,
              to: watchedStatus,
              existingEndTime: productionRun?.endTime,
            })}
          />
        }
      />
    </div>
  );
}
