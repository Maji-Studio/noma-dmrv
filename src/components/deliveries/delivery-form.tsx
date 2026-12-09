/**
 * DeliveryForm component
 * One trip to one customer location, carrying one or more orders. Each order
 * takes one source bin, a wet mass and a moisture (see DeliveryLineItem).
 * Dry biochar is allocated server-side from the linked product.
 */
"use client";

import { useQueryClient } from "@tanstack/react-query";
import { GRAMS_PER_KG } from "@/lib/calculations/gram-allocation";
import { totalDeliveryWetKg } from "@/lib/delivery-wet-mass";
import { useLatchedSubmit } from "@/hooks/use-latched-submit";
import { useSaveRefusal, type SaveRefusalHandler } from "@/components/forms/use-save-refusal";
import { deliveryAfterDistanceFill } from "@/lib/delivery-distance-refresh";
import { useDeliveryWithRelations } from "@/hooks/use-deliveries";
import { openKgOf } from "@/lib/delivery-line-prefill";
import { nullableNumericValue } from "@/lib/form-utils";
import { useId, useState } from "react";

import { RecordCreditBatchLine } from "@/components/credit-batches/record-credit-batch-line";
import type { RecordCreditBatchPreviewInput } from "@/schemas/record-credit-batches";
import { EntitySelect, FormActions, FormEntitySelect, FormField, FormSection, FormSpine, makeCertFieldStatus, resolveCertFieldStatus, ResolvedErrorRevalidator } from "@/components/forms";
import { EventTimeInput } from "@/components/forms/event-time-input";
import { VehicleQuickAddDialog } from "@/components/forms/entity-select/vehicle-quick-add-dialog";
import { useQuickAddDialog } from "@/components/forms/entity-select";
import type { EntityOption } from "@/components/forms/entity-select/types";
import { Notice } from "@/components/ui/notice";
import { DiscardChangesDialog } from "@/components/ui/discard-changes-dialog";
import { ActionableFocusTarget } from "@/components/ui/actionable-focus-target";
import { TransportRoutePreview } from "@/components/transport-legs";
import type { Delivery } from "@/db/schema";
import type { DeliveryLineWithNames } from "@/data-access/deliveries";
import { useClearOnDependencyChange } from "@/hooks/use-clear-on-dependency-change";
import { DistanceOverrideField } from "@/components/transport-legs/distance-override-field";
import { DistanceDriftAction, SAVE_BEFORE_REFRESH_REASON } from "@/components/transport-legs/transport-distance-drift";
import { distanceOverridePatch, emptyToNullSource, hasSavedOverride, isOverrideLockRefusal, overrideDistanceError } from "@/components/transport-legs/distance-override";
import { savedDeliveryDistanceKm } from "@/lib/calculations/transport-leg";
import { customerLocationDistanceLink } from "@/lib/location-distance-links";
import type { UseDeferredAttachmentsResult } from "@/hooks/use-deferred-attachments";
import { useFacility } from "@/hooks/use-facilities";
import { useFacilityClock, useFacilityContext } from "@/hooks/use-facility-context";
import { useOrdersForSelect, useOrderWithRelations } from "@/hooks/use-orders";
import { useDeliveryDestinations } from "@/hooks/use-customers";
import type { EntityFocusTarget } from "@/lib/entity-deep-link";
import { isRecordFieldLocked, type RecordLockView } from "@/lib/record-lock-view";
import { DELIVERY_REFUSAL_ALIASES, deliveryFormSchema, type DeliveryFormData } from "@/schemas/deliveries";
import type { DistanceSourceValue } from "@/schemas/distance-source";
import type { z } from "zod";
import { zodResolver } from "@hookform/resolvers/zod";
import { CalendarIcon, MapPinIcon } from "@phosphor-icons/react/dist/ssr";
import { useFieldArray, useForm, useWatch } from "react-hook-form";
import { DeliveryEvidenceSection } from "./delivery-trailing-sections";
import { DeliveryLineItem, isDeliveryCertifyField, type DeliveryOrder } from "./delivery-line-item";
import type { DeliveryDrawPreview } from "./delivery-form-types";
import { DeliveryOrdersSection } from "./delivery-orders-section";
import { outputStockKeys } from "@/hooks/output-stock-query-keys";
import type { DeliveryLineData } from "./delivery-form-types";
import { useDeliveryLineRegistry } from "./use-delivery-line-registry";

const SET_VALUE_OPTS = {
  shouldDirty: true,
  shouldTouch: true,
  shouldValidate: true,
} as const;

/** The override fields: reset together on a refusal, cleared together with the override. */
const OVERRIDE_FIELDS = ["distanceKmOverride", "distanceSource", "distanceNote"] as const;
/** The fields of one order a refusal or a failed check can name; the row holding the first one opens. */
const LINE_FIELDS = ["orderId", "storageLocationId", "deliveredWetMassKg", "moisturePercent", "sources"] as const;
const ROUTE_EMPTY = "Select a customer location and an order to see the route.";
const FIRST_ORDER = 0;
const UNNAMED_LOCATION = "Unnamed location";

const NO_SAVED_LINES: readonly DeliveryLineWithNames[] = [];

/** The trip's credit batch preview: one new order's own, or every order's once each has a bin. */
function tripCreditBatchPreview(orders: readonly (DeliveryDrawPreview | null)[]): RecordCreditBatchPreviewInput | null {
  if (orders.length === 0 || orders.some((order) => order === null)) return null;
  const draws = orders as DeliveryDrawPreview[];
  const [only] = draws;
  return draws.length === 1 && "bin" in only ? { kind: "delivery", ...only } : { kind: "delivery-trip", draws };
}

const BLANK_LINE = {
  orderId: "",
  storageLocationId: "",
  deliveredWetMassKg: null,
  moisturePercent: "" as number | string | undefined,
  sources: undefined as DeliveryLineData["sources"],
};

/**
 * "Customer · Location". On a phone the location alone, so the picker never
 * truncates, unless the customer must stay: another customer has a location of
 * the same name, or the picker is locked (a saved delivery, which cannot be
 * opened to check). Then both names stay and the label wraps.
 */
function LocationLabel({ option, parts, keepCustomer }: { option: EntityOption; parts: ReadonlyMap<string, { customer: string | null; location: string; shared?: boolean }>; keepCustomer: boolean }) {
  const known = parts.get(option.id);
  if (!known) return <span className="truncate">{option.name}</span>;
  const both = keepCustomer || known.shared;
  return (
    <span className={both ? "min-w-0 max-sm:whitespace-normal max-sm:break-words sm:truncate" : "min-w-0 truncate"}>
      {known.customer && <span className={both ? undefined : "hidden sm:inline"}>{known.customer} · </span>}
      {known.location}
    </span>
  );
}

interface DeliveryFormProps {
  /** Existing delivery data for editing (undefined for create mode) */
  delivery?: Delivery & {
    lines: DeliveryLineWithNames[];
    customerName?: string | null;
    destinationName?: string | null;
    destinationGpsLatitude?: number | null;
    destinationGpsLongitude?: number | null;
  };
  /** Form submission handler */
  onSubmit: (data: DeliveryFormData, onRefusal: SaveRefusalHandler, expectedVersion?: number) => Promise<void> | void;
  /** Cancel button handler */
  onCancel?: () => void;
  /** Whether the form is currently submitting */
  isSubmitting?: boolean;
  /** Submission-level error shown with the action footer */
  errorMessage?: string;
  /** Custom label for the submit button */
  submitLabel?: string;
  deferredAttachments?: UseDeferredAttachmentsResult;
  focusTarget?: EntityFocusTarget | null;
  /** The saved delivery's lock: a Sent delivery that may still get its first vehicle locks every other field. */
  lock?: RecordLockView;
  /** A refresh from location saved a new version: reopen the form on it; resolves once the sheet holds it. */
  onDistanceRefreshed?: () => Promise<void>;
}

export function DeliveryForm({ delivery, onSubmit, onCancel, isSubmitting = false, errorMessage, submitLabel, deferredAttachments, focusTarget, lock, onDistanceRefreshed }: DeliveryFormProps) {
  const latched = useLatchedSubmit();
  const refreshedDelivery = useDeliveryWithRelations(delivery?.id ?? "");
  const distanceRecord = delivery ? deliveryAfterDistanceFill(delivery, refreshedDelivery.data) : undefined;
  const isEditMode = !!delivery;
  // Update-input names, as the server's record lock knows them.
  const vehicleOnly = isEditMode && lock?.level === "sent" && lock.canAssignDeliveryVehicle === true;
  const locked = (field: string) => vehicleOnly && isRecordFieldLocked(lock, field);
  const formId = useId();
  const vehicleDialog = useQuickAddDialog();
  const { facilityId: contextFacilityId } = useFacilityContext();
  const formFacilityId = delivery?.facilityId ?? contextFacilityId;
  const deliveryClock = useFacilityClock(formFacilityId);
  const { data: formFacility } = useFacility(formFacilityId ?? "");

  // The orders the picker offers, with what each has delivered on other deliveries. It also backs the
  // location picker and the stored-distance prefill below.
  const { data: ordersData, isLoading: ordersLoading, error: ordersError } = useOrdersForSelect(formFacilityId ?? undefined, {
    enabled: !!formFacilityId,
    excludeDeliveryId: delivery?.id,
  });
  const orders: readonly DeliveryOrder[] = ordersData ?? [];
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const savedOverride = delivery
    ? { distanceKm: delivery.distanceKmOverride, source: delivery.distanceSource, note: delivery.distanceNote }
    : null;
  const [overriding, setOverriding] = useState(hasSavedOverride(savedOverride));

  const defaultValues = {
    idempotencyKey,
    basisFingerprint: "pending-preview",
    customerLocationId: delivery?.customerLocationId ?? "",
    deliveryDate: (delivery?.deliveryDate ? new Date(delivery.deliveryDate) : new Date()).toISOString(),
    status: "delivered" as const,
    lines: delivery?.lines.map((saved) => ({
      id: saved.id,
      orderId: saved.orderId,
      storageLocationId: saved.storageLocationId,
      deliveredWetMassKg: saved.deliveredWetMassKg,
      // An unknown saved reading stays unknown: a vehicle or distance edit must not ask for it.
      moisturePercent: (saved.moistureContentPercent ?? undefined) as number | string | undefined,
      sources: undefined as DeliveryLineData["sources"],
    })) ?? [],
    driverId: delivery?.driverId ?? undefined,
    vehicleId: delivery?.vehicleId ?? "",
    // Only an override is a form value; the derived distance is the recorded pair.
    distanceKmOverride: (hasSavedOverride(savedOverride) ? delivery?.distanceKmOverride : null) as number | null,
    distanceSource: (hasSavedOverride(savedOverride) ? delivery?.distanceSource : null) as DistanceSourceValue | null,
    distanceNote: delivery?.distanceNote ?? "",
  };

  const form = useForm<z.input<typeof deliveryFormSchema>, unknown, DeliveryFormData>({
    resolver: zodResolver(deliveryFormSchema),
    // onTouched so spine markers can flag errors on blur, not only on submit.
    mode: "onTouched",
    defaultValues,
  });
  const {
    register,
    control,
    trigger,
    handleSubmit,
    setValue,
    setError,
    resetField,
    clearErrors,
    getFieldState,
    getValues,
    formState: { errors, isDirty },
  } = form;
  const { fields, append, remove, replace } = useFieldArray({ control, name: "lines" });
  const keys = fields.map((field) => field.id);
  const registry = useDeliveryLineRegistry();
  const queryClient = useQueryClient();

  // CERT chips reflect the saved record (frozen), neutral while creating.
  const certStatus = makeCertFieldStatus(isEditMode ? defaultValues : undefined);
  const savedDistanceKm = distanceRecord ? savedDeliveryDistanceKm(distanceRecord) : null;

  const lines = useWatch({ control, name: "lines" }) ?? [];
  const locationId = useWatch({ control, name: "customerLocationId" }) ?? "";
  const watchDate = useWatch({ control, name: "deliveryDate" });
  const distanceKmOverride = useWatch({
    control,
    name: "distanceKmOverride",
  }) as number | null | undefined;
  const draftDistanceSource = useWatch({ control, name: "distanceSource" });

  // ---- The picked location and what it offers ----
  const locationOrders = orders.filter((order) => order.customerLocationId === locationId);
  const firstLocationOrder = locationOrders[0];
  // Every customer location, with the open orders this facility has for it, so a location with none can be
  // picked and say so. A saved delivery keeps its location, so it needs only the orders' list.
  const destinations = useDeliveryDestinations(!isEditMode);
  const locationParts = new Map<string, { customer: string | null; location: string; openOrders: number; shared?: boolean }>();
  for (const destination of destinations.data ?? []) {
    locationParts.set(destination.id, { customer: destination.customerName, location: destination.name, openOrders: 0 });
  }
  // A new delivery goes to an active location of an active customer, or to an archived one that still has an
  // open order: archiving keeps the order, so it can still be fulfilled. Orders count what is open there.
  for (const order of orders) {
    const known = locationParts.get(order.customerLocationId);
    const open = openKgOf(order) > 0 ? 1 : 0;
    if (known) known.openOrders += open;
    else if (isEditMode || open) locationParts.set(order.customerLocationId, { customer: order.customerName, location: order.destinationName ?? UNNAMED_LOCATION, openOrders: open });
  }
  if (delivery && !locationParts.has(delivery.customerLocationId)) {
    locationParts.set(delivery.customerLocationId, { customer: delivery.customerName ?? null, location: delivery.destinationName ?? UNNAMED_LOCATION, openOrders: 0 });
  }
  const customersByName = Map.groupBy([...locationParts.values()], (parts) => parts.location);
  for (const parts of locationParts.values()) {
    parts.shared = new Set(customersByName.get(parts.location)?.map((other) => other.customer)).size > 1;
  }
  const locationOptions: EntityOption[] = [...locationParts].map(([id, parts]) => ({
    id, code: "", name: [parts.customer, parts.location].filter(Boolean).join(" · "),
    subtitle: parts.openOrders === 0 && !isEditMode ? "No open orders" : undefined,
  }));
  const locationName = locationParts.get(locationId)?.location;
  const onListIds = new Set(lines.map((line) => line.orderId));
  // An empty row already waits for one of them, so Add order is offered only while another row could be filled.
  const blankRows = lines.filter((line) => !line.orderId).length;
  const openOrderCount = Math.max(0, locationOrders.filter((order) => openKgOf(order) > 0 && !onListIds.has(order.id)).length - blankRows);

  const destinationName = delivery?.destinationName ?? firstLocationOrder?.destinationName ?? null;
  // Clearing an override restores the recorded pair snapshot (GLOSSARY).
  const storedDistanceKm = distanceRecord ? distanceRecord.recordedDistanceKm ?? null : firstLocationOrder?.destinationDistanceKm ?? null;
  const storedDistanceSource = distanceRecord ? distanceRecord.recordedDistanceSource ?? null : firstLocationOrder?.destinationDistanceSource ?? null;

  // The trip's effective distance, resolved like the saved route: a delivery
  // can document the stored route without overriding its distance.
  const effectiveDistanceKm = overriding ? (distanceKmOverride ?? null) : storedDistanceKm;
  const effectiveDraftDistanceSource: DistanceSourceValue | null = overriding
    ? (draftDistanceSource ?? "manual")
    : delivery?.distanceSource === "document" ? "document" : storedDistanceSource;
  // The repair link needs the order's customer; load it only when the pair is missing.
  const { data: orderRelations } = useOrderWithRelations(firstLocationOrder?.id ?? "", !!firstLocationOrder && storedDistanceKm == null);
  const customerLocationRepairHref = orderRelations && formFacilityId
    ? customerLocationDistanceLink({ facilityId: formFacilityId, partyId: orderRelations.customerId, locationId: orderRelations.customerLocationId })
    : null;

  const startOverride = () => {
    setOverriding(true);
    setValue("distanceKmOverride", null, SET_VALUE_OPTS);
    setValue("distanceSource", "manual", { shouldDirty: true });
  };
  const clearOverride = () => {
    setOverriding(false);
    clearErrors([...OVERRIDE_FIELDS]);
    setValue("distanceKmOverride", null, { shouldDirty: true });
    setValue("distanceSource", null, { shouldDirty: true });
    setValue("distanceNote", "", { shouldDirty: true });
  };

  // Another location invalidates a trip-specific override and its note.
  useClearOnDependencyChange(locationId, () => {
    if (overriding) clearOverride();
  });

  // ---- The Orders list: one order open at a time ----
  // A lone order starts open, so its fields are in view; a list of several starts closed.
  const [openIndex, setOpenIndex] = useState<number | null>(() => (defaultValues.lines.length === 1 ? FIRST_ORDER : null));
  const [attempted, setAttempted] = useState(false);

  // A Sent delivery that only takes its first vehicle keeps its orders as they are.
  const canAddOrder = !vehicleOnly;
  const addOrder = () => {
    if (!canAddOrder || isSubmitting) return;
    const added = getValues("lines").length;
    setOpenIndex(added);
    append({ ...BLANK_LINE });
    // The new row opens on its Order picker, the choice that unlocks the rest of it. Two frames: the row has
    // mounted and its panel has opened by the second.
    requestAnimationFrame(() => requestAnimationFrame(() => document.getElementById(`lines.${added}.orderId`)?.focus()));
  };
  const removeOrder = (index: number) => {
    // The open order stays open; an order left alone opens, so its fields stay in view.
    const remaining = lines.length - 1;
    setOpenIndex((current) => remaining === 1 ? FIRST_ORDER
      : current == null || current === index ? null
        : current > index ? current - 1 : current);
    registry.forget([keys[index]]);
    remove(index);
    // The deleted row took the focus with it: it goes to the row now at that place (or the one before). An
    // emptied list offers its own action (Add order, or Open orders); the location only when it can be changed.
    const landing = Math.min(index, remaining - 1);
    const focusLanding = () => {
      const location = document.getElementById("customerLocationId") as HTMLButtonElement | null;
      const target = landing >= 0
        ? document.querySelector<HTMLElement>(`[data-testid="delivery-order-${landing}"] button[aria-controls]`)
        : document.querySelector<HTMLElement>("[data-orders-empty-action]") ?? (location && !location.disabled ? location : null);
      target?.focus();
    };
    // Two frames: the removal has committed and the row's panels have settled by the second.
    requestAnimationFrame(() => requestAnimationFrame(focusLanding));
  };
  // A delivery goes to one location: a new location drops the orders of the old one, and opens an empty order.
  // Orders already picked are not dropped silently: the operator confirms first.
  const [pendingLocationId, setPendingLocationId] = useState<string | null>(null);
  const enteredOrderCount = lines.filter((line) => line.orderId).length;
  const changeLocation = (nextId: string) => {
    // The same location again keeps the orders entered for it.
    if (nextId === locationId) return;
    if (getValues("lines").some((line) => line.orderId)) setPendingLocationId(nextId);
    else applyLocation(nextId);
  };
  const applyLocation = (nextId: string) => {
    setValue("customerLocationId", nextId, SET_VALUE_OPTS);
    const hasOpenOrders = orders.some((order) => order.customerLocationId === nextId && openKgOf(order) > 0);
    registry.forget(keys);
    replace(nextId && hasOpenOrders ? [{ ...BLANK_LINE }] : []);
    setOpenIndex(nextId && hasOpenOrders ? FIRST_ORDER : null);
    clearErrors("lines");
  };

  /** Opens the first order that holds an error, so a refusal or a failed check is in view. */
  const openFirstOrderWithError = () => {
    const count = getValues("lines").length;
    for (let index = 0; index < count; index++) {
      if (LINE_FIELDS.some((field) => getFieldState(`lines.${index}.${field}`).error)) {
        setOpenIndex(index);
        return;
      }
    }
  };

  const dateChanged = isEditMode && !!watchDate && new Date(String(watchDate)).getTime() !== new Date(delivery.deliveryDate).getTime();
  const gate = registry.gateFor(keys);
  const lineStatuses = keys.map((key) => registry.statusOf(key));
  const prefillGuard = { begin: registry.beginPrefill, isCurrent: registry.isCurrentPrefill };
  const submitDisabled = !locationId || gate.submitDisabled;
  // The trip load is known once every order's wet mass is: a partial sum would read as measured.
  const lineKgs = lines.map((line) => Number(line.deliveredWetMassKg));
  const tripLoadKg = lines.length > 0 && lineKgs.every((kg) => Number.isFinite(kg) && kg > 0 && kg <= Number.MAX_SAFE_INTEGER / GRAMS_PER_KG)
    ? totalDeliveryWetKg(lineKgs.map((kg) => ({ deliveredWetMassKg: kg })))
    : null;
  // A refusal caused by the new time alone belongs under the date, not a mass.
  const notes = registry.notesFor(keys);
  const stockLocked = isEditMode && !!notes.lockedReason;
  const deliveryDateError = errors.deliveryDate?.message ?? notes.dateBlockingMessage;

  const defaultSubmitLabel = isEditMode ? "Update delivery" : "Create delivery";
  // Beside Save, the batches of all the trip's orders once: a saved delivery reads its saved batches until an
  // order is added, removed or its stock changes; then, like a new one, each order's draw is planned after
  // the orders above it on its bin, as the save draws them, and an order the save leaves posted keeps its own.
  const keptIds = new Set(lines.map((line) => line.id).filter(Boolean));
  const draftChanged = !isEditMode || lines.some((line) => !line.id) || lineStatuses.some((status) => status?.stockChanged)
    || (delivery?.lines ?? []).some((saved) => !keptIds.has(saved.id));
  // A bin posted again waits for its history (the restore movement): the line says so instead of asking for a bin.
  const creditBatchWait = lineStatuses.find((status) => status?.creditBatchWait)?.creditBatchWait;
  const incompleteSharedBin = lines.some((line, i) => line.storageLocationId && !lineStatuses[i]?.request
    && lines.some((other, j) => j !== i && other.storageLocationId === line.storageLocationId));
  const footerCreditBatch = draftChanged && incompleteSharedBin && !creditBatchWait
    ? <RecordCreditBatchLine kind="delivery" preview={null} waiting={{ state: "incompleteSharedBin" }} />
    : draftChanged
    ? <RecordCreditBatchLine kind="delivery" preview={tripCreditBatchPreview(lineStatuses.map((status) => status?.creditBatchPreview ?? null))} facilityId={formFacilityId}
      waiting={creditBatchWait === "error" ? { state: "error", retry: () => void queryClient.invalidateQueries({ queryKey: [...outputStockKeys.all, "history"] }) }
        : creditBatchWait ? { state: "pending" } : undefined} />
    : <RecordCreditBatchLine kind="delivery" id={delivery?.id} facilityId={formFacilityId} />;

  // A refused override edit goes back to the saved override as a whole, and the panel follows it.
  const restoreSavedOverride = () => {
    setOverriding(hasSavedOverride(savedOverride));
    for (const name of OVERRIDE_FIELDS) resetField(name);
  };
  const refuseWithFields = useSaveRefusal({
    control, setError, formId, aliases: DELIVERY_REFUSAL_ALIASES,
    resetField: (field) => {
      if ((OVERRIDE_FIELDS as readonly string[]).includes(field)) restoreSavedOverride();
      else {
        // A refused mass, moisture, bin or sources puts that order's saved values and sub-bin readings back.
        // The rows shift when an order above is removed, so the saved values come from the row's own saved
        // line, not from the defaults at its position.
        const line = /^lines\.(\d+)\.(deliveredWetMassKg|moisturePercent|sources|storageLocationId)$/.exec(field);
        if (!line) {
          resetField(field);
          return;
        }
        const index = Number(line[1]);
        const name = line[2] as "deliveredWetMassKg" | "moisturePercent" | "sources" | "storageLocationId";
        const saved = defaultValues.lines.find((candidate) => candidate.id === getValues(`lines.${index}.id`));
        if (saved && saved === defaultValues.lines[index]) resetField(field);
        else if (saved) setValue(`lines.${index}.${name}`, saved[name] as never);
        // Every saved line's sources default to none, so this reset holds at any position.
        resetField(`lines.${index}.sources`);
        registry.submitFor(keys[index])?.restoreDraw();
      }
    },
    isChanged: (field) => {
      const line = /^lines\.(\d+)\.deliveredWetMassKg$/.exec(field);
      return !!line && !!registry.statusOf(keys[Number(line[1])])?.drawChanged;
    },
  });
  const refuseSave: SaveRefusalHandler = (error, fallback) => {
    if (isOverrideLockRefusal(error, OVERRIDE_FIELDS)) restoreSavedOverride();
    const footer = refuseWithFields(error, fallback);
    openFirstOrderWithError();
    return footer;
  };
  const submitDelivery = latched(handleSubmit(async (data) => {
    if (!gate.canSave) return;
    const submitted = { overriding, distanceKm: data.distanceKmOverride, source: data.distanceSource, note: data.distanceNote };
    const overrideError = overrideDistanceError(submitted);
    if (overrideError) {
      setError("distanceKmOverride", { type: "manual", message: overrideError }, { shouldFocus: true });
      return;
    }
    const patch = distanceOverridePatch(savedOverride, submitted, { routeChanged: false });
    const distanceFields = { distanceKmOverride: patch.distanceKm, distanceSource: patch.source, distanceNote: patch.note };
    // A failed save needs no refetch here: the host reports the error and the
    // mutation hooks invalidate `outputStockKeys.all`, which refreshes each order's preview.
    const savedLines = data.lines.map((draft, index) => registry.submitFor(keys[index])?.payload(draft) ?? draft);
    await onSubmit({ ...data, ...distanceFields, basisFingerprint: undefined, lines: savedLines, idempotencyKey }, refuseSave, distanceRecord?.version);
  }, openFirstOrderWithError));

  return (
    <div className="space-y-20">
      <FormSpine control={control}>
      <form id={formId} onSubmit={(event) => {
        setAttempted(true);
        const missing = lineStatuses.findIndex(status => status && !status.canSave && !status.submitDisabled && !status.request);
        if (missing >= 0) setOpenIndex(missing);
        for (const key of keys) registry.submitFor(key)?.beginSubmit();
        return submitDelivery(event);
      }} className="space-y-20">
      <ResolvedErrorRevalidator control={control} trigger={trigger} />
      {stockLocked && <Notice tone="info">{notes.lockedReason}</Notice>}
      <FormSection
        title="Delivery information"
        icon={<CalendarIcon size={14} weight="bold" />}
        fields={["customerLocationId", "deliveryDate"]}
      >
        {/* The destination comes first: the Orders list offers only this location's open orders.
            A saved delivery keeps its location, so it reads as fixed. */}
        <FormField id="customerLocationId" label="Customer location" required error={errors.customerLocationId?.message}>
          <EntitySelect
            id="customerLocationId"
            fieldName="customerLocationId"
            optionLabel="customer location"
            placeholder="Select customer location..."
            alwaysShowSearch
            disabled={isSubmitting || !formFacilityId}
            selectionLocked={isEditMode}
            options={locationOptions}
            isLoading={ordersLoading || destinations.isLoading}
            loadError={ordersError ?? destinations.error}
            formatSelectedLabel={(option) => <LocationLabel option={option} parts={locationParts} keepCustomer={isEditMode} />}
            emptyHint={{
              message: "A delivery fulfils an order. Record the customer order first.",
              href: formFacilityId ? `/orders?facility=${encodeURIComponent(formFacilityId)}` : "/orders",
              linkLabel: "Open orders",
            }}
            value={locationId}
            error={!!errors.customerLocationId}
            onChange={(id) => changeLocation(id ?? "")}
          />
        </FormField>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-x-16 gap-y-20">
          <FormField id="deliveryDate" label="Delivery date and time" error={deliveryDateError} required cue={deliveryClock.hint}>
            <EventTimeInput control={control} name="deliveryDate" id="deliveryDate" timeZone={deliveryClock.timeZone} disabled={isSubmitting || stockLocked || locked("deliveryDate")} />
          </FormField>
        </div>
      </FormSection>

      <DeliveryOrdersSection
        location={locationId ? { id: locationId, name: locationName ?? destinationName ?? "this location" } : undefined}
        orderCount={fields.length}
        openOrderCount={openOrderCount}
        ordersHref={formFacilityId ? `/orders?facility=${encodeURIComponent(formFacilityId)}` : "/orders"}
        tripLoadKg={tripLoadKg}
        error={attempted ? errors.lines?.message ?? errors.lines?.root?.message : undefined}
        canAdd={canAddOrder}
        addDisabled={isSubmitting}
        onAdd={addOrder}
      >
        {fields.map((field, index) => (
          <DeliveryLineItem
            key={field.id}
            index={index}
            fieldId={field.id}
            form={form}
            orders={orders}
            ordersLoading={ordersLoading}
            ordersError={ordersError}
            facilityId={formFacilityId}
            locationId={locationId}
            deliveryDate={watchDate}
            timeZone={deliveryClock.timeZone}
            isEditMode={isEditMode}
            savedLine={delivery?.lines.find((saved) => saved.id === lines[index]?.id)}
            savedLines={delivery?.lines ?? NO_SAVED_LINES}
            dateChanged={dateChanged}
            lines={lines}
            lineStatuses={lineStatuses}
            latestStatusAt={registry.latestStatusAt}
            open={openIndex === index}
            // A stock refusal disables Save too, so a closed order holding one says to open it.
            hasError={!!errors.lines?.[index] || !!lineStatuses[index]?.stockBlocked}
            panelId={`${formId}-order-${index}`}
            isSubmitting={isSubmitting}
            linesLocked={vehicleOnly}
            attempted={attempted}
            onToggle={() => setOpenIndex(openIndex === index ? null : index)}
            onRemove={() => removeOrder(index)}
            report={registry.report}
            prefillGuard={prefillGuard}
          />
        ))}
      </DeliveryOrdersSection>

      {/* Transport Section */}
      <FormSection
        title="Transport"
        icon={<MapPinIcon size={14} weight="bold" />}
        fields={[
          "vehicleId",
          "distanceKmOverride",
          "distanceSource",
          "distanceNote",
        ]}
      >
        {/* The vehicle type picks the template line that carries this delivery's transport legs. */}
        <FormEntitySelect
          control={control}
          name="vehicleId"
          label="Vehicle"
          entityType="vehicle"
          allowEdit
          placeholder="Select vehicle..."
          required
          certifyRequired={isDeliveryCertifyField("vehicleId")}
          certifyStatus={certStatus("vehicleId")}
          disabled={isSubmitting}
          allowCreate
          alwaysShowSearch
          createLabel="Add new vehicle"
          onCreateNew={() => vehicleDialog.open()}
          autoSelectSingle={false}
        />
        <ActionableFocusTarget
          target="transport-route"
          activeTarget={focusTarget}
          actionLabel="Complete the saved transport route information"
        >
          <DistanceOverrideField
            id="distanceKmOverride"
            certifyRequired={isDeliveryCertifyField("distanceKmOverride")}
            certifyStatus={resolveCertFieldStatus(isEditMode && distanceRecord ? true : undefined, savedDistanceKm != null)}
            sourceId="distanceSource"
            noteId="distanceNote"
            hint="The one-way distance from this facility to the delivery's customer location. Override it when this trip took a different route."
            overriding={overriding}
            onOverride={startOverride}
            onClear={clearOverride}
            derived={{ distanceKm: storedDistanceKm, source: storedDistanceSource }}
            // A new delivery reads the pair from the order list; claim nothing until it loads.
            pending={!distanceRecord && !!locationId && ordersData === undefined}
            locationName={destinationName}
            awaitingMessage={locationId ? null : "Select a customer location to load its distance."}
            repairHref={customerLocationRepairHref}
            footer={delivery && !vehicleOnly && !hasSavedOverride(savedOverride) ? (
              <DistanceDriftAction
                target={{ entityType: "delivery", entityId: delivery.id }}
                recordCode={delivery.code}
                disabledReason={isDirty ? SAVE_BEFORE_REFRESH_REASON : null}
                onRefreshed={() => onDistanceRefreshed?.()}
              />
            ) : undefined}
            distanceRegistration={register("distanceKmOverride", { setValueAs: nullableNumericValue })}
            sourceRegistration={register("distanceSource", { setValueAs: emptyToNullSource })}
            noteRegistration={register("distanceNote")}
            source={draftDistanceSource}
            notePlaceholder="e.g., detour via the coastal road due to a bridge closure"
            errors={{
              distanceKm: errors.distanceKmOverride?.message,
              source: errors.distanceSource?.message,
              note: errors.distanceNote?.message,
            }}
            disabled={isSubmitting || locked("distanceKmOverride")}
          />
        </ActionableFocusTarget>
        <TransportRoutePreview
          entityType="biochar"
          originName={formFacility?.name}
          destinationName={destinationName}
          originPoint={{ lat: formFacility?.gpsLatitude ?? null, lng: formFacility?.gpsLongitude ?? null }}
          destinationPoint={{
            lat: delivery?.destinationGpsLatitude ?? firstLocationOrder?.destinationGpsLatitude ?? null,
            lng: delivery?.destinationGpsLongitude ?? firstLocationOrder?.destinationGpsLongitude ?? null,
          }}
          distanceKm={effectiveDistanceKm}
          distanceSource={effectiveDraftDistanceSource}
          loadMassKg={tripLoadKg != null && tripLoadKg > 0 ? tripLoadKg : null}
          emptyMessage={ROUTE_EMPTY}
        />
      </FormSection>

      </form>

      <DeliveryEvidenceSection
        delivery={delivery}
        isEditMode={isEditMode}
        deferredAttachments={deferredAttachments}
        isSubmitting={isSubmitting || vehicleOnly}
        focusTarget={focusTarget}
      />
      </FormSpine>

      <FormActions
        control={control}
        formId={formId}
        onCancel={onCancel}
        isSubmitting={isSubmitting}
        errorMessage={errorMessage}
        submitDisabled={submitDisabled}
        submitLabel={submitLabel}
        defaultSubmitLabel={defaultSubmitLabel}
        preview={footerCreditBatch}
      />

      <DiscardChangesDialog
        isOpen={pendingLocationId !== null}
        onClose={() => setPendingLocationId(null)}
        onDiscard={() => {
          const nextId = pendingLocationId;
          setPendingLocationId(null);
          if (nextId !== null) applyLocation(nextId);
        }}
        description={`A delivery goes to one customer location. Changing it removes the ${enteredOrderCount === 1 ? "order" : `${enteredOrderCount} orders`} entered for ${locationName ?? "this location"}.`}
      />

      <VehicleQuickAddDialog
        isOpen={vehicleDialog.isOpen}
        onClose={vehicleDialog.close}
        onSuccess={(vehicle) => {
          setValue("vehicleId", vehicle.id, SET_VALUE_OPTS);
          vehicleDialog.close();
        }}
      />
    </div>
  );
}
