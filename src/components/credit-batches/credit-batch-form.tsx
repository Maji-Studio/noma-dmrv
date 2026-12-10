/**
 * CreditBatchForm component
 * Reusable credit batch form with React Hook Form integration
 *
 * Form sections:
 * 1. Batch definition — feedstock, startDate, endDate
 * 2. Production cohort — automatic production runs in the production window
 * 3. Notes always trail the operational fields
 * Facility durability and registry/accounting values are intentionally absent:
 * neither is a batch input.
 */
"use client";

import { useLatchedSubmit } from "@/hooks/use-latched-submit";
import { formatUtcDate, toDateInputValue, facilityToday } from "@/lib/date-utils";
import { useFacilityClock, useFacilityContext } from "@/hooks/use-facility-context";
import { useFacilityCertifierSummary } from "@/hooks/use-certification";
import { useFeedstockTypeList } from "@/hooks/use-feedstock-types";
import { useMethodBEligibility } from "@/hooks/use-production-processes";

import { useEffect, useId } from "react";
import { useForm, useWatch, type Resolver } from "react-hook-form";
import { LOCKED_ERROR_TYPE } from "@/components/forms/form-error-summary";
import { SERVER_ERROR_TYPE, useSaveRefusal, type SaveRefusalHandler } from "@/components/forms/use-save-refusal";
import type { z } from "zod";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  FormActions,
  FormEntitySelect,
  FormField,
  FormInput,
  ResolvedErrorRevalidator,
  FormSection,
  FormTextarea,
} from "@/components/forms";
import {
  CREDIT_BATCH_NAME_MAX_LENGTH,
  creditBatchFormSchemaForCertifier,
  type CreditBatchFormData,
} from "@/schemas/credit-batches";
import type { CreditBatch } from "@/db/schema/credits";
import { useCreditBatchProductionRunOptions, useNextCreditBatchCode } from "@/hooks/use-credit-batches";
import { CohortInputLedger } from "./cohort-input-ledger";
import { CreditBatchSamplingControl } from "./credit-batch-sampling-control";
import { MethodBPrerequisitesSetup } from "./method-b-prerequisites-setup";
import { COMPLETED_PRODUCTION_RUN_STATUS } from "@/lib/production-runs/lifecycle";
import { CreditBatchProductionRunsPreview } from "./credit-batch-production-runs-preview";
import { Notice } from "@/components/ui/notice";
import { CERTIFIED_MARK_LOCK_TEXT } from "@/components/record-locks/record-lock-labels";
import { isCertifiedMarkLock, type RecordLockView } from "@/lib/record-lock-view";
import { InfoHint } from "@/components/ui/tooltip";
import { LABEL_HIT_AREA } from "@/components/ui/touch-target";
import { cn } from "@/lib/utils";
import { canAddCreditBatchRuns, isCreditBatchMembershipLocked } from "./credit-batch-update-patch";
import { CreditBatchAddRuns } from "./credit-batch-add-runs";

type CreditBatchFormInput = z.input<ReturnType<typeof creditBatchFormSchemaForCertifier>>;
type CreditBatchFormResolver = Resolver<CreditBatchFormInput, unknown, CreditBatchFormData>;

function parseWatchedDate(value: unknown): Date | null {
  if (value == null || value === "") {
    return null;
  }

  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }

  if (typeof value === "string" || typeof value === "number") {
    const parsedDate = new Date(value);
    return Number.isNaN(parsedDate.getTime()) ? null : parsedDate;
  }

  return null;
}

export const CERTIFIED_MARK_LABEL = "Already certified";
export const CERTIFIED_RUNS_STAY = "Runs already in this batch stay. New matching runs stay unassigned while the batch is marked.";
export const CERTIFIED_ATTACH_ON_SAVE = "Matching completed runs attach when you save. Runs completed later stay unassigned while the batch is marked.";
export const CERTIFIED_MARK_EXPLANATION =
  "For your records. noma does not send this credit batch to Isometric, and its emissions and applied biochar stay out of every Removal.";

/**
 * Why the mark is off the table, or null when it can be set or removed. A
 * batch a Removal holds cannot be marked; the lock's holders name the Removals.
 * Until an edit's lock answers the mark stays closed (fail closed).
 */
export function certifiedMarkBlockedReason(lock: RecordLockView | undefined, isEditMode: boolean): string | null {
  if (!isEditMode) return null;
  if (!lock) return "Checking whether this credit batch can be marked.";
  if (isCertifiedMarkLock(lock)) return null;
  const removals = [...lock.heldBy, ...lock.usedBy].filter((link) => link.kind === "removal");
  const codes = [...new Set(removals.map((link) => link.label).filter((label): label is string => !!label))];
  if (codes.length > 0) {
    return `${codes.length === 1 ? "Removal" : "Removals"} ${codes.join(", ")} ${codes.length === 1 ? "holds" : "hold"} this credit batch, so it cannot be marked as already certified.`;
  }
  if (lock.level === "open" || lock.freeFields.includes("certified")) return null;
  return "A Removal holds this credit batch, so it cannot be marked as already certified.";
}

// ============================================
interface CreditBatchFormProps {
  /** Existing credit batch data for editing (undefined for create mode) */
  creditBatch?: CreditBatch & {
    productionRunIds?: string[];
    /** Derived Σ member applications' applied tons (issue #285). */
    appliedWeightTons?: number;
  };
  /** Form submission handler */
  /** `onRefusal` shows a refused save at the fields it names (#1327). */
  onSubmit: (data: CreditBatchFormData, onRefusal: SaveRefusalHandler) => Promise<void> | void;
  /** Called when the user edits the date range — used to clear a stale submit-time server error (e.g. an overlap message that no longer applies) */
  onClearServerError?: () => void;
  /** Cancel button handler */
  onCancel?: () => void;
  /** Whether the form is currently submitting */
  isSubmitting?: boolean;
  /** Submission-level error shown with the action footer */
  errorMessage?: string;
  /** Custom label for the submit button */
  submitLabel?: string;
  /** Sticky CTA row (side sheet) — pass false when embedded in a page card. */
  stickyActions?: boolean;
  /** Admin capability, computed on the server by the page. */
  canManage?: boolean;
  /** Create mode only: the values the form opens with instead of today's date. */
  defaultValues?: { feedstockTypeId?: string; startDate?: string; endDate?: string };
  /**
   * Create mode only: the window to propose once a feedstock is picked, as
   * `YYYY-MM-DD`. Applied only while the operator has not edited a date.
   */
  windowForFeedstock?: (feedstockTypeId: string) => { startDate: string; endDate: string } | null;
  /** The saved batch's lock: a Removal holding its slices fixes its definition. */
  lock?: RecordLockView;
}

export function CreditBatchForm({
  creditBatch,
  onSubmit,
  onClearServerError,
  onCancel,
  isSubmitting = false,
  errorMessage,
  submitLabel,
  stickyActions = true,
  canManage = false,
  defaultValues,
  windowForFeedstock,
  lock,
}: CreditBatchFormProps) {
  const latched = useLatchedSubmit();
  const formId = useId();
  const isEditMode = !!creditBatch;
  // Fail closed: the definition stays fixed until the lock answers, so a
  // lock that arrives Held can never meet an edited membership.
  const markLock = isCertifiedMarkLock(lock);
  const { facilityId: contextFacilityId } = useFacilityContext();
  const { timeZone } = useFacilityClock(creditBatch?.facilityId ?? contextFacilityId);
  const today = facilityToday(timeZone);

  const {
    register,
    handleSubmit,
    control,
    trigger,
    formState: { errors, isSubmitted, dirtyFields },
    setValue,
    resetField,
    setError,
  } = useForm<CreditBatchFormInput, unknown, CreditBatchFormData>({
    resolver: resolveBatch,
    defaultValues: {
      name: creditBatch?.name ?? "",
      facilityId: creditBatch?.facilityId ?? contextFacilityId ?? "",
      feedstockTypeId: creditBatch?.feedstockTypeId ?? defaultValues?.feedstockTypeId ?? "",
      startDate: toDateInputValue(creditBatch?.startDate ?? defaultValues?.startDate, today),
      endDate: toDateInputValue(creditBatch?.endDate ?? defaultValues?.endDate, today),
      sampling: creditBatch?.sampling ?? "sampled",
      productionRunIds: creditBatch?.productionRunIds ?? [],
      siteManagementNotes: creditBatch?.siteManagementNotes ?? "",
      certified: creditBatch?.certifiedAt != null,
    },
  });

  register("productionRunIds");

  // Sync facilityId from context when it arrives after mount
  useEffect(() => {
    if (!creditBatch && contextFacilityId) {
      setValue("facilityId", contextFacilityId);
    }
  }, [creditBatch, contextFacilityId, setValue]);

  // Watch dates, facility, and declared feedstock type for cohort selection
  const watchedStartDate = useWatch({ control, name: "startDate" });
  const watchedEndDate = useWatch({ control, name: "endDate" });
  const watchedFacilityId = useWatch({ control, name: "facilityId" });
  const watchedFeedstockTypeId = useWatch({ control, name: "feedstockTypeId" });
  const watchedSampling = useWatch({ control, name: "sampling" });
  const watchedProductionRunIds = useWatch({ control, name: "productionRunIds" });
  const watchedCertified = useWatch({ control, name: "certified" });
  // A marked batch locks like a sent one, but unticking the mark frees it in this same edit.
  const unmarking = markLock && watchedCertified === false;
  const membershipLocked = isEditMode && (!lock || (isCreditBatchMembershipLocked(lock) && !unmarking));
  // A saved mark that stays shows only the batch's own runs; a mark set in this save attaches the matching ones.
  const savedMarkStays = markLock && watchedCertified === true;
  const markBlockedReason = certifiedMarkBlockedReason(lock, isEditMode);
  const effectiveFacilityId = watchedFacilityId || contextFacilityId || "";
  const certifierSummary = useFacilityCertifierSummary(effectiveFacilityId, !!effectiveFacilityId);
  // A blank name shows the code, so the grey text is the batch's code: its own
  // when editing, the next one when creating.
  const nextCode = useNextCreditBatchCode(!isEditMode).data;
  const codeShownWhenBlank = creditBatch?.code ?? nextCode;
  const certifier = certifierSummary.data === undefined
    ? "isometric"
    : certifierSummary.data.mapping?.provider ?? null;

  // RHF replaces its resolver option each render. Resolve only when RHF calls
  // us, after the watched facility and its summary have been read.
  function resolveBatch(
    ...args: Parameters<CreditBatchFormResolver>
  ): ReturnType<CreditBatchFormResolver> {
    return zodResolver(creditBatchFormSchemaForCertifier(certifier))(...args);
  }

  const declaredFeedstockTypeId = watchedFeedstockTypeId || "";
  const selectedSampling = watchedSampling === "unsampled" ? "unsampled" : "sampled";
  const feedstockTypesQuery = useFeedstockTypeList();
  const selectedFeedstockType = feedstockTypesQuery.data?.find(
    (feedstockType) => feedstockType.id === declaredFeedstockTypeId,
  );
  const showSamplingControl =
    Boolean(certifierSummary.data?.mapping) &&
    selectedFeedstockType?.usage === "pyrolysis";
  const startDate = parseWatchedDate(watchedStartDate);
  const methodBEligibility = useMethodBEligibility(
    effectiveFacilityId,
    declaredFeedstockTypeId,
    showSamplingControl && !isEditMode,
    startDate ?? undefined,
  );
  const displayedSampling =
    isEditMode ||
    selectedSampling === "sampled" ||
    methodBEligibility.data?.unsampledAllowed
      ? selectedSampling
      : "sampled";

  const endDate = parseWatchedDate(watchedEndDate);
  const hasBothDates = startDate != null && endDate != null && endDate >= startDate;

  // ResolvedErrorRevalidator covers value changes, but not policy query updates.
  // Recheck only surfaced errors or a submitted form when the policy changes.
  // A refused save names the end date for a reason the client cannot recompute
  // (a lock, the server's rule): revalidating would clear it at once. The next
  // edit of the field clears it, as for any server error.
  const endDateRefused = errors.endDate?.type === SERVER_ERROR_TYPE || errors.endDate?.type === LOCKED_ERROR_TYPE;
  const shouldRevalidateEndDate = !endDateRefused && (isSubmitted || Boolean(errors.endDate));
  useEffect(() => {
    if (hasBothDates && shouldRevalidateEndDate) void trigger("endDate");
  }, [certifier, effectiveFacilityId, hasBothDates, shouldRevalidateEndDate, trigger]);

  // The cohort is scoped by BOTH the window and the declared feedstock type
  // (ADR 0016 amendment): runs load only once both are set.
  const isCohortReady = hasBothDates && declaredFeedstockTypeId !== "";

  const startDateStr = startDate ? formatUtcDate(startDate) : "";
  const endDateStr = endDate ? formatUtcDate(endDate) : "";
  const selectedProductionRunIds = Array.isArray(watchedProductionRunIds)
    ? watchedProductionRunIds
    : [];
  const {
    data: productionRunOptions = [],
    isSuccess: productionRunOptionsLoaded,
    isLoading: productionRunOptionsLoading,
    isError: productionRunOptionsErrored,
    isFetching: productionRunOptionsFetching,
    refetch: refetchProductionRunOptions,
  } = useCreditBatchProductionRunOptions({
    facilityId: effectiveFacilityId || undefined,
    startDate: hasBothDates ? startDateStr : undefined,
    endDate: hasBothDates ? endDateStr : undefined,
    includeCreditBatchId: creditBatch?.id,
  });
  // Scope options to runs of exactly the declared feedstock type. A run with an
  // empty or multi-type set can't belong to a single-feedstock batch (ADR 0016),
  // so it never appears once a type is declared.
  const typedRunOptions = declaredFeedstockTypeId
    ? productionRunOptions.filter(
        (run) =>
          run.feedstockTypeIds.length === 1 &&
          run.feedstockTypeIds[0] === declaredFeedstockTypeId,
      )
    : [];
  const typedRunOptionIds = new Set(typedRunOptions.map((run) => run.id));
  const productionRunOptionsById = new Map(
    productionRunOptions.map((run) => [run.id, run]),
  );
  const retainedProductionRunOptions = selectedProductionRunIds
    .filter((runId) => !typedRunOptionIds.has(runId))
    .map((runId) => ({
      id: runId,
      run: productionRunOptionsById.get(runId),
    }));
  const selectableProductionRunIds = typedRunOptions
    .filter(
      (run) =>
        run.status === COMPLETED_PRODUCTION_RUN_STATUS &&
        (!run.assignedCreditBatchId ||
          run.assignedCreditBatchId === creditBatch?.id),
    )
    .map((run) => run.id);
  const selectedProductionRunIdsKey = selectedProductionRunIds.join(",");
  const selectableProductionRunIdsKey = selectableProductionRunIds.join(",");
  const selectedRuns = typedRunOptions.filter((run) =>
    selectedProductionRunIds.includes(run.id),
  );

  // A batch held by a draft or returned Removal keeps its runs but can take a
  // missed one. The runs it holds are fixed; only an addition made in this
  // edit can be taken back.
  const canAddRuns =
    isEditMode && membershipLocked && canAddCreditBatchRuns(lock);
  const savedRunIdSet = new Set(creditBatch?.productionRunIds ?? []);
  const pendingAddedRunIds = new Set(
    selectedProductionRunIds.filter((id) => !savedRunIdSet.has(id)),
  );
  const addableRuns = canAddRuns
    ? typedRunOptions.filter(
        (run) =>
          run.status === COMPLETED_PRODUCTION_RUN_STATUS &&
          !run.assignedCreditBatchId &&
          !selectedProductionRunIds.includes(run.id),
      )
    : [];
  const addRun = (runId: string) =>
    setValue("productionRunIds", [...selectedProductionRunIds, runId], {
      shouldValidate: true,
      shouldDirty: true,
    });
  const undoAddedRun = (runId: string) =>
    setValue(
      "productionRunIds",
      selectedProductionRunIds.filter((id) => id !== runId),
      { shouldValidate: true, shouldDirty: true },
    );

  // The pruning effect below silently removes saved members that fall outside
  // the edited window; without a visible warning an out-of-range date change
  // drops a claimed run and the save still succeeds (design review DR-003).
  const savedProductionRunIds = creditBatch?.productionRunIds ?? [];
  const droppedSavedRunIds = isEditMode
    ? savedProductionRunIds.filter(
        (id) => !selectedProductionRunIds.includes(id),
      )
    : [];
  const droppedSavedRunCodes = droppedSavedRunIds.map(
    (id) => productionRunOptionsById.get(id)?.code ?? null,
  );

  // Edit mode: prune the batch's saved members down to the still-selectable set
  // when the window changes. Only against a successfully loaded options list —
  // on edit mount (or after a failed fetch, when options fall back to []) pruning
  // would wipe the saved cohort, forcing a full re-select. `isSuccess`, not
  // `isFetched`: the latter is also true after an errored fetch.
  useEffect(() => {
    if (!productionRunOptionsLoaded || !isEditMode) {
      return;
    }
    const selectedIds = selectedProductionRunIdsKey
      ? selectedProductionRunIdsKey.split(",")
      : [];
    const selectableProductionRunIdSet = new Set(
      selectableProductionRunIdsKey ? selectableProductionRunIdsKey.split(",") : [],
    );
    const nextSelected = selectedIds.filter((id) =>
      selectableProductionRunIdSet.has(id),
    );
    if (nextSelected.join(",") !== selectedProductionRunIdsKey) {
      setValue("productionRunIds", nextSelected, { shouldValidate: true });
    }
  }, [
    isEditMode,
    productionRunOptionsLoaded,
    selectableProductionRunIdsKey,
    selectedProductionRunIdsKey,
    setValue,
  ]);

  // Create mode: the declared boundary derives membership, so every eligible
  // unassigned run in it is included and cannot be manually excluded.
  useEffect(() => {
    if (isEditMode || !productionRunOptionsLoaded) {
      return;
    }
    const nextSelected = selectableProductionRunIdsKey
      ? selectableProductionRunIdsKey.split(",")
      : [];
    if (nextSelected.join(",") !== selectedProductionRunIdsKey) {
      setValue("productionRunIds", nextSelected, { shouldValidate: true });
    }
  }, [
    isEditMode,
    productionRunOptionsLoaded,
    selectableProductionRunIdsKey,
    selectedProductionRunIdsKey,
    setValue,
  ]);

  const defaultSubmitLabel = isEditMode
    ? "Update credit batch"
    : "Create credit batch";

  const refuseSave = useSaveRefusal({
    control, setError, resetField, formId,
    dependents: {
      startDate: ["productionRunIds"], endDate: ["productionRunIds"],
      feedstockTypeId: ["productionRunIds"], facilityId: ["productionRunIds"],
    },
  });
  const handleFormSubmit = latched(handleSubmit((data) => {
    const sampling =
      isEditMode ||
      (showSamplingControl && methodBEligibility.data?.unsampledAllowed)
        ? data.sampling
        : "sampled";
    return onSubmit({ ...data, sampling }, refuseSave);
  }));

  return (
    <form id={formId} onSubmit={handleFormSubmit} className="space-y-20">
      <ResolvedErrorRevalidator control={control} trigger={trigger} />
      {savedMarkStays && <Notice tone="info" boxed data-record-lock-notice="certified">{CERTIFIED_MARK_LOCK_TEXT}</Notice>}
      {/* ── Batch definition ── */}
      <FormSection title="Batch definition" divider={false}>
        <FormField
          id="name"
          label="Name"
          hint={codeShownWhenBlank
            ? `Leave blank to use ${codeShownWhenBlank}.`
            : "Lists and pages show the batch code when this is blank."}
          error={errors.name?.message}
        >
          <FormInput
            id="name"
            type="text"
            autoComplete="off"
            maxLength={CREDIT_BATCH_NAME_MAX_LENGTH}
            placeholder={codeShownWhenBlank}
            disabled={isSubmitting}
            error={!!errors.name}
            {...register("name", {
              onChange: () => onClearServerError?.(),
            })}
          />
        </FormField>

        <div className="space-y-8">
          <FormEntitySelect
            control={control}
            name="feedstockTypeId"
            label="Feedstock type"
            entityType="feedstockType"
            allowEdit
            placeholder="Select feedstock type..."
            disabled={isSubmitting || membershipLocked}
            required
            filterBy={{ usage: "pyrolysis" }}
            onChange={(value, { asDefault }) => {
              onClearServerError?.();
              // A new batch proposes the feedstock's next free month, until
              // the operator has typed a date of their own.
              const proposed = !isEditMode && value && !dirtyFields.startDate && !dirtyFields.endDate
                ? windowForFeedstock?.(String(value))
                : null;
              if (!proposed) return;
              if (asDefault) {
                // The lone feedstock was picked for the operator, so its
                // window is the untouched form's baseline too.
                resetField("startDate", { defaultValue: proposed.startDate as never });
                resetField("endDate", { defaultValue: proposed.endDate as never });
              } else {
                setValue("startDate", proposed.startDate as never);
                setValue("endDate", proposed.endDate as never);
              }
            }}
          />
        </div>

        <CreditBatchSamplingControl
          visible={showSamplingControl}
          isEditMode={isEditMode}
          value={displayedSampling}
          onChange={(sampling) =>
            setValue("sampling", sampling, {
              shouldDirty: true,
              shouldTouch: true,
              shouldValidate: true,
            })
          }
          eligibility={methodBEligibility.data}
          isLoading={methodBEligibility.isLoading}
          canManage={canManage}
          disabled={isSubmitting}
          prerequisitesSetup={
            methodBEligibility.data?.productionProcessId ? (
              <MethodBPrerequisitesSetup
                key={methodBEligibility.data.productionProcessId}
                processId={methodBEligibility.data.productionProcessId}
                agreedBaselineSize={methodBEligibility.data.agreedBaselineSize}
              />
            ) : undefined
          }
        />

        <div className="grid grid-cols-1 md:grid-cols-2 gap-x-16 gap-y-16">
          <FormField
            id="startDate"
            label="Start date"
            required
            error={errors.startDate?.message}
          >
            <FormInput
              id="startDate"
              type="date"
              disabled={isSubmitting || membershipLocked}
              error={!!errors.startDate}
              {...register("startDate", {
                onChange: () => onClearServerError?.(),
              })}
            />
          </FormField>

          <FormField
            id="endDate"
            label="End date"
            required
            error={errors.endDate?.message}
          >
            <FormInput
              id="endDate"
              type="date"
              disabled={isSubmitting || membershipLocked}
              error={!!errors.endDate}
              {...register("endDate", {
                onChange: () => onClearServerError?.(),
              })}
            />
          </FormField>
        </div>

        <div className="flex flex-col gap-4">
          <div className="flex items-center gap-4">
            <label htmlFor="certified" className={cn(LABEL_HIT_AREA, "flex items-center gap-12", markBlockedReason ? "cursor-not-allowed" : "cursor-pointer")}>
              <input
                type="checkbox"
                id="certified"
                className="h-[18px] w-[18px] border border-[var(--color-border-primary)] accent-[var(--clr-dark-purple)] cursor-pointer disabled:cursor-not-allowed"
                disabled={isSubmitting || markBlockedReason !== null}
                aria-describedby={markBlockedReason ? "certified-hint" : undefined}
                {...register("certified", { onChange: () => onClearServerError?.() })}
              />
              <span className="body-medium text-[var(--color-text-primary)]">{CERTIFIED_MARK_LABEL}</span>
            </label>
            <InfoHint label={`About ${CERTIFIED_MARK_LABEL}`}>{CERTIFIED_MARK_EXPLANATION}</InfoHint>
          </div>
          {markBlockedReason && (
            <p id="certified-hint" className="body-caption text-[var(--color-text-tertiary)]">{markBlockedReason}</p>
          )}
        </div>

      </FormSection>

      {/* ── Production cohort ── */}
      <CreditBatchProductionRunsPreview
        matchingRuns={canAddRuns || savedMarkStays ? selectedRuns : typedRunOptions}
        facilityId={effectiveFacilityId || undefined}
        {...(canAddRuns
          ? {
              hint: "A Removal holds this batch, so its runs stay. Use Add run to include a missed completed run of this feedstock type within the production window.",
              removableRunIds: pendingAddedRunIds,
              onRemoveRun: undoAddedRun,
              disabled: isSubmitting,
              footer: (
                <CreditBatchAddRuns
                  runs={addableRuns}
                  facilityId={effectiveFacilityId || undefined}
                  onAdd={addRun}
                  disabled={isSubmitting}
                />
              ),
            }
          : savedMarkStays
            ? { hint: CERTIFIED_RUNS_STAY, emptyTitle: "No attached production runs", emptyDescription: null }
            : watchedCertified
              ? { hint: CERTIFIED_ATTACH_ON_SAVE, emptyDescription: null }
              : {})}
        retainedRuns={retainedProductionRunOptions}
        currentCreditBatchId={creditBatch?.id}
        isReady={isCohortReady}
        isLoading={productionRunOptionsLoading}
        isError={productionRunOptionsErrored}
        onRetry={() => refetchProductionRunOptions()}
        isRetrying={productionRunOptionsFetching}
        summary={<CohortInputLedger runs={selectedRuns} />}
      />

      {errors.productionRunIds?.message && (
        <p className="body-caption text-[var(--color-signal-red)]">
          {errors.productionRunIds.message}
        </p>
      )}

      {droppedSavedRunIds.length > 0 && (
        <Notice
          tone="warning"
          title={
            droppedSavedRunIds.length === 1
              ? "Saving removes a claimed production run from this batch"
              : `Saving removes ${droppedSavedRunIds.length} claimed production runs from this batch`
          }
        >
          {droppedSavedRunCodes.every(Boolean)
            ? `No longer in the production window: ${droppedSavedRunCodes.join(", ")}. `
            : "The edited production window no longer covers them. "}
          Restore the dates or feedstock type to keep the claims.
        </Notice>
      )}

      {/* Free-form notes trail the operational inputs and their live preview. */}
      <FormSection>
        <FormField
          id="siteManagementNotes"
          label="Notes"
          error={errors.siteManagementNotes?.message}
        >
          <FormTextarea
            id="siteManagementNotes"
            placeholder="Add optional notes about this credit batch…"
            disabled={isSubmitting}
            rows={3}
            error={!!errors.siteManagementNotes}
            {...register("siteManagementNotes")}
          />
        </FormField>
      </FormSection>

      <FormActions
        control={control}
        sticky={stickyActions}
        onCancel={onCancel}
        isSubmitting={isSubmitting}
        errorMessage={errorMessage}
        submitLabel={submitLabel}
        defaultSubmitLabel={defaultSubmitLabel}
      />
    </form>
  );
}
