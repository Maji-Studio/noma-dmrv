/**
 * ProductionRunList component
 * Main production run listing with CRUD operations, stat cards, filters, and DataTable
 */
"use client";

import { RECORD_LINKS, recordHref } from "@/lib/record-links";
import { useLinkedRecordFacility } from "@/hooks/use-linked-record-facility";
import { useState, useEffect, useRef } from "react";
import { parseAsString, useQueryState } from "nuqs";
import type { ColumnDef } from "@tanstack/react-table";
import {
  FireIcon,
  LeafIcon,
  PlusIcon,
  XIcon,
  ClockIcon,
  CheckCircleIcon,
} from "@phosphor-icons/react/dist/ssr";
import {
  useCreateProductionRun,
  useDeleteProductionRun,
  useProductionRun,
  useLinkedProductionRun,
  useProductionRuns,
  useUpdateProductionRun,
  useProductionRunStats,
} from "@/hooks/use-production-runs";
import { useCreditBatches } from "@/hooks/use-credit-batches";
import { useFacilityContext } from "@/hooks/use-facility-context";
import { useDebounce } from "@/hooks/use-debounce";
import {
  useListPagination,
  useReconcileListPage,
} from "@/hooks/use-list-pagination";
import { useCreateWithEvidence } from "@/hooks/use-create-with-evidence";
import { SelectFacilityEmptyState } from "@/components/navigation";
import { facilitiesWithLinked, linkedRecordReadOnly } from "@/lib/linked-record-read-only";
import { DataTable } from "@/components/ui/data-table";
import { ServerError } from "@/components/forms";
import { DeleteConfirmDialog } from "@/components/ui/delete-confirm-dialog";
import { InUseDeleteDialog, InUseReference } from "@/components/ui/in-use-delete-dialog";
import { ActionError } from "@/lib/action-error";
import { isInUseDeleteRefusal } from "@/lib/delete-refusal";
import { EntitySideSheet, type SideSheetMode } from "@/components/ui/entity-side-sheet";
import { StatCard } from "@/components/ui/stat-card";
import { MassPair } from "@/components/ui/mass-pair";
import { Button, EmptyState, PageHeader, RowActionsMenu } from "@/components/ui";
import { recordLockSheetProps, recordLockTitleMark, RecordLockListNotice } from "@/components/record-locks";
import { useRecordLock, useRecordLocks } from "@/hooks/use-record-locks";
import { isProductionRunOutputLocked, isRecordDeletable, isRecordEditable, type RecordLockView, type RecordLockViews } from "@/lib/record-lock-view";
import { useToast } from "@/components/ui/toast";
import { useOpenCreateIntent } from "@/hooks/use-open-create-intent";
import { EntityCertifyReadinessBadge } from "@/components/certification/entity-certify-readiness-badge";
import { deriveEntityCertifyReadiness } from "@/lib/certification/entity-readiness";
import { AffectedRecordsChip } from "@/components/ui/affected-records-chip";
import { useExactIdFilterParam } from "@/hooks/use-exact-id-filter-param";
import { formatDate, formatMassKg } from "@/lib/format-utils";
import { creditBatchOptionLabel } from "@/lib/credit-batch-option-label";
import type { SaveRefusalHandler } from "@/components/forms/use-save-refusal";
import { footerForRefusedSave } from "./production-run-refusal";
import { StaleVersionError, toDeleteErrorMessage, toSaveErrorMessage } from "@/lib/stale-version";
import { LIST_SEARCH_DEBOUNCE_MS } from "@/config/list-controls";
import { ProductionRunForm, type ProductionRunSubmitData } from "./production-run-form";
import { FailedRunUsedBy } from "./failed-run-emission-line";
import { productionRunSheetSections, RunStatusBadge } from "./production-run-read-sections";
import { ProductionIncidentTable } from "./production-incident-table";
import { ProductionSampleTable } from "./production-sample-table";
import {
  type CreateProductionRunData,
  type ProductionRunFilterData,
  type ProductionRunStatus,
} from "@/schemas/production-runs";
import type { ProductionRunWithRelations } from "@/data-access/production-runs";
import { MISSING_VALUE } from "@/lib/copy-utils";
import { formatMoisturePercent, MASS_MOISTURE_LABELS, qualifyMassLabel, RUN_OUTPUT_LABEL } from "@/lib/mass-moisture";
import { ILLUSTRATION_SIZE, ReactorArt } from "@/components/ui/illustrations";

// ============================================
// Status Badge
// ============================================

// ============================================
// Column Definitions
// ============================================

/** Run details start hidden and are added from the Columns menu. */
const PRODUCTION_RUN_COLUMNS_HIDDEN_BY_DEFAULT = {
  operator: false,
  biocharMoisturePercent: false,
  residenceTimeMinutes: false,
  electricityKwh: false,
  dieselOperationLiters: false,
  dieselGensetLiters: false,
};

const ARCHIVED_RUN_READ_ONLY = { tone: "info", message: "This production run is archived, so it is read-only." } as const;

export function productionRunRowActions({ run, lock, readOnly, onEdit, onDelete }: {
  run: ProductionRunWithRelations;
  lock: RecordLockView | undefined;
  readOnly: boolean;
  onEdit: (run: ProductionRunWithRelations) => void;
  onDelete: (runId: string) => void;
}) {
  return [
    { label: "Open details", href: recordHref("productionRun", run.id, { facilityId: run.facilityId }) },
    ...(!readOnly && isRecordEditable(lock) ? [{ label: "Edit", onSelect: () => onEdit(run) }] : []),
    ...(!readOnly && isRecordDeletable(lock) ? [{ label: "Delete", destructive: true, onSelect: () => onDelete(run.id) }] : []),
  ];
}

/**
 * A run opens read only outside the working facility, and always once archived: an exact-id
 * list holds runs archived with their facility, even while a stale working facility names it.
 */
export function isReadOnlyRun(run: Pick<ProductionRunWithRelations, "facilityId" | "archivedAt">, facilityId: string | null | undefined): boolean {
  return run.facilityId !== facilityId || run.archivedAt != null;
}

export function createColumns(
  onEdit: (run: ProductionRunWithRelations) => void,
  onDelete: (runId: string) => void,
  locks: RecordLockViews,
  /** Runs outside the working facility, or archived, only open read only: no Edit or Delete in the row menu. */
  isReadOnlyRun: (run: ProductionRunWithRelations) => boolean = () => false,
): ColumnDef<ProductionRunWithRelations>[] {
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
      accessorKey: "date",
      meta: { nowrap: true },
      header: "Date",
      cell: ({ row }) => formatDate(row.original.date),
    },
    {
      id: "reactor",
      header: "Reactor",
      accessorFn: (row) => row.reactorIdentifier ?? "",
    },
    {
      accessorKey: "totalFeedstockWetMassKg",
      header: "Feedstock wet mass",
      cell: ({ row }) => (
        <span className="font-mono">{formatMassKg(row.original.totalFeedstockWetMassKg)}</span>
      ),
    },
    {
      accessorKey: "biocharOutputKg",
      header: qualifyMassLabel(MASS_MOISTURE_LABELS.wet, RUN_OUTPUT_LABEL),
      cell: ({ row }) => (
        <span className="font-mono">{formatMassKg(row.original.biocharOutputKg)}</span>
      ),
    },
    {
      accessorKey: "biocharDryMassKg",
      header: qualifyMassLabel(MASS_MOISTURE_LABELS.dry, RUN_OUTPUT_LABEL),
      cell: ({ row }) => (
        <span className="font-mono">{formatMassKg(row.original.biocharDryMassKg)}</span>
      ),
    },
    {
      id: "operator",
      header: "Operator",
      accessorFn: (row) => row.operatorName ?? "",
      cell: ({ row }) => <span className="block max-w-xs truncate">{row.original.operatorName || MISSING_VALUE.notSet}</span>,
    },
    {
      accessorKey: "biocharMoisturePercent",
      header: qualifyMassLabel(MASS_MOISTURE_LABELS.moisture, RUN_OUTPUT_LABEL),
      cell: ({ row }) => (
        <span className="font-mono">{formatMoisturePercent(row.original.biocharMoisturePercent)}</span>
      ),
    },
    {
      accessorKey: "residenceTimeMinutes",
      header: "Residence time",
      cell: ({ row }) => (
        <span className="font-mono">
          {row.original.residenceTimeMinutes == null ? MISSING_VALUE.notRecorded : `${row.original.residenceTimeMinutes} min`}
        </span>
      ),
    },
    {
      accessorKey: "electricityKwh",
      header: "Electricity",
      cell: ({ row }) => (
        <span className="font-mono">
          {row.original.electricityKwh == null ? MISSING_VALUE.notRecorded : `${row.original.electricityKwh} kWh`}
        </span>
      ),
    },
    {
      accessorKey: "dieselOperationLiters",
      header: "Startup / plant diesel",
      cell: ({ row }) => (
        <span className="font-mono">
          {row.original.dieselOperationLiters == null ? MISSING_VALUE.notRecorded : `${row.original.dieselOperationLiters} L`}
        </span>
      ),
    },
    {
      accessorKey: "dieselGensetLiters",
      header: "Genset diesel",
      cell: ({ row }) => (
        <span className="font-mono">
          {row.original.dieselGensetLiters == null ? MISSING_VALUE.notRecorded : `${row.original.dieselGensetLiters} L`}
        </span>
      ),
    },
    {
      accessorKey: "status",
      header: "Status",
      cell: ({ row }) => <RunStatusBadge status={row.original.status} />,
    },
    {
      id: "certifyReadiness",
      header: "Certification",
      cell: ({ row }) => (
        <EntityCertifyReadinessBadge
          readiness={deriveEntityCertifyReadiness("productionRun", row.original)}
        />
      ),
    },
    {
      id: "actions",
      meta: { stickyEnd: true },
      header: "",
      cell: ({ row }) => {
        const lock = locks[row.original.id];
        const readOnlyRun = isReadOnlyRun(row.original);
        return (
          <div className="flex items-center justify-end">
            <RowActionsMenu
              label={`Actions for ${row.original.code}`}
              actions={productionRunRowActions({ run: row.original, lock, readOnly: readOnlyRun, onEdit, onDelete })}
            />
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

export function ProductionRunList() {
  // Global facility context
  const { facilityId, facilities } = useFacilityContext();
  const [focusedRunId, setFocusedRunId] = useQueryState(
    RECORD_LINKS.productionRun.param,
    parseAsString.withOptions({ shallow: true, history: "replace" }),
  );
  const [creditBatchFilterParam, setCreditBatchFilter] = useQueryState(
    "creditBatch",
    parseAsString.withOptions({ shallow: true, history: "replace" }),
  );
  const creditBatchFilter = creditBatchFilterParam ?? "";
  const {
    ids: affectedRunIds,
    normalized: affectedRunNormalized,
    clear: clearAffectedRunIds,
  } = useExactIdFilterParam();
  const handledInvalidRunIdRef = useRef<string | null>(null);

  // Filter state
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("");
  const { currentPage, pageSize, setCurrentPage, onPaginationChange } =
    useListPagination(
      `${facilityId ?? ""}:${creditBatchFilter}:${affectedRunNormalized ?? ""}`,
    );
  const debouncedSearch = useDebounce(searchQuery, LIST_SEARCH_DEBOUNCE_MS);

  // UI state
  const [sideSheet, setSideSheet] = useState<{
    entity: ProductionRunWithRelations | null;
    mode: SideSheetMode;
  } | null>(null);
  const [deleting, setDeleting] = useState<ProductionRunWithRelations | null>(null);
  const deletingRunId = deleting?.id;
  const [createError, setCreateError] = useState<string | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  // A refused delete because records still use the row: its code and the server's reason.
  const [inUseRefusal, setInUseRefusal] = useState<{ code: string; message: string; reference?: { href: string; code: string; kind: string } } | null>(null);

  const filters: Partial<ProductionRunFilterData> = {
    ids: affectedRunIds.length > 0 ? affectedRunIds : undefined,
    search: debouncedSearch || undefined,
    // Exact ids name their records, wherever they are: a run of an archived facility is not in the working facility.
    facilityId: affectedRunIds.length > 0 ? undefined : facilityId || undefined,
    creditBatchId: creditBatchFilter || undefined,
    status: (statusFilter as ProductionRunStatus) || undefined,
    page: currentPage,
    pageSize,
    sortBy: "date",
    sortOrder: "desc",
  };

  const { data: runsData, isLoading, error: fetchError } = useProductionRuns(filters, {
    enabled: !!facilityId,
  });
  const focusedNormalRun = useProductionRun(focusedRunId ?? "", !!focusedRunId);
  // The normal read hides runs archived with their facility; the separate
  // linked read opens them read only. It never authorizes a write.
  // A normal read that errored cannot supply the record even when it still
  // holds cached data, so the linked read is tried then too.
  const normalRunUsable = !!focusedNormalRun.data && !focusedNormalRun.isError;
  const needsLinkedRun = !!focusedRunId && !focusedNormalRun.isLoading && !focusedNormalRun.isFetching && !normalRunUsable;
  const focusedLinkedRun = useLinkedProductionRun(focusedRunId ?? "", needsLinkedRun);
  // Cached data from a failed normal read still beats a linked read that has none.
  const focusedRun = !needsLinkedRun || normalRunUsable || (!focusedLinkedRun.data && focusedNormalRun.data) ? focusedNormalRun : focusedLinkedRun;
  const linkedRecord = useLinkedRecordFacility(focusedRun.data, focusedRun.isLoading);
  const linkedFacilityReady = linkedRecord.ready;
  const { data: statsData, isLoading: statsLoading } = useProductionRunStats(
    facilityId || undefined,
    !!facilityId,
  );
  const { data: creditBatches } = useCreditBatches(facilityId || undefined);

  const createRun = useCreateProductionRun();
  const updateRun = useUpdateProductionRun();
  const deleteRun = useDeleteProductionRun();
  const toast = useToast();

  const runs = runsData?.items ?? [];
  const runLocks = useRecordLocks("productionRun", runs.map((run) => run.id));
  const setDeletingRunId = (id: string | null) => setDeleting(runs.find(row => row.id === id) ?? null);
  const totalPages = runsData?.totalPages ?? 0;
  useReconcileListPage({
    currentPage,
    totalPages,
    isLoading,
    setCurrentPage,
  });

  const createWithEvidence = useCreateWithEvidence({
    entityType: "production_run",
    entityNoun: "Production run",
    executeCreate: async ({ data }: { data: ProductionRunSubmitData; onRefusal: SaveRefusalHandler }) => {
      const run = await createRun.mutateAsync(data as CreateProductionRunData);
      return { entities: [run], result: run };
    },
    setError: setCreateError,
    setUpdateError,
    getCreateErrorMessage: (error, { onRefusal }) => {
      // Let the form surface an overlap conflict inline (on the start field,
      // with a link to the conflicting run); show other errors as a banner.
      return footerForRefusedSave(
        error,
        error instanceof Error ? error.message : "Production run was not created. Check the form.",
        onRefusal,
      );
    },
    unresolvedUpdateMessage:
      "Resolve or remove the failed attachment before saving this production run.",
    openEditOnFailure: (run) =>
      setSideSheet({ entity: run, mode: "edit" }),
    closeOnSuccess: () => setSideSheet(null),
    onSuccess: () =>
      toast.success("Production run created."),
  });
  const { deferredAttachments, isFlushing } = createWithEvidence;

  const handleCreate = async (data: ProductionRunSubmitData, onRefusal: SaveRefusalHandler) => {
    await createWithEvidence.handleCreate({ data, onRefusal });
  };

  const handleUpdate = async (data: ProductionRunSubmitData, onRefusal: SaveRefusalHandler) => {
    if (!sideSheet?.entity) return;
    setUpdateError(null);
    if (createWithEvidence.guardUpdate()) return;
    try {
      const { startTime, endTime } = data;
      await updateRun.mutateAsync({
        // startDate/endDate are folded into startTime/endTime by the form and
        // are stripped by the update schema.
        ...data,
        productionRunId: sideSheet.entity.id,
        expectedVersion: sideSheet.entity.version,
        startTime: startTime instanceof Date ? startTime : new Date(startTime),
        endTime:
          endTime === null
            ? null
            : endTime === undefined
              ? undefined
              : endTime instanceof Date
                ? endTime
                : new Date(endTime),
      });
      closeSideSheet();
      toast.success("Production run updated.");
    } catch (error) {
      // The side sheet stays open on every failure, so the operator's draft
      // survives an expected-version refusal untouched.
      const fallback = toSaveErrorMessage(error, "Production run was not saved. Try again.");
      setUpdateError(footerForRefusedSave(error, fallback, onRefusal));
    }
  };

  const handleDelete = (runId: string) => {
    setDeleteError(null);
    setDeletingRunId(runId);
  };

  const handleDeleteConfirm = async () => {
    if (!deleting) return;
    setDeleteError(null);
    try {
      await deleteRun.mutateAsync({ productionRunId: deleting.id, expectedVersion: deleting.version });
      if (focusedRunId === deletingRunId) {
        setFocusedRunId(null);
      }
      setDeletingRunId(null);
      toast.success("Production run deleted.");
    } catch (error) {
      const message = toDeleteErrorMessage(error, `Production run ${deleting.code}`, "Production run was not deleted. Try again.");
      if (isInUseDeleteRefusal(error)) {
        const blocker = error instanceof ActionError ? error.conflict : undefined;
        const reference = blocker?.entity === "biocharProduct"
          ? { href: recordHref("biocharProduct", blocker.id, { facilityId: deleting.facilityId }), code: blocker.code, kind: "biochar product" }
          : blocker?.entity === "creditBatch"
            ? { href: recordHref("creditBatch", blocker.id, { facilityId: deleting.facilityId }), code: blocker.code, kind: "credit batch" }
            : undefined;
        setInUseRefusal({ code: deleting.code, message, reference });
        setDeletingRunId(null);
        return;
      }
      if (error instanceof StaleVersionError) setDeleting(null);
      setDeleteError(message);
    }
  };

  const openCreate = () => {
    createRun.startDraft();
    setFocusedRunId(null);
    setCreateError(null);
    setUpdateError(null);
    createWithEvidence.reset();
    setSideSheet({ entity: null, mode: "create" });
  };
  const openView = (run: ProductionRunWithRelations) => { setFocusedRunId(run.id); setSideSheet({ entity: run, mode: "view" }); };
  const openEdit = (run: ProductionRunWithRelations) => { setCreateError(null); setUpdateError(null); createWithEvidence.reset(); setSideSheet({ entity: run, mode: "edit" }); };
  const closeSideSheet = () => {
    setFocusedRunId(null);
    setSideSheet(null);
    setCreateError(null);
    setUpdateError(null);
    createWithEvidence.reset();
  };
  useOpenCreateIntent(openCreate);

  const clearFilters = () => {
    setSearchQuery("");
    setStatusFilter("");
    setCreditBatchFilter(null);
    void clearAffectedRunIds();
    setCurrentPage(1);
  };
  const hasActiveFilters =
    searchQuery ||
    statusFilter ||
    creditBatchFilter ||
    affectedRunIds.length > 0;

  // Edit and the side sheet only handle the working facility's runs; an exact-id list can hold others.
  const columns = createColumns(openEdit, handleDelete, runLocks.locks, (run) => isReadOnlyRun(run, facilityId));

  useEffect(() => {
    if (!focusedRunId) {
      handledInvalidRunIdRef.current = null;
      return;
    }
    if (focusedRun.isLoading || focusedRun.isFetching || focusedRun.isPending) return;
    // The linked read is the fallback for an errored normal read: wait for it before calling the link invalid.
    if (needsLinkedRun && (focusedLinkedRun.isLoading || focusedLinkedRun.isFetching || focusedLinkedRun.isPending)) return;
    if (handledInvalidRunIdRef.current === focusedRunId) return;

    if (focusedRun.isError || (focusedRun.isSuccess && !focusedRun.data)) {
      handledInvalidRunIdRef.current = focusedRunId;
      toast.error("Linked production run could not be opened");
      setFocusedRunId(null);
    }
  }, [
    facilityId,
    focusedRun.data,
    focusedRun.isError,
    focusedRun.isFetching,
    focusedRun.isLoading,
    focusedRun.isPending,
    focusedRun.isSuccess,
    focusedRunId,
    focusedLinkedRun.isFetching,
    focusedLinkedRun.isLoading,
    focusedLinkedRun.isPending,
    needsLinkedRun,
    setFocusedRunId,
    toast,
  ]);

  const deepLinkedSideSheet =
    focusedRunId &&
    focusedRun.data &&
    linkedFacilityReady
      ? ({ entity: focusedRun.data, mode: "view" } as const)
      : null;
  const localSideSheet = sideSheet?.entity?.facilityId && sideSheet.entity.facilityId !== facilityId ? null : sideSheet;
  // A row the operator opened shows at once; only a link waits for its facility.
  const displaySideSheet = focusedRunId && !linkedFacilityReady && !localSideSheet ? null : localSideSheet ?? deepLinkedSideSheet;
  const { lock: sheetLock, status: sheetLockStatus, retry: retrySheetLock, retrying: sheetLockRetrying } = useRecordLock("productionRun", displaySideSheet?.entity?.id);

  const confirmCreateClose = () =>
    createWithEvidence.confirmClose(displaySideSheet?.mode === "create");
  const attemptCloseSideSheet = () => {
    if (confirmCreateClose()) closeSideSheet();
  };

  const handleModeChange = (mode: SideSheetMode) => {
    if (!displaySideSheet?.entity) return;
    setCreateError(null);
    setUpdateError(null);
    setSideSheet({ entity: displaySideSheet.entity, mode });
  };

  // Derived values for the side sheet
  const sideSheetOpen = !!displaySideSheet;
  const sideSheetMode = displaySideSheet?.mode ?? "create";
  const sideSheetEntity = displaySideSheet?.entity ?? null;
  const sideSheetTitle =
    sideSheetMode === "create" ? "Create production run" : sideSheetEntity?.code ?? "";

  const sideSheetSubtitle =
    sideSheetMode === "create"
      ? undefined
      : sideSheetEntity
        ? formatDate(sideSheetEntity.date)
        : undefined;

  // A link into an archived facility opens its record read only, over the
  // "Select a facility" empty state too when no facility is active.
  // An archived run stays read only even before the facility read settles.
  const sheetReadOnly = linkedRecordReadOnly(linkedRecord, sideSheetEntity, "production run")
    ?? (sideSheetEntity?.archivedAt ? ARCHIVED_RUN_READ_ONLY : undefined);
  // With no working facility only a read-only link opens the sheet; create
  // needs a facility. The sheet stays mounted so it slides in as elsewhere.
  const sideSheetAllowed = !!facilityId || !!linkedRecord.readOnly;
  const sideSheetElement = (
    <EntitySideSheet
      numberedSections
      open={sideSheetAllowed && sideSheetOpen}
      onOpenChange={(open) => !open && closeSideSheet()}
      onCloseAttempt={confirmCreateClose}
      mode={sideSheetMode}
      onModeChange={handleModeChange}
      title={sideSheetTitle}
      subtitle={sideSheetSubtitle}
      {...recordLockSheetProps({ record: { kind: "productionRun", id: displaySideSheet?.entity?.id }, lock: sheetLock, status: sheetLockStatus, retry: retrySheetLock, retrying: sheetLockRetrying, inUseLocksNothing: !isProductionRunOutputLocked(sheetLock), usedBy: <FailedRunUsedBy lock={sheetLock} run={displaySideSheet?.entity} /> })}
      canEdit={isRecordEditable(sheetLock)}
      editLabel="Edit production run"
      readOnly={sheetReadOnly}
      size="wide"
      sections={sideSheetEntity ? productionRunSheetSections(sideSheetEntity, facilitiesWithLinked(facilities, linkedRecord)) : undefined}
    >
      <ProductionRunForm
        key={sideSheetEntity?.id ?? "create"}
        productionRun={sideSheetEntity ?? undefined}
        lock={sheetLock}
        onSubmit={sideSheetEntity && sideSheetMode === "edit" ? handleUpdate : handleCreate}
        onCancel={attemptCloseSideSheet}
        isSubmitting={createRun.isPending || updateRun.isPending || isFlushing}
        errorMessage={createError || updateError || undefined}
        submitLabel={sideSheetEntity && sideSheetMode === "edit" ? "Save changes" : "Create production run"}
        deferredAttachments={deferredAttachments}
      >
        {sideSheetEntity && sideSheetMode === "edit" ? (
          <>
            <ProductionSampleTable facilityId={sideSheetEntity.facilityId} productionRunId={sideSheetEntity.id} />
            <ProductionIncidentTable
              productionRunId={sideSheetEntity.id}
              facilityId={sideSheetEntity.facilityId}
              defaultReactorId={sideSheetEntity.reactorId}
              defaultOperatorId={sideSheetEntity.operatorId}
            />
          </>
        ) : null}
      </ProductionRunForm>
    </EntitySideSheet>
  );

  if (!facilityId) {
    return (
      <div className="container-max page-shell">
        <PageHeader
          area="records"
          title="Production runs"
        />
        <SelectFacilityEmptyState description="Choose a facility from the sidebar to view its production runs." />
        {sideSheetElement}
      </div>
    );
  }

  if (fetchError) {
    return (
      <div className="container-max py-32">
        <ServerError message={fetchError.message || "The production runs could not be loaded. Refresh the page and try again."} />
      </div>
    );
  }

  return (
    <div className="container-max page-shell">
      <PageHeader
        area="records"
        title="Production runs"
        actions={
          <Button variant="primary" onClick={openCreate}>
            <PlusIcon size={20} weight="bold" />
            New production run
          </Button>
        }
      />

      {/* Stat Cards: working-facility totals, so they step aside while the list shows exact ids */}
      {affectedRunIds.length === 0 && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-24">
          <StatCard title="Total runs" value={statsData?.totalRuns ?? 0} icon={<FireIcon size={24} weight="bold" />} isLoading={statsLoading} />
          <StatCard
            title="Biochar output"
            value={
              <MassPair
                wetKg={statsData?.totalBiocharKg ?? null}
                dryKg={statsData?.totalBiocharDryKg ?? null}
              />
            }
            valueLayout="breakdown"
            icon={<LeafIcon size={24} weight="bold" />}
            isLoading={statsLoading}
          />
          <StatCard title="Running" value={statsData?.runningCount ?? 0} icon={<ClockIcon size={24} weight="bold" />} isLoading={statsLoading} />
          <StatCard title="Completed" value={statsData?.completedCount ?? 0} icon={<CheckCircleIcon size={24} weight="bold" />} isLoading={statsLoading} />
        </div>
      )}

      <RecordLockListNotice read={runLocks} />

      {/* Data Table */}
      <DataTable
        defaultColumnVisibility={PRODUCTION_RUN_COLUMNS_HIDDEN_BY_DEFAULT}
        columns={columns}
        data={runs}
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
        aria-label="Production runs"
        isLoading={isLoading}
        hoverable
        onRowClick={(row) => openView(row)}
        getRowHref={(row) => recordHref("productionRun", row.id, { facilityId: row.facilityId })}
        emptyMessage={
          <EmptyState
            padding="md"
            icon={creditBatchFilter || hasActiveFilters ? <FireIcon size={48} /> : <ReactorArt size={ILLUSTRATION_SIZE.empty} />}
            title={
              creditBatchFilter
                ? "No production runs in this credit batch"
                : hasActiveFilters
                  ? "No production runs found"
                  : "No production runs yet"
            }
            description={hasActiveFilters ? "Try adjusting your search or filters." : "A production run is one pyrolysis batch, turning feedstock into biochar."}
            action={
              !hasActiveFilters ? (
                <Button variant="primary" onClick={openCreate}>
                  <PlusIcon size={20} weight="bold" />
                  Create your first production run
                </Button>
              ) : undefined
            }
          />
        }
      >
        <DataTable.Toolbar>
          <div className="flex w-full flex-col gap-8 sm:flex-1 sm:flex-row sm:items-center">
            {affectedRunIds.length > 0 && (
              <AffectedRecordsChip
                count={affectedRunIds.length}
                singular="production run"
                plural="production runs"
                className="shrink-0 self-start sm:self-auto"
              />
            )}
            <DataTable.Search
              placeholder="Search production runs..."
              aria-label="Search production runs"
            />
          </div>
          <DataTable.Controls>
            <DataTable.FilterSelect
              value={creditBatchFilter}
              onChange={(event) => {
                setCreditBatchFilter(event.target.value || null);
                setCurrentPage(1);
              }}
              aria-label="Filter production runs by credit batch"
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
              onChange={(e) => { setStatusFilter(e.target.value); setCurrentPage(1); }}
              aria-label="Filter production runs by status"
            >
              <option value="">All statuses</option>
              <option value="running">Running</option>
              <option value="complete">Complete</option>
              <option value="failed">Failed</option>
              <option value="cancelled">Cancelled</option>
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

      {deleteError && !deleting && <ServerError message={deleteError} />}

      {inUseRefusal && (
        <InUseDeleteDialog label={inUseRefusal.code} onClose={() => setInUseRefusal(null)}>
          <p>{inUseRefusal.message}</p>
          {inUseRefusal.reference && <InUseReference {...inUseRefusal.reference} />}
        </InUseDeleteDialog>
      )}

      <DeleteConfirmDialog
        isOpen={!!deletingRunId}
        title="Delete production run"
        message="Are you sure you want to delete this production run? This action cannot be undone."
        onConfirm={handleDeleteConfirm}
        onCancel={() => { setDeletingRunId(null); setDeleteError(null); }}
        isPending={deleteRun.isPending}
        errorMessage={deleteError ?? undefined}
      />

      {sideSheetElement}
    </div>
  );
}
