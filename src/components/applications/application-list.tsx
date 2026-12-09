"use client";

import { recordHref, APPLICATION_DEEP_LINK_PARAM } from "@/lib/record-links";
import { useLinkedRecordFacility } from "@/hooks/use-linked-record-facility";
/**
 * ApplicationList component
 * Displays application records in a DataTable with create/edit/delete
 * Includes stat cards, search, and pagination
 */
import { CertificationScopeHeader } from "@/components/certification/certification-scope-header";
import { EntityCertifyReadinessBadge } from "@/components/certification/entity-certify-readiness-badge";
import { ServerError } from "@/components/forms";
import type { SaveRefusalHandler } from "@/components/forms/use-save-refusal";
import { SelectFacilityEmptyState } from "@/components/navigation";
import { useLinkedApplicationDelivery } from "@/hooks/use-linked-application-delivery";
import { linkedRecordReadOnly } from "@/lib/linked-record-read-only";
import { Button, EmptyState, PageHeader, RowActionsMenu } from "@/components/ui";
import { recordLockSheetProps, recordLockTitleMark, RecordLockListNotice } from "@/components/record-locks";
import { useRecordLock, useRecordLocks } from "@/hooks/use-record-locks";
import { isRecordDeletable, isRecordEditable, type RecordLockViews } from "@/lib/record-lock-view";
import { DataTable } from "@/components/ui/data-table";
import { DeleteConfirmDialog } from "@/components/ui/delete-confirm-dialog";
import { EntitySideSheet, type SideSheetMode } from "@/components/ui/entity-side-sheet";
import { MassPair } from "@/components/ui/mass-pair";
import { StatCard } from "@/components/ui/stat-card";
import { DRY_BIOCHAR_LABEL, WET_PRODUCT_LABEL } from "@/components/biochar-products/product-composition-components";
import { StatusBadge } from "@/components/ui/status-badge";
import { useToast } from "@/components/ui/toast";
import { LIST_SEARCH_DEBOUNCE_MS } from "@/config/list-controls";
import type { Application } from "@/db/schema/application";
import type { ApplicationListItem } from "@/data-access/applications";
import { applicationKeys } from "@/hooks/application-query-keys";
import {
  useApplicationDeliveryOptions,
  useApplications,
  useApplicationStats,
  useCreateApplication,
  useDeleteApplication,
  useUpdateApplication,
} from "@/hooks/use-applications";
import { useCreateWithEvidence } from "@/hooks/use-create-with-evidence";
import { useCreditBatches } from "@/hooks/use-credit-batches";
import { useDebounce } from "@/hooks/use-debounce";
import { useFacilityContext } from "@/hooks/use-facility-context";
import { useRecordCertificationLock } from "@/hooks/use-record-certification-lock";
import {
  useListPagination,
  useReconcileListPage,
} from "@/hooks/use-list-pagination";
import { APPLICATION_EVIDENCE_RULE_SPEC } from "@/lib/certification/application-evidence";
import { deriveEntityCertifyReadiness } from "@/lib/certification/entity-readiness";
import { MISSING_VALUE } from "@/lib/copy-utils";
import { AffectedRecordsChip } from "@/components/ui/affected-records-chip";
import { useExactIdFilterParam } from "@/hooks/use-exact-id-filter-param";
import { useOpenCreateIntent } from "@/hooks/use-open-create-intent";
import { formatCalendarDate } from "@/lib/format-utils";
import { creditBatchOptionLabel } from "@/lib/credit-batch-option-label";
import {
  isStaleVersionFailure,
  STALE_VERSION_MESSAGE,
  toDeleteErrorMessage,
  toSaveErrorMessage,
} from "@/lib/stale-version";
import type { ApplicationFormData } from "@/schemas/applications";
import { applicationEvidenceMethods, applicationStatuses, formatApplicationEvidenceMethod, formatApplicationMethod, formatApplicationStatus, type ApplicationEvidenceMethod, type ApplicationMethod, type ApplicationStatus } from "@/schemas/applications";
import { LeafIcon, MapPinIcon, PlusIcon, XIcon } from "@phosphor-icons/react/dist/ssr";
import { useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { parseAsString, useQueryState } from "nuqs";
import { useEffect, useRef, useState } from "react";
import { ApplicationForm } from "./application-form";
import { applicationSheetSections, deliveryWithOrderLabel } from "./application-read-sections";
import { applicationTonsToKg, formatApplicationKgFromTons, formatFieldSizeHa, type ApplicationDeliveryOption } from "./mass-utils";

/** Record details an operator can add from the Columns menu. */
const APPLICATION_COLUMNS_HIDDEN_BY_DEFAULT = {
  deliveryCode: false,
  cropType: false,
  fieldIdentifier: false,
};

// ============================================
// Column Definitions
// ============================================

function createColumns(
  onEdit: (application: ApplicationListItem) => void,
  onDelete: (applicationId: string) => void,
  locks: RecordLockViews,
): ColumnDef<ApplicationListItem>[] {
  return [
    {
      accessorKey: "code",
      meta: { nowrap: true, recordLink: true, recordLinkBefore: recordLockTitleMark(locks) },
      header: "Code",
      cell: ({ row }) => (
        <span className="font-medium text-[var(--clr-dark-purple)]">{row.original.code}</span>
      ),
    },
    {
      accessorKey: "applicationDate",
      meta: { nowrap: true },
      header: "Date",
      cell: ({ row }) => (
        <span>{formatCalendarDate(row.original.applicationDate)}</span>
      ),
    },
    {
      accessorKey: "deliveryCode",
      meta: { nowrap: true },
      header: "Delivery",
      cell: ({ row }) => <span>{deliveryWithOrderLabel(row.original)}</span>,
    },
    {
      id: "customer",
      header: "Customer / location",
      accessorFn: (row) => `${row.customerName ?? ""} ${row.locationName ?? ""}`.trim(),
      cell: ({ row }) => {
        const { customerName, locationName } = row.original;
        return (
          <div className="flex flex-col">
            <span className="text-[var(--color-text-primary)]">
              {/* A delivery without an order has no customer: the relation was never chosen. */}
              {customerName ?? MISSING_VALUE.notSet}
            </span>
            {locationName && (
              <span className="text-[var(--text-s)] text-[var(--color-text-tertiary)]">{locationName}</span>
            )}
          </div>
        );
      },
    },
    {
      accessorKey: "biocharAppliedTons",
      header: "Biochar product applied (kg)",
      cell: ({ row }) => (
        <span className="font-mono">
          {formatApplicationKgFromTons(row.original.biocharAppliedTons)}
        </span>
      ),
    },
    {
      accessorKey: "biocharAppliedDryTons",
      header: "Dry biochar applied (kg)",
      cell: ({ row }) => (
        <span className="font-mono">
          {formatApplicationKgFromTons(row.original.biocharAppliedDryTons)}
        </span>
      ),
    },
    {
      accessorKey: "fieldSizeHa",
      header: "Field size",
      cell: ({ row }) => (
        <span className="font-mono">{formatFieldSizeHa(row.original.fieldSizeHa)}</span>
      ),
    },
    {
      accessorKey: "cropType",
      header: "Crop type",
      cell: ({ row }) => <span className="block max-w-xs truncate">{row.original.cropType ?? MISSING_VALUE.notRecorded}</span>,
    },
    {
      accessorKey: "fieldIdentifier",
      header: "Field identifier",
      cell: ({ row }) => <span className="block max-w-xs truncate">{row.original.fieldIdentifier ?? MISSING_VALUE.notRecorded}</span>,
    },
    {
      accessorKey: "applicationMethodType",
      header: "Method",
      cell: ({ row }) => (
        <span>
          {row.original.applicationMethodType
            ? formatApplicationMethod(row.original.applicationMethodType as ApplicationMethod)
            : MISSING_VALUE.notRecorded}
        </span>
      ),
    },
    {
      accessorKey: "evidenceMethod",
      header: "Evidence",
      cell: ({ row }) => (
        <span>
          {formatApplicationEvidenceMethod(
            (row.original.evidenceMethod ?? "location") as ApplicationEvidenceMethod,
          )}
        </span>
      ),
    },
    {
      accessorKey: "status",
      header: "Status",
      cell: ({ row }) => <StatusBadge status={row.original.status} />,
    },
    {
      id: "certifyReadiness",
      header: () => <CertificationScopeHeader />,
      cell: ({ row }) => (
        <EntityCertifyReadinessBadge
          readiness={deriveEntityCertifyReadiness("application", row.original)}
          readyLabel="Fields complete"
          readinessNoun="application fields"
        />
      ),
    },
    {
      id: "actions",
      meta: { stickyEnd: true },
      header: "",
      cell: ({ row }) => {
        const lock = locks[row.original.id];
        // A Removal of any kind refuses the delete; a Sent one refuses edits.
        const actions = [
          ...(isRecordEditable(lock) ? [{ label: "Edit", onSelect: () => onEdit(row.original) }] : []),
          ...(isRecordDeletable(lock) ? [{ label: "Delete", destructive: true, onSelect: () => onDelete(row.original.id) }] : []),
        ];
        return (
          <div className="flex items-center justify-end">
            {actions.length > 0 && <RowActionsMenu label={`Actions for ${row.original.code}`} actions={actions} />}
          </div>
        );
      },
      enableSorting: false,
    },
  ];
}

// ============================================
// Component
// ============================================

interface ApplicationListProps {
  deliveries?: ApplicationDeliveryOption[];
}

export function ApplicationList({ deliveries = [] }: ApplicationListProps) {
  const { facilityId: contextFacilityId, selectedFacility } = useFacilityContext();
  const [creditBatchFilterParam, setCreditBatchFilter] = useQueryState(
    "creditBatch",
    parseAsString.withOptions({ shallow: true, history: "replace" }),
  );
  const creditBatchFilter = creditBatchFilterParam ?? "";
  const {
    ids: affectedApplicationIds,
    normalized: affectedApplicationNormalized,
    clear: clearAffectedApplicationIds,
  } = useExactIdFilterParam();
  // Facility durability tier (ADR 0021). Soil temperature is a 200-year-only
  // input, so the form section and detail row are hidden under 1000-year.
  // Fall back to 200-year while facility context resolves: showing the field
  // for a 1000-year facility is recoverable; hiding it for a 200-year one
  // suppresses a required protocol input.
  const durabilityOption = selectedFacility?.durabilityOption ?? "200_year";

  // Side sheet state
  const [sideSheet, setSideSheet] = useState<{
    entity: ApplicationListItem | null;
    mode: SideSheetMode;
  } | null>(null);
  const [deletingApplicationId, setDeletingApplicationId] = useState<string | null>(null);
  const [deletingVersion, setDeletingVersion] = useState<number | null>(null);

  // `?application=<id>` opens that application's view sheet, mirroring
  // `?delivery=` on the delivery list. The row is read through the exact-id
  // filter so the sheet gets the same list item shape a row click passes.
  const [focusedApplicationId, setFocusedApplicationId] = useQueryState(
    APPLICATION_DEEP_LINK_PARAM,
    parseAsString.withOptions({ shallow: true, history: "replace" }),
  );
  const focusedQueryEnabled = !!focusedApplicationId;
  // An application whose facility was archived is read too, and opens read only.
  const focusedApplication = useApplications(
    focusedApplicationId
      ? { ids: [focusedApplicationId], includeArchived: true }
      : undefined,
    { enabled: focusedQueryEnabled },
  );
  const focusedApplicationItem =
    focusedApplication.data?.items.find((item) => item.id === focusedApplicationId) ?? null;
  const linkedRecord = useLinkedRecordFacility(focusedApplicationItem, focusedApplication.isLoading);
  const linkedFacilityReady = linkedRecord.ready;
  const focusedApplicationMissing =
    focusedQueryEnabled &&
    !focusedApplication.isLoading &&
    (focusedApplication.error != null || focusedApplicationItem == null);
  const localSideSheet = sideSheet?.entity?.facilityId && sideSheet.entity.facilityId !== contextFacilityId ? null : sideSheet;
  // A row the operator opened shows at once; only a link waits for its facility.
  const displaySideSheet = focusedApplicationId && !linkedFacilityReady && !localSideSheet ? null :
    localSideSheet ??
    (linkedFacilityReady && focusedApplicationItem ? { entity: focusedApplicationItem, mode: "view" as const } : null);

  const applicationLock = useRecordCertificationLock("application", displaySideSheet?.entity?.id);
  const { lock: sheetLock, status: sheetLockStatus, retry: retrySheetLock, retrying: sheetLockRetrying } = useRecordLock("application", displaySideSheet?.entity?.id);

  // Error state
  const [createError, setCreateError] = useState<string | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // Server-backed list controls
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<ApplicationStatus | "">("");
  const [evidenceFilter, setEvidenceFilter] = useState<ApplicationEvidenceMethod | "">("");
  const { currentPage, pageSize, setCurrentPage, onPaginationChange } =
    useListPagination(
      `${contextFacilityId ?? ""}:${creditBatchFilter}:${affectedApplicationNormalized ?? ""}`,
    );
  const debouncedSearch = useDebounce(searchQuery, LIST_SEARCH_DEBOUNCE_MS);

  // Data fetching
  const { data: applications, isLoading, error } = useApplications(
    contextFacilityId
      ? {
          facilityId: contextFacilityId,
          creditBatchId: creditBatchFilter || undefined,
          ids:
            affectedApplicationIds.length > 0
              ? affectedApplicationIds
              : undefined,
          search: debouncedSearch || undefined,
          status: statusFilter || undefined,
          evidenceMethod: evidenceFilter || undefined,
          page: currentPage,
          pageSize,
        }
      : undefined,
    { enabled: !!contextFacilityId },
  );
  const { data: scopedDeliveries } = useApplicationDeliveryOptions(
    contextFacilityId ?? undefined,
    { enabled: !!contextFacilityId },
  );
  const { data: creditBatches } = useCreditBatches(
    contextFacilityId ?? undefined,
  );
  const createApplication = useCreateApplication();
  const updateApplication = useUpdateApplication();
  const deleteApplication = useDeleteApplication();
  const toast = useToast();
  const queryClient = useQueryClient();

  // The exact-id read answers an unknown id with an empty page rather than an
  // error, so the effect can see "missing" again before the cleared param
  // lands. Report each linked id once.
  const reportedMissingIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!focusedApplicationMissing || reportedMissingIdRef.current === focusedApplicationId) return;
    reportedMissingIdRef.current = focusedApplicationId;
    void setFocusedApplicationId(null);
    toast.error("Linked application could not be opened");
  }, [focusedApplicationId, focusedApplicationMissing, setFocusedApplicationId, toast]);
  const createWithEvidence = useCreateWithEvidence({
    entityType: "application",
    entityNoun: "Application",
    executeCreate: async ({ data }: { data: ApplicationFormData; onRefusal: SaveRefusalHandler }) => {
      const result = await createApplication.mutateAsync(data);
      if (result.success === false) {
        throw new Error(result.error || "Application was not created. Check the form.");
      }
      const createdApplication: ApplicationListItem = {
        ...result.data,
        facilityId: contextFacilityId ?? "",
        deliveryCode: deliveryOptions.find(option => option.id === data.deliveryLineId)?.code ?? "",
        orderCode: deliveryOptions.find(option => option.id === data.deliveryLineId)?.orderCode ?? null,
        allocationShares: [],
        heldOutOfCredits: false,
        customerName: null,
        locationName: null,
        durabilityOption,
        // Optimistic placeholder only, replaced when the list query returns the
        // authoritative count. The count is informational evidence health and
        // does not block certification, so a stale value here is harmless.
        evidenceGapCount:
          APPLICATION_EVIDENCE_RULE_SPEC.paths.boundary.length,
      };
      return { entities: [createdApplication], result };
    },
    setError: setCreateError,
    setUpdateError,
    getCreateErrorMessage: (error, { onRefusal }) => {
      return onRefusal(error, error instanceof Error ? error.message : "Application was not created. Check the form.");
    },
    unresolvedUpdateMessage:
      "Resolve or remove the failed attachments before saving this application.",
    openEditOnFailure: (application) =>
      setSideSheet({ entity: application, mode: "edit" }),
    closeOnSuccess: () => setSideSheet(null),
    onFlushSuccess: () => {
      // The create mutation invalidates before evidence lands; recount after
      // the flush so readiness reflects the uploaded evidence.
      void queryClient.invalidateQueries({ queryKey: applicationKeys.lists() });
    },
    onSuccess: () => toast.success("Application created."),
  });
  const { deferredAttachments, isFlushing } = createWithEvidence;

  // Handlers
  const handleCreate = (data: ApplicationFormData, onRefusal: SaveRefusalHandler) =>
    createWithEvidence.handleCreate({ data, onRefusal });

  const handleUpdate = async (data: ApplicationFormData, onRefusal: SaveRefusalHandler, onCommitted: (record: Application) => void) => {
    if (!displaySideSheet?.entity) return;
    const applicationId = displaySideSheet.entity.id;
    setUpdateError(null);
    // Still guards on failed or in-flight attachments, as every other list
    // does. It does not block held files, which the flush below sends: an
    // edited boundary arrives as a held .geojson with no entity to attach to
    // until the update has run.
    if (createWithEvidence.guardUpdate()) return;
    try {
      const result = await updateApplication.mutateAsync({
        applicationId,
        // The version the side sheet opened on, never a refetched one, so a
        // concurrent edit is refused instead of silently overwritten (#768).
        expectedVersion: displaySideSheet.entity.version,
        ...data,
      });
      if (result.success) {
        if (deferredAttachments.hasHeld) {
          const flushResult = await createWithEvidence.runWhileFlushing(() =>
            deferredAttachments.flush("application", applicationId),
          );
          if (!flushResult.ok) {
            // The update itself committed, so the still-open sheet has to adopt
            // the version and form defaults it wrote, preserving typed input.
            // Leaving the opened-on snapshot in place
            // would get the operator's next Save refused as stale against
            // their own write (#768).
            // A move to another order or delivery carries that line's labels, which the write does not return.
            const moved = deliveryOptions.find((option) => option.id === result.data.deliveryLineId);
            const saved = moved ? { ...result.data, deliveryCode: moved.code, orderCode: moved.orderCode ?? null } : result.data;
            onCommitted({ ...displaySideSheet.entity, ...saved });
            setSideSheet((prev) =>
              prev?.entity && prev.entity.id === applicationId
                ? { ...prev, entity: { ...prev.entity, ...saved } }
                : prev,
            );
            setUpdateError(
              `Application updated, but ${flushResult.failed.length} ${
                flushResult.failed.length === 1
                  ? "attachment"
                  : "attachments"
              } failed to upload.`,
            );
            return;
          }
          void queryClient.invalidateQueries({
            queryKey: applicationKeys.lists(),
          });
        }
        createWithEvidence.reset();
        void setFocusedApplicationId(null);
        setSideSheet(null);
        toast.success("Application updated.");
      } else {
        // The side sheet stays open on every failure, so the operator's draft
        // survives an expected-version refusal untouched. This hook answers
        // with the result instead of throwing, so the refusal is read off it.
        setUpdateError(
          isStaleVersionFailure(result)
            ? STALE_VERSION_MESSAGE
            : result.error || "Application was not saved. Try again.",
        );
      }
    } catch (error) {
      setUpdateError(onRefusal(error, toSaveErrorMessage(error, "Application was not saved. Try again.")));
    }
  };

  const handleDelete = (applicationId: string) => {
    const row = (items).find((item) => item.id === applicationId);
    if (!row) return;
    setDeletingVersion(row.version);
    setDeletingApplicationId(applicationId);
  };

  const handleDeleteConfirm = async () => {
    if (!deletingApplicationId || deletingVersion === null) return;
    setDeleteError(null);
    try {
      const result = await deleteApplication.mutateAsync({ applicationId: deletingApplicationId, expectedVersion: deletingVersion });
      if (result.success) {
        setDeletingApplicationId(null);
        toast.success("Application deleted.");
      } else {
        setDeleteError(result.error || "Application was not deleted. Try again.");
      }
    } catch (error) {
      setDeleteError(toDeleteErrorMessage(error, "Application", "Application was not deleted. Try again."));
    }
  };

  const openCreate = () => {
    createApplication.startDraft();
    void setFocusedApplicationId(null);
    setCreateError(null);
    setUpdateError(null);
    createWithEvidence.reset();
    setSideSheet({ entity: null, mode: "create" });
  };
  // A create link (`?create=true`, e.g. from the dashboard) opens this sheet.
  useOpenCreateIntent(openCreate);
  const openView = (application: ApplicationListItem) => {
    void setFocusedApplicationId(application.id);
    setSideSheet({ entity: application, mode: "view" });
  };
  const openEdit = (application: ApplicationListItem) => { setCreateError(null); setUpdateError(null); createWithEvidence.reset(); setSideSheet({ entity: application, mode: "edit" }); };
  const closeSideSheet = () => {
    void setFocusedApplicationId(null);
    setSideSheet(null);
    setCreateError(null);
    setUpdateError(null);
    createWithEvidence.reset();
  };

  const confirmCreateClose = () =>
    createWithEvidence.confirmClose(displaySideSheet?.mode === "create");
  const attemptCloseSideSheet = () => {
    if (confirmCreateClose()) closeSideSheet();
  };

  // Memoize columns
  const items = applications?.items ?? [];
  const applicationLocks = useRecordLocks("application", items.map((item) => item.id));
  const columns = createColumns(openEdit, handleDelete, applicationLocks.locks);
  const deliveryOptions = scopedDeliveries ?? deliveries;
  const totalPages = applications?.totalPages ?? 0;
  useReconcileListPage({
    currentPage,
    totalPages,
    isLoading,
    setCurrentPage,
  });
  const { data: statsData, isLoading: statsLoading, isError: statsError } = useApplicationStats(contextFacilityId || undefined, { enabled: !!contextFacilityId });

  const hasActiveFilters =
    !!searchQuery ||
    !!statusFilter ||
    !!evidenceFilter ||
    !!creditBatchFilter ||
    affectedApplicationIds.length > 0;
  const clearFilters = () => {
    setSearchQuery("");
    setStatusFilter("");
    setEvidenceFilter("");
    setCreditBatchFilter(null);
    void clearAffectedApplicationIds();
    setCurrentPage(1);
  };

  // Derived values for the side sheet
  const sideSheetOpen = !!displaySideSheet;
  const fieldsEditable = !displaySideSheet?.entity || applicationLock.data === false;
  const sideSheetMode = displaySideSheet?.mode === "edit" && !fieldsEditable ? "view" : displaySideSheet?.mode ?? "create";
  // The stored entity is a snapshot from when the sheet opened; prefer the
  // refreshed row from the list query so evidence-driven readiness changes
  // show while the sheet stays open. Fall back to the snapshot for rows the
  // list has not caught up with yet (e.g. just-created applications).
  const sideSheetEntity = displaySideSheet?.entity
    ? (items.find((item) => item.id === displaySideSheet.entity?.id) ??
      displaySideSheet.entity)
    : null;

  const sideSheetTitle =
    sideSheetMode === "create" ? "Create application" : sideSheetEntity?.code ?? "";

  const sideSheetSubtitle =
    sideSheetMode === "create"
      ? undefined
      : sideSheetEntity
        ? formatCalendarDate(sideSheetEntity.applicationDate)
        : undefined;
  // An archived facility's delivery is not among the working facility's options:
  // its linked read serves the read-only view and never feeds the form.
  const archivedLink = linkedRecord.readOnly?.reason === "archived" && sideSheetEntity?.facilityId === linkedRecord.readOnly.facilityId;
  const archivedDeliveryRead = useLinkedApplicationDelivery(sideSheetEntity?.id ?? "", archivedLink);
  const archivedDelivery = archivedDeliveryRead.data;
  const sideSheetDelivery = sideSheetEntity
    ? archivedLink
      ? archivedDelivery ?? undefined
      : deliveryOptions.find((delivery) => delivery.id === sideSheetEntity.deliveryLineId)
    : undefined;

  // A link into an archived facility opens its record read only, over the
  // "Select a facility" empty state too when no facility is active.
  const sheetReadOnly = linkedRecordReadOnly(linkedRecord, sideSheetEntity, "application");
  // With no working facility only a read-only link opens the sheet; create
  // needs a facility. The sheet stays mounted so it slides in as elsewhere.
  const sideSheetAllowed = !!contextFacilityId || !!linkedRecord.readOnly;
  const sideSheetElement = (
    <EntitySideSheet
      numberedSections
      open={sideSheetAllowed && sideSheetOpen}
      onOpenChange={(open) => !open && closeSideSheet()}
      onCloseAttempt={confirmCreateClose}
      mode={sideSheetMode}
      onModeChange={(mode) =>
        setSideSheet(displaySideSheet ? { ...displaySideSheet, mode } : null)
      }
      title={sideSheetTitle}
      subtitle={sideSheetSubtitle}
      canEdit={fieldsEditable && isRecordEditable(sheetLock)}
      {...recordLockSheetProps({ record: { kind: "application", id: displaySideSheet?.entity?.id }, lock: sheetLock, status: sheetLockStatus, retry: retrySheetLock, retrying: sheetLockRetrying })}
      editLabel="Edit application"
      readOnly={sheetReadOnly}
      size="wide"
      sections={sideSheetEntity ? applicationSheetSections(sideSheetEntity, { delivery: sideSheetDelivery, deliveryRead: archivedLink ? archivedDeliveryRead : undefined, lock: applicationLock, durabilityOption, readOnly: !!sheetReadOnly }) : undefined}
    >
      <ApplicationForm
        key={sideSheetEntity?.id ?? "create"}
        application={sideSheetEntity ?? undefined}
        lock={sheetLock}
        deliveries={deliveryOptions}
        durabilityOption={durabilityOption}
        onSubmit={sideSheetEntity && sideSheetMode === "edit" ? handleUpdate : handleCreate}
        onCancel={attemptCloseSideSheet}
        isSubmitting={createApplication.isPending || updateApplication.isPending || isFlushing}
        errorMessage={createError || updateError || undefined}
        deferredAttachments={deferredAttachments}
      />
    </EntitySideSheet>
  );

  if (!contextFacilityId) {
    return (
      <div className="container-max page-shell">
        <PageHeader
          area="records"
          title="Applications"
        />
        <SelectFacilityEmptyState description="Choose a facility from the sidebar to view its applications." />
        {sideSheetElement}
      </div>
    );
  }

  if (error) {
    return (
      <div className="container-max py-32">
        <ServerError message={error.message || "The applications could not be loaded. Refresh the page and try again."} />
      </div>
    );
  }

  return (
    <div className="container-max page-shell">
      <PageHeader
        area="records"
        title="Applications"
        actions={
          <Button variant="primary" onClick={openCreate}>
            <PlusIcon size={18} weight="bold" />
            New application
          </Button>
        }
      />

      {/* Stat Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-24">
        <StatCard
          title="Total applications"
          value={statsData?.totalApplications ?? 0}
          description="All applications in this facility"
          icon={<MapPinIcon size={24} weight="bold" />}
          isLoading={statsLoading}
          isError={statsError}
        />
        <StatCard
          title="Applied mass"
          value={
            <MassPair
              wetKg={applicationTonsToKg(statsData?.totalBiocharAppliedTons)}
              dryKg={applicationTonsToKg(statsData?.totalBiocharAppliedDryTons)}
              wetLabel={WET_PRODUCT_LABEL}
              dryLabel={DRY_BIOCHAR_LABEL}
            />
          }
          valueLayout="breakdown"
          description="Only applications marked Applied"
          icon={<LeafIcon size={24} weight="bold" />}
          isLoading={statsLoading}
          isError={statsError}
        />
      </div>

      <RecordLockListNotice read={applicationLocks} />

      {/* Data Table */}
      <DataTable
        defaultColumnVisibility={APPLICATION_COLUMNS_HIDDEN_BY_DEFAULT}
        columns={columns}
        data={items}
        enableSorting={false}
        enablePagination
        manualPagination
        pageCount={totalPages}
        pageSize={pageSize}
        pageIndex={currentPage - 1}
        globalFilter={searchQuery}
        onGlobalFilterChange={(value) => {
          setSearchQuery(value);
          setCurrentPage(1);
        }}
        onPaginationChange={onPaginationChange}
        aria-label="Applications"
        isLoading={isLoading}
        hoverable
        onRowClick={(row) => openView(row)}
        getRowHref={(row) => recordHref("application", row.id, { facilityId: contextFacilityId })}
        emptyMessage={
          <EmptyState
            padding="md"
            icon={<MapPinIcon size={48} />}
            title={
              creditBatchFilter
                ? "No applications in this credit batch"
                : hasActiveFilters
                ? "No applications match"
                : "No applications yet"
            }
            description={
              creditBatchFilter
                ? "No applications trace to this batch. Create one or review the batch period and linked production runs."
                : hasActiveFilters
                ? "Try adjusting or clearing the filters."
                : "A field application records where and when biochar was spread."
            }
            action={
              !hasActiveFilters ? (
                <Button variant="primary" onClick={openCreate}>
                  <PlusIcon size={18} weight="bold" />
                  Create your first field application
                </Button>
              ) : undefined
            }
          />
        }
      >
        <DataTable.Toolbar>
          {affectedApplicationIds.length > 0 && (
            <AffectedRecordsChip
                count={affectedApplicationIds.length}
                singular="application"
                plural="applications"
              />
          )}
          <DataTable.Search
            placeholder="Search applications..."
            aria-label="Search applications"
          />
          <DataTable.Controls>
            <DataTable.FilterSelect
              value={creditBatchFilter}
              onChange={(event) => {
                setCreditBatchFilter(event.target.value || null);
                setCurrentPage(1);
              }}
              aria-label="Filter by credit batch"
            >
              <option value="">All credit batches</option>
              {creditBatches?.map((batch) => (
                <option key={batch.id} value={batch.id}>
                  {creditBatchOptionLabel(batch)}
                </option>
              ))}
            </DataTable.FilterSelect>
            <DataTable.FilterSelect
              value={statusFilter}
              onChange={(event) => {
                setStatusFilter(event.target.value as ApplicationStatus | "");
                setCurrentPage(1);
              }}
              aria-label="Filter by status"
            >
              <option value="">All statuses</option>
              {applicationStatuses.map((status) => (
                <option key={status} value={status}>
                  {formatApplicationStatus(status)}
                </option>
              ))}
            </DataTable.FilterSelect>
            <DataTable.FilterSelect
              value={evidenceFilter}
              onChange={(event) => {
                setEvidenceFilter(
                  event.target.value as ApplicationEvidenceMethod | "",
                );
                setCurrentPage(1);
              }}
              aria-label="Filter by evidence method"
            >
              <option value="">All evidence</option>
              {applicationEvidenceMethods.map((method) => (
                <option key={method} value={method}>
                  {formatApplicationEvidenceMethod(method)}
                </option>
              ))}
            </DataTable.FilterSelect>
            {hasActiveFilters && (
              <Button variant="noOutline" size="small" onClick={clearFilters}>
                <XIcon size={16} weight="bold" />
                Clear
              </Button>
            )}
            <DataTable.ColumnVisibility />
          </DataTable.Controls>
        </DataTable.Toolbar>
        <DataTable.Pagination />
      </DataTable>

      {/* Delete Confirmation Dialog */}
      <DeleteConfirmDialog
        isOpen={!!deletingApplicationId}
        title="Delete application"
        message="Are you sure you want to delete this application? This action cannot be undone."
        onConfirm={handleDeleteConfirm}
        onCancel={() => {
          setDeletingApplicationId(null);
          setDeleteError(null);
        }}
        isPending={deleteApplication.isPending}
        errorMessage={deleteError ?? undefined}
      />

      {sideSheetElement}
    </div>
  );
}
