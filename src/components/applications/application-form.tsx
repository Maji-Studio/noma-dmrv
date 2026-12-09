/**
 * ApplicationForm component
 * Reusable application form with React Hook Form integration
 *
 * Form sections:
 * 1. Application details — applicationDate, delivery, biocharAppliedKg + auto-calculated dry mass card
 * 2. Field details — fieldSizeHa, fieldIdentifier, cropType, GPS coordinates
 * 3. Evidence method: customer location or GIS reference
 * 4. Supporting evidence: optional images and documents
 * 5. Soil temperature — soilTemperatureSource (enum toggle), soilTemperatureC
 */
"use client";

import { useLatchedSubmit } from "@/hooks/use-latched-submit";
import { isRecordFieldHeld, type RecordLockView } from "@/lib/record-lock-view";
import { recordInUseFreeFields } from "@/lib/record-lock";
import { FACILITY_REFERENCE_TEMPERATURE_NOTICE } from "@/lib/application-guidance";
import { nullableNumericValue, numericValue } from "@/lib/form-utils";
import { useFacilityClock, useFacilityContext } from "@/hooks/use-facility-context";
import { toDateInputValue, UNKNOWN_FACILITY_TIMEZONE } from "@/lib/date-utils";
import { isCertifyFormField } from "@/lib/certification/certify-field-registry";

import { useEffect, useId, useRef, useState } from "react";
import { useController, useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import type { z } from "zod";
import { PackageIcon, MapPinIcon, FileIcon, MapTrifoldIcon, ThermometerIcon } from "@phosphor-icons/react/dist/ssr";
import { RecordCreditBatchLine } from "@/components/credit-batches/record-credit-batch-line";
import { applicationCreditBatchPreview } from "@/components/credit-batches/record-credit-batch-preview-input";
import { FormField, FormInput, FormSelect, FormSection, FormSpine, FormActions, makeCertFieldStatus } from "@/components/forms";
import { ResolvedErrorRevalidator } from "@/components/forms";
import { ProductCompositionPreview } from "@/components/ui/product-composition-preview";
import {
  applicationFormSchema,
  applicationMethods,
  soilTemperatureSources,
  formatApplicationMethod,
  formatSoilTemperatureSource,
  type ApplicationFormData,
  type ApplicationEvidenceMethod,
  type ApplicationMethod,
  type SoilTemperatureSource,
} from "@/schemas/applications";
import type { Application } from "@/db/schema/application";
import type { UseDeferredAttachmentsResult } from "@/hooks/use-deferred-attachments";
import { SERVER_ERROR_TYPE, useSaveRefusal, type SaveRefusalHandler } from "@/components/forms/use-save-refusal";
import { useClearOnDependencyChange } from "@/hooks/use-clear-on-dependency-change";
import { APPLICATION_REFUSAL_ALIASES } from "@/lib/application-operation-input";
import { useOrganizationDefaultValues } from "@/hooks/use-organization-settings";
import type { DurabilityOption } from "@/schemas/credit-batches";
import { useFacilityDateDefaults } from "@/hooks/use-facility-date-defaults";
import { ApplicationDeliveryPick, deliveryPickOptions } from "./application-delivery-pick";
import { ApplicationEvidencePanel } from "./application-evidence-panel";
import { ApplicationSupportingEvidencePanel } from "./application-supporting-evidence-panel";
import { resolveApplicationDateDefault, resolveApplicationEvidenceMethodDefault } from "./application-form-defaults";
import {
  FieldPositionField,
  setFieldPosition,
} from "./field-position-field";
import type { FieldPositionMode } from "./field-position-field";
import {
  applicationTonsToKg,
  applicationStockCues,
  lineRemainingWetKg,
  resolveApplicationPositionDefault,
  resolveApplicationSoilTemperatureDefault,
  type ApplicationDeliveryOption,
} from "./mass-utils";
import {
  formatStockLimitKg,
  isStockOverdraw,
  wholeStockDrawKg,
} from "@/lib/stock-overdraw";
import { allocateTrackedDryBiocharKg } from "@/lib/biochar-mass-accounting";

type ApplicationFormValues = z.input<typeof applicationFormSchema> & { deliveryPick?: string };
import { numberInputConstraintsFor } from "@/lib/number-input-constraints";

/** Native min, max and step for each number input, read from the schema. */
const numberBounds = numberInputConstraintsFor(applicationFormSchema);

// ============================================
// Constants for select options
// ============================================

const isApplicationCertifyField = (field: string) =>
  isCertifyFormField("application", field);

const applicationMethodOptions: readonly { value: string; label: string }[] = applicationMethods.map((method) => ({
  value: method,
  label: formatApplicationMethod(method as ApplicationMethod),
}));

const soilTemperatureSourceOptions: readonly { value: string; label: string }[] = soilTemperatureSources.map(
  (source) => ({
    value: source,
    label: formatSoilTemperatureSource(source as SoilTemperatureSource),
  }),
);

// ============================================
// Dry Mass Calculation Card
// ============================================

/**
 * Applied product composition based on the selected delivery's tracked dry
 * biochar. Delivery moisture is displayed as evidence only.
 */
function AppliedMassSplit({
  appliedKg,
  dryBiocharKg,
  moisturePercent,
}: {
  appliedKg: number | null | undefined;
  dryBiocharKg: number | null | undefined;
  moisturePercent: number | null | undefined;
}) {
  return (
    <ProductCompositionPreview
      className="col-span-full"
      wetMassKg={appliedKg}
      dryBiocharKg={dryBiocharKg}
      moisturePercent={moisturePercent}
      wetLabel="Biochar product applied"
      note="Dry biochar follows the selected delivery's tracked composition."
    />
  );
}

// ============================================
// Component
// ============================================

interface ApplicationFormProps {
  /** The saved application's lock: a Removal slice fixes its delivery and applied mass. */
  lock?: RecordLockView;
  /** Existing application data for editing (undefined for create mode) */
  application?: Application;
  /** Available deliveries for selection */
  deliveries?: ApplicationDeliveryOption[];
  /** Form submission handler */
  /** `onRefusal` shows a refused save at the fields it names (#1298). */
  onSubmit: (data: ApplicationFormData, onRefusal: SaveRefusalHandler, onCommitted: (record: Application) => void) => Promise<void> | void;
  /** Cancel button handler */
  onCancel?: () => void;
  /** Whether the form is currently submitting */
  isSubmitting?: boolean;
  /** Submission-level error shown with the action footer */
  errorMessage?: string;
  /** Custom label for the submit button */
  submitLabel?: string;
  /**
   * Facility durability tier (ADR 0021), threaded from the list page's
   * facility context. Soil temperature is a 200-year-only input — under
   * 1000-year the whole Soil Temperature section (and its prefill) is hidden.
   * Defaults to 200-year so an omitted tier never hides a field the operator
   * might need.
   */
  durabilityOption?: DurabilityOption;
  deferredAttachments?: UseDeferredAttachmentsResult;
}

export function ApplicationForm({
  application,
  deliveries = [],
  onSubmit,
  onCancel,
  isSubmitting = false,
  errorMessage,
  submitLabel,
  durabilityOption = "200_year",
  deferredAttachments,
  lock,
}: ApplicationFormProps) {
  const latched = useLatchedSubmit();
  const formId = useId();
  const { facilityId } = useFacilityContext();
  const initialDelivery = deliveries.find(delivery => delivery.id === application?.deliveryLineId);
  const { timeZone } = useFacilityClock(facilityId);
  const today = resolveApplicationDateDefault(initialDelivery?.facilityTimezone ?? (application ? UNKNOWN_FACILITY_TIMEZONE : timeZone));
  const isEditMode = !!application;
  // A Removal slice refuses delivery and applied mass changes (`assertMutableSlices`).
  // Fail closed: until the lock answers, fields an In use application holds stay disabled.
  const locked = (field: string) => isEditMode && isRecordFieldHeld(lock, recordInUseFreeFields("application"), field);
  const { defaults: organizationDefaults } = useOrganizationDefaultValues();
  // Soil temperature feeds only the 200-year durable fraction; 1000-year
  // removals derive durability from petrographic reflectance + TGA.
  const hideSoilTemperature = durabilityOption === "1000_year";

  const valuesForRecord = (record: Application | undefined) => ({
    applicationDate: record?.applicationDate
      ? toDateInputValue(record.applicationDate, today)
      : today,
    deliveryLineId: record?.deliveryLineId ?? "",
    biocharAppliedKg: applicationTonsToKg(record?.biocharAppliedTons) ?? undefined,
    fieldSizeHa: record?.fieldSizeHa ?? "",
    fieldIdentifier: record?.fieldIdentifier ?? "",
    cropType: record?.cropType ?? "",
    gpsLatitude: record?.gpsLatitude ?? undefined,
    gpsLongitude: record?.gpsLongitude ?? undefined,
    applicationMethodType: (record?.applicationMethodType as ApplicationMethod) ?? "",
    // The visual path remains UI-locked, but existing records keep their
    // declared evidence method when another field is edited.
    evidenceMethod: resolveApplicationEvidenceMethodDefault(
      record?.evidenceMethod,
      organizationDefaults.defaultEvidenceMethod,
    ),
    gisBoundary: record?.gisBoundary ?? null,
    soilTemperatureSource: (record?.soilTemperatureSource as SoilTemperatureSource) ?? "",
    soilTemperatureC: record?.soilTemperatureC ?? null,
  });
  // `deliveryPick` is form-only: it makes picking a trip of several orders an edit, so Cancel asks before
  // dropping it. The schema strips it, so the operation still gets only the line.
  // Its baseline is the saved delivery, so picking that delivery again is no change.
  const withDeliveryPick = (record: Application | undefined) => ({ ...valuesForRecord(record),
    deliveryPick: deliveries.find((delivery) => delivery.id === record?.deliveryLineId)?.deliveryId ?? "" });
  const defaultValues = withDeliveryPick(application);

  const {
    register,
    handleSubmit,
    control,
    trigger,
    setError,
    setValue,
    resetField,
    reset,
    getFieldState,
    getValues,
    clearErrors,
    formState: { errors },
  } = useForm<ApplicationFormValues, unknown, ApplicationFormData>({
    resolver: zodResolver(applicationFormSchema),
    // onTouched so spine markers can flag errors on blur, not only on submit.
    mode: "onTouched",
    defaultValues,
  });

  // CERT chips reflect the saved record (frozen), neutral while creating.
  const certStatus = makeCertFieldStatus(isEditMode ? defaultValues : undefined);

  const defaultSubmitLabel = isEditMode ? "Update application" : "Create application";
  const selectedDeliveryLineId = useWatch({ control, name: "deliveryLineId" });
  const { field: deliveryField } = useController({ control, name: "deliveryLineId" });
  const watchedAppliedKg = useWatch({ control, name: "biocharAppliedKg" });
  // A saved application reads its saved shares until another delivery is chosen.
  const creditBatchPreview = isEditMode && selectedDeliveryLineId === application?.deliveryLineId ? undefined
    : applicationCreditBatchPreview(selectedDeliveryLineId, watchedAppliedKg, application?.id ?? null);
  // A refused over-draw named the old delivery's remaining mass; another delivery voids it.
  useClearOnDependencyChange(selectedDeliveryLineId, () => {
    if (getFieldState("biocharAppliedKg").error?.type === SERVER_ERROR_TYPE) clearErrors("biocharAppliedKg");
  });
  const evidenceMethod = useWatch({ control, name: "evidenceMethod" }) as ApplicationEvidenceMethod;
  const gpsLatitude = useWatch({ control, name: "gpsLatitude" }) as number | null | undefined;
  const gpsLongitude = useWatch({ control, name: "gpsLongitude" }) as number | null | undefined;
  const gisBoundary = useWatch({ control, name: "gisBoundary" });

  // Only delivered deliveries accept applications (issue #284) — undelivered
  // ones stay visible but disabled so operators see why they can't pick them.
  const selectedDelivery = deliveries.find((delivery) => delivery.id === selectedDeliveryLineId);
  // The delivery is picked first; it is held apart from the line because a delivery with several
  // orders has no line until the operator picks one.
  const [pickedDeliveryId, setPickedDeliveryId] = useState(initialDelivery?.deliveryId ?? "");
  const deliveryId = selectedDelivery?.deliveryId ?? pickedDeliveryId;
  // The operator typed the applied mass: picking another order never writes over it, even with the value it last wrote.
  const massTyped = useRef(false);
  // A new application's date follows the selected delivery's facility clock,
  // else the active facility's; it re-defaults while the date is untouched.
  const markDateEdited = useFacilityDateDefaults({
    timeZone: selectedDelivery?.facilityTimezone ?? timeZone,
    isEditMode,
    fields: ["applicationDate"] as const,
    isPristine: (field) => !getFieldState(field).isDirty,
    setDefault: (field, day) => resetField(field, { defaultValue: day }),
  });
  const derivedPosition = selectedDelivery
    ? resolveApplicationPositionDefault({ delivery: selectedDelivery })
    : null;

  // The saved record's own delivery, not the currently selected one: the mode
  // a stored application opens in must not flip just because the operator
  // picked a different delivery, and it stays unresolved (so it defaults to
  // derive) until the deliveries query settles rather than latching to manual.
  const savedDelivery = application
    ? deliveries.find((delivery) => delivery.id === application.deliveryLineId)
    : undefined;
  const savedDerivedPosition = savedDelivery
    ? resolveApplicationPositionDefault({ delivery: savedDelivery })
    : null;
  const fieldPositionDefaultMode: FieldPositionMode =
    application &&
    savedDelivery &&
    (application.gpsLatitude !== savedDerivedPosition?.gpsLatitude ||
      application.gpsLongitude !== savedDerivedPosition?.gpsLongitude)
      ? "manual"
      : "derive";
  // Null until the operator picks a mode, so the resolved mode keeps tracking
  // the record while they have expressed no preference.
  const [pickedFieldPositionMode, setPickedFieldPositionMode] =
    useState<FieldPositionMode | null>(null);
  const fieldPositionMode = pickedFieldPositionMode ?? fieldPositionDefaultMode;

  // Prefill soil temperature from the delivery's customer-location /
  // facility default, but only while the operator hasn't touched the
  // fields (prefills don't set them dirty). While untouched, the values
  // always mirror the selected delivery — including clearing a stale
  // prefill when the new delivery has no default.
  useEffect(() => {
    // No soil-temperature capture under 1000-year — skip the prefill entirely.
    if (isEditMode || !selectedDelivery || hideSoilTemperature) return;

    const temperatureState = getFieldState("soilTemperatureC");
    const sourceState = getFieldState("soilTemperatureSource");
    if (temperatureState.isDirty || sourceState.isDirty) {
      return;
    }

    const defaultValue = resolveApplicationSoilTemperatureDefault({
      delivery: selectedDelivery,
    });

    setValue("soilTemperatureSource", defaultValue?.soilTemperatureSource, {
      shouldDirty: false,
      shouldValidate: true,
    });
    setValue("soilTemperatureC", defaultValue?.soilTemperatureC, {
      shouldDirty: false,
      shouldValidate: true,
    });
  }, [getFieldState, isEditMode, selectedDelivery, setValue, hideSoilTemperature]);

  // In derive mode the position always mirrors the selected delivery's
  // destination — on an edit too, so changing the delivery cannot leave the
  // previous coordinates in form state behind a summary showing the new ones.
  // It also clears a stale position when the new destination has no GPS.
  // Manual mode owns the fields outright and is never overwritten here.
  const derivedLatitude = derivedPosition?.gpsLatitude;
  const derivedLongitude = derivedPosition?.gpsLongitude;
  useEffect(() => {
    if (fieldPositionMode !== "derive" || !selectedDelivery) return;

    setValue("gpsLatitude", derivedLatitude, {
      shouldDirty: false,
      shouldValidate: true,
    });
    setValue("gpsLongitude", derivedLongitude, {
      shouldDirty: false,
      shouldValidate: true,
    });
  }, [
    derivedLatitude,
    derivedLongitude,
    fieldPositionMode,
    selectedDelivery,
    setValue,
  ]);

  const deliveryHasSeveralOrders = deliveries.filter((line) => line.deliveryId === deliveryId).length > 1;
  // An edited application credits its own saved mass back to the order it was saved on.
  const savedPick = isEditMode && application?.deliveryLineId
    ? { lineId: application.deliveryLineId, appliedKg: applicationTonsToKg(application.biocharAppliedTons) ?? 0 }
    : undefined;
  const deliveryOptions = deliveryPickOptions(deliveries, savedPick);
  // Picking an order line fills in what is still left to apply on it, unless the operator typed an applied mass.
  const pickLine = (lineId: string) => {
    deliveryField.onChange(lineId);
    const picked = deliveries.find((line) => line.id === lineId);
    if (!isEditMode && !getFieldState("applicationDate").isDirty) {
      setValue("applicationDate", resolveApplicationDateDefault(picked?.facilityTimezone ?? timeZone));
    }
    if (isEditMode) return;
    if (massTyped.current && getValues("biocharAppliedKg") != null) return;
    const left = picked ? lineRemainingWetKg(picked) ?? 0 : 0;
    const kg = left > 0 ? wholeStockDrawKg(left) : null;
    if (kg == null) resetField("biocharAppliedKg", { defaultValue: undefined });
    else setValue("biocharAppliedKg", kg, { shouldDirty: true });
    massTyped.current = false;
  };

  const appliedRegistration = register("biocharAppliedKg", { setValueAs: numericValue });
  const markAppliedTyped: typeof appliedRegistration.onChange = (event) => {
    massTyped.current = true;
    return appliedRegistration.onChange(event);
  };

  const moisturePercent = selectedDelivery?.moistureContentPercent ?? null;
  const appliedKgNum = typeof watchedAppliedKg === "string" ? parseFloat(watchedAppliedKg) : watchedAppliedKg;
  const appliedKgValid = appliedKgNum != null && !isNaN(appliedKgNum) && appliedKgNum > 0 ? appliedKgNum : null;

  // Remaining capacity for the selected delivery
  const deliveryCapacityKg = selectedDelivery?.deliveredWetMassKg ?? null;
  const alreadyApplied = selectedDelivery?.alreadyAppliedWetKg ?? 0;
  const isSameDelivery = isEditMode && application?.deliveryLineId === selectedDeliveryLineId;
  const currentApplicationKg = isSameDelivery
    ? (applicationTonsToKg(application?.biocharAppliedTons) ?? 0)
    : 0;
  const currentApplicationDryKg = isSameDelivery
    ? (applicationTonsToKg(application?.biocharAppliedDryTons) ?? 0)
    : 0;
  const alreadyAppliedDryKg = selectedDelivery?.alreadyAppliedDryKg ?? 0;
  // One rule with the order radios: the saved application's own mass comes back before the floor at zero.
  const availableKg = selectedDelivery ? lineRemainingWetKg(selectedDelivery, isSameDelivery ? savedPick : undefined) : null;
  // On a delivery of several orders the figures are the picked order's.
  const remainderOrderCode = deliveryHasSeveralOrders ? selectedDelivery?.orderCode ?? null : null;
  const appliedDryBiocharKg = allocateTrackedDryBiocharKg({
    totalWetKg: deliveryCapacityKg,
    totalDryBiocharKg: selectedDelivery?.massDryKg ?? null,
    requestedWetKg: appliedKgValid,
    allocatedWetKg: Math.max(0, alreadyApplied - currentApplicationKg),
    allocatedDryBiocharKg: Math.max(
      0,
      alreadyAppliedDryKg - currentApplicationDryKg,
    ),
  });
  const applicationStockError =
    availableKg !== null &&
    appliedKgValid !== null &&
    isStockOverdraw(appliedKgValid, availableKg)
      ? `Only ${formatStockLimitKg(availableKg)} remains ${remainderOrderCode ? `on ${remainderOrderCode}` : "in this delivery"}. Reduce the applied mass.`
      : undefined;
  const biocharAppliedError =
    errors.biocharAppliedKg?.message ??
    applicationStockError;
  const wholeAvailableKg =
    availableKg !== null ? wholeStockDrawKg(availableKg) : null;
  const stockCues = applicationStockCues({
    delivery: selectedDelivery,
    availableKg,
    isEditMode,
    massError: biocharAppliedError,
    overdrawError: applicationStockError,
    orderCode: remainderOrderCode,
  });

  register("gpsLatitude");
  register("gpsLongitude");
  register("gisBoundary");

  const refuseSave = useSaveRefusal({ control, setError, resetField, formId, aliases: APPLICATION_REFUSAL_ALIASES,
    dependents: { gpsLatitude: ["gpsLongitude"], gpsLongitude: ["gpsLatitude"] },
  });
  const handleFormSubmit = latched(handleSubmit(async (data) => {
    if (applicationStockError) return;

    if (appliedDryBiocharKg == null) {
      setError("root.serverError", {
        type: "manual",
        message: "Tracked dry biochar is not available for this delivery. Update the delivery first.",
      });
      return;
    }

    await onSubmit({
      ...data,
      gisBoundary: data.evidenceMethod === "boundary" ? data.gisBoundary : null,
    }, refuseSave, (record) => reset(withDeliveryPick(record), { keepValues: true, keepSubmitCount: true, keepIsSubmitted: true, keepDirty: true }));
  }));

  return (
    <form id={formId} onSubmit={handleFormSubmit} className="space-y-20">
      <ResolvedErrorRevalidator control={control} trigger={trigger} />
      <FormSpine control={control}>
      {/* === Section 1: Application Details === */}
      <FormSection
        title="Application details"
        icon={<PackageIcon size={14} weight="bold" />}
        fields={["applicationDate", "deliveryLineId", "biocharAppliedKg"]}
      >
        <div className="grid grid-cols-1 md:grid-cols-2 gap-x-16 gap-y-20">
          <FormField id="applicationDate" label="Application date" error={errors.applicationDate?.message} required>
            <FormInput
              id="applicationDate"
              type="date"
              disabled={isSubmitting}
              error={!!errors.applicationDate}
              {...register("applicationDate", { onChange: () => markDateEdited("applicationDate") })}
            />
          </FormField>
        </div>

        <div className="grid grid-cols-1 gap-y-20">
          <ApplicationDeliveryPick
            deliveries={deliveries}
            options={deliveryOptions}
            deliveryId={deliveryId}
            lineId={selectedDeliveryLineId}
            saved={savedPick}
            disabled={isSubmitting || locked("deliveryLineId")}
            deliveryError={errors.deliveryLineId?.message && !deliveryHasSeveralOrders ? errors.deliveryLineId.message : undefined}
            // An empty pick asks for the order; a refusal of a picked order keeps the server's reason.
            lineError={deliveryHasSeveralOrders && errors.deliveryLineId
              ? selectedDeliveryLineId ? errors.deliveryLineId.message : "Select the order this field received."
              : undefined}
            deliveryCue={stockCues.deliveryCue}
            // The overdraw message states what is left itself; any other mass error hides the cue without saying it.
            massCueHidden={!!errors.biocharAppliedKg?.message}
            onDeliveryChange={(id) => {
              setPickedDeliveryId(id);
              setValue("deliveryPick", id, { shouldDirty: true });
              const lines = deliveries.filter((line) => line.deliveryId === id);
              // A delivery with one order needs no choice: that order is the product.
              pickLine(lines.length === 1 ? lines[0].id : "");
            }}
            onLineChange={pickLine}
            onBlur={deliveryField.onBlur}
          />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-x-16 gap-y-20">
          <FormField
            id="biocharAppliedKg"
            label="Biochar product applied"
            unit="kg"
            error={biocharAppliedError}
            required
            certifyRequired={isApplicationCertifyField("biocharAppliedTons")}
            certifyStatus={certStatus("biocharAppliedKg")}
            hint="As-received mass at delivery, water included."
            cue={stockCues.appliedMassCue}
            cueAction={
              wholeAvailableKg !== null && !locked("appliedWetMassKg")
                ? {
                    label: "Add all",
                    ariaLabel: "Add all to biochar product applied",
                    disabled: isSubmitting,
                    onClick: () =>
                      setValue("biocharAppliedKg", wholeAvailableKg, {
                        shouldDirty: true,
                        shouldTouch: true,
                        shouldValidate: true,
                      }),
                  }
                : undefined
            }
          >
            <FormInput
              id="biocharAppliedKg"
              type="number"
              {...numberBounds("biocharAppliedKg")}
              placeholder="e.g., 5000"
              disabled={isSubmitting || locked("appliedWetMassKg")}
              error={!!biocharAppliedError}
              {...appliedRegistration}
              onChange={markAppliedTyped}
            />
          </FormField>

          <AppliedMassSplit
            appliedKg={appliedKgValid}
            dryBiocharKg={appliedDryBiocharKg}
            moisturePercent={moisturePercent}
          />
        </div>
      </FormSection>

      {/* === Section 2: Field Details === */}
      <FormSection
        title="Field details"
        icon={<MapPinIcon size={14} weight="bold" />}
        fields={["fieldSizeHa", "fieldIdentifier", "cropType", "applicationMethodType", "gpsLatitude", "gpsLongitude"]}
      >
        <div className="grid grid-cols-1 md:grid-cols-2 gap-x-16 gap-y-20">
          <FormField
            id="fieldSizeHa"
            label="Field size (ha)"
            error={errors.fieldSizeHa?.message}
            required
          >
            <FormInput
              id="fieldSizeHa"
              type="number"
              {...numberBounds("fieldSizeHa")}
              placeholder="e.g., 2.5"
              disabled={isSubmitting}
              error={!!errors.fieldSizeHa}
              {...register("fieldSizeHa")}
            />
          </FormField>

          <FormField
            id="fieldIdentifier"
            label="Field identifier"
            error={errors.fieldIdentifier?.message}
            helperText="Field name or parcel ID"
          >
            <FormInput
              id="fieldIdentifier"
              type="text"
              placeholder="e.g., Demonstration Plot A"
              disabled={isSubmitting}
              error={!!errors.fieldIdentifier}
              {...register("fieldIdentifier")}
            />
          </FormField>
        </div>

        <div className="grid grid-cols-1 gap-x-16 gap-y-20">
          <FormField
            id="applicationMethodType"
            label="Application method"
            error={errors.applicationMethodType?.message}
          >
            <FormSelect
              id="applicationMethodType"
              placeholder="Select method..."
              disabled={isSubmitting}
              error={!!errors.applicationMethodType}
              options={applicationMethodOptions}
              {...register("applicationMethodType")}
            />
          </FormField>

          <FormField id="cropType" label="Crop type" error={errors.cropType?.message}>
            <FormInput
              id="cropType"
              type="text"
              placeholder="e.g., Coffee"
              disabled={isSubmitting}
              error={!!errors.cropType}
              {...register("cropType")}
            />
          </FormField>
        </div>

        <FieldPositionField
          derived={derivedPosition}
          hasDelivery={!!selectedDelivery}
          latitude={gpsLatitude ?? null}
          longitude={gpsLongitude ?? null}
          mode={fieldPositionMode}
          onModeChange={setPickedFieldPositionMode}
          onPositionChange={({ lat, lng }) => {
            setValue("gpsLatitude", lat, { shouldDirty: true, shouldValidate: true });
            setValue("gpsLongitude", lng, { shouldDirty: true, shouldValidate: true });
          }}
          onDerive={() => setFieldPosition(setValue, derivedPosition)}
          latitudeError={errors.gpsLatitude?.message}
          longitudeError={errors.gpsLongitude?.message}
          disabled={isSubmitting}
          required={(evidenceMethod ?? "location") === "location"}
        />

      </FormSection>

      {/* === Section 3: Evidence method === */}
      <FormSection
        title="Evidence method"
        icon={<MapTrifoldIcon size={14} weight="bold" />}
        fields={["evidenceMethod", "gisBoundary"]}
      >
        <ApplicationEvidencePanel
          applicationId={application?.id}
          mode={evidenceMethod ?? "location"}
          boundary={gisBoundary ?? null}
          error={errors.gisBoundary?.message}
          disabled={isSubmitting}
          deferredAttachments={deferredAttachments}
          onModeChange={(nextMode) =>
            setValue("evidenceMethod", nextMode, {
              shouldDirty: true,
              shouldValidate: true,
            })
          }
          onBoundaryChange={(nextBoundary) =>
            setValue("gisBoundary", nextBoundary, {
              shouldDirty: true,
              shouldValidate: true,
            })
          }
        />
      </FormSection>

      {/* === Section 4: Supporting evidence === */}
      <FormSection
        title="Supporting evidence"
        icon={<FileIcon size={14} weight="bold" />}
        hint="Optional. Add images or documents that support this application."
      >
        <ApplicationSupportingEvidencePanel
          applicationId={application?.id}
          disabled={isSubmitting}
          deferredAttachments={deferredAttachments}
        />
      </FormSection>

      {/* === Section 5: Soil Temperature (200-year only) === */}
      {/* Hidden under 1000-year durability — soil temperature feeds only the
          Woolf 2021 200-year durable fraction (ADR 0021). */}
      {!hideSoilTemperature && (
      <FormSection
        title="Soil temperature"
        icon={<ThermometerIcon size={14} weight="bold" />}
        hint="Used in the Isometric 200-year durability calculation."
        fields={["soilTemperatureSource", "soilTemperatureC"]}
      >
        <div className="grid grid-cols-1 gap-x-16 gap-y-20">
          <FormField
            id="soilTemperatureSource"
            label="Temperature source"
            error={errors.soilTemperatureSource?.message}
          >
            <FormSelect
              id="soilTemperatureSource"
              placeholder="Select source..."
              disabled={isSubmitting}
              error={!!errors.soilTemperatureSource}
              options={soilTemperatureSourceOptions}
              {...register("soilTemperatureSource")}
            />
          </FormField>

          <FormField
            id="soilTemperatureC"
            label="Soil temperature (°C)"
            error={errors.soilTemperatureC?.message}
            cue="Annual average for this application site"
            hint={FACILITY_REFERENCE_TEMPERATURE_NOTICE}
            aside={<span className="body-caption text-[var(--color-text-secondary)]">Advisory</span>}
          >
            <FormInput
              id="soilTemperatureC"
              type="number"
              {...numberBounds("soilTemperatureC")}
              placeholder="e.g., 25.0"
              disabled={isSubmitting}
              error={!!errors.soilTemperatureC}
              {...register("soilTemperatureC", {
                setValueAs: nullableNumericValue,
              })}
            />
          </FormField>
        </div>
      </FormSection>
      )}
      </FormSpine>

      <FormActions
        control={control}
        onCancel={onCancel}
        isSubmitting={isSubmitting}
        errorMessage={errorMessage}
        submitLabel={submitLabel}
        defaultSubmitLabel={defaultSubmitLabel}
        preview={<RecordCreditBatchLine kind="application" id={application?.id} preview={creditBatchPreview}
          // A delivery of several orders is picked; the order is what is still missing.
          awaiting={deliveryHasSeveralOrders && !selectedDeliveryLineId ? "an order" : undefined} />}
      />
    </form>
  );
}
