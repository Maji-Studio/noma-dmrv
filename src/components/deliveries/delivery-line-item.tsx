"use client";

/**
 * One order on a delivery: its row in the Orders list and the fields behind it
 * (order, source bin, wet mass, moisture). The row owns that order's stock
 * hooks (sub-bin draw, preview, moisture estimate), so each order plans against
 * its own bin, and reports its save gate to the form through `report`.
 */
import { useEffect, useState } from "react";
import { Controller, useWatch } from "react-hook-form";
import { useQueryClient } from "@tanstack/react-query";
import { EntitySelect } from "@/components/forms/entity-select/entity-select";
import type { EntityOption } from "@/components/forms/entity-select/types";
import { FieldErrorRow, FormField, MoistureField, WetMassField, resolveCertFieldStatus } from "@/components/forms";
import { RecordCreditBatchLine } from "@/components/credit-batches/record-credit-batch-line";
import { outputDrawCreditBatchPreview } from "@/components/credit-batches/record-credit-batch-preview-input";
import { SubBinDrawField } from "@/components/storage-locations/sub-bin-draw-field";
import { ReestimateNotice, focusMoistureField, moistureFieldSelectors } from "@/components/storage-locations/reestimate-notice";
import { showsReestimate } from "@/components/storage-locations/reestimate-flow";
import { Notice } from "@/components/ui/notice";
import type { DeliveryLineWithNames } from "@/data-access/deliveries";
import { searchEntitiesFn } from "@/fn/entities";
import { unwrap } from "@/hooks/types";
import { ENTITY_LIST_STALE_TIME_MS, entityKeys } from "@/hooks/entity-query-keys";
import { useDeliveryStockEdit } from "@/hooks/use-delivery-stock-edit";
import { useEntityOptions } from "@/hooks/use-entities";
import type { useOrdersForSelect } from "@/hooks/use-orders";
import { useOutputDrawDraft } from "@/hooks/use-output-draw-draft";
import { useSubBinDraw } from "@/hooks/use-sub-bin-draw";
import { isCertifyFormField } from "@/lib/certification/certify-field-registry";
import { binLeavesKg, lineOrderHint, prefillLine, type PrefillContext } from "@/lib/delivery-line-prefill";
import { formatMassKg } from "@/lib/format-utils";
import { nullableNumericValue } from "@/lib/form-utils";
import { formatStockLimitKg } from "@/lib/stock-overdraw";
import { STRICT_FORMULATION_MATCH } from "@/schemas/biochar-products";
import { DeliveryLineRow } from "./delivery-line-row";
import { DeliveryStockDetails } from "./delivery-stock-details";
import type { DeliveryFormApi, DeliveryLineStatus, DeliveryLineSubmit } from "./delivery-form-types";

export type DeliveryOrder = NonNullable<ReturnType<typeof useOrdersForSelect>["data"]>[number];

const PRODUCT_BIN = "product_bin";
const isDeliveryCertifyField = (field: string) => isCertifyFormField("delivery", field);

/** The wet mass still open on an order before this delivery. */
const openKgOf = (order: DeliveryOrder) => Math.max(0, order.quantityKg - order.totalDeliveredKg);

const binFilter = (facilityId: string, formulationId: string) => ({
  facilityId,
  type: PRODUCT_BIN,
  formulationId,
  formulationMatch: STRICT_FORMULATION_MATCH,
});

/** Plain words for a refused draw: how much the bin holds, never the planner's own message. */
const overStockMessage = (leftKg: number | null) =>
  leftKg == null
    ? "This bin does not hold enough biochar for this wet mass. Reduce the wet mass or choose another bin."
    : `This bin holds ${formatStockLimitKg(leftKg)} of biochar. Reduce the wet mass or choose another bin.`;

interface DeliveryLineItemProps {
  index: number;
  /** The field array's stable id for this row. */
  fieldId: string;
  form: DeliveryFormApi;
  orders: readonly DeliveryOrder[];
  facilityId: string | null | undefined;
  locationId: string;
  /** The delivery's date and time as the form holds it; the stock draws are as of it. */
  deliveryDate: unknown;
  timeZone: string;
  isEditMode: boolean;
  savedLine: DeliveryLineWithNames | undefined;
  /** The date of a saved delivery was edited, which moves every saved line's stock entry. */
  dateChanged: boolean;
  lines: readonly { orderId: string; storageLocationId: string; deliveredWetMassKg?: unknown }[];
  open: boolean;
  hasError: boolean;
  panelId: string;
  isSubmitting: boolean;
  /** A Sent delivery that may still get its first vehicle locks the lines. */
  linesLocked: boolean;
  attempted: boolean;
  onToggle: () => void;
  onRemove: () => void;
  report: (key: string, status: DeliveryLineStatus, submit: DeliveryLineSubmit) => void;
}

export function DeliveryLineItem({
  index, fieldId, form, orders, facilityId, locationId, deliveryDate, timeZone, isEditMode, savedLine, dateChanged, lines,
  open, hasError, panelId, isSubmitting, linesLocked, attempted, onToggle, onRemove, report,
}: DeliveryLineItemProps) {
  const queryClient = useQueryClient();
  const { control, register, setValue, formState: { errors } } = form;
  const line = useWatch({ control, name: `lines.${index}` });
  const lineErrors = errors.lines?.[index];
  const path = (field: string) => `lines.${index}.${field}` as const;

  const orderId = line?.orderId ?? "";
  const binId = line?.storageLocationId ?? "";
  const order = orders.find((candidate) => candidate.id === orderId);
  const orderRef = order ? { code: order.code, openKg: openKgOf(order) } : null;
  const wetMass = Number(line?.deliveredWetMassKg);
  const moisture = line?.moisturePercent === "" || line?.moisturePercent == null ? NaN : Number(line.moisturePercent);
  const isSaved = !!savedLine;

  // ---- Stock: this order's own bin, draw and preview ----
  const stockEdit = useDeliveryStockEdit(savedLine);
  const [openedMovement, setOpenedMovement] = useState(stockEdit.movement);
  if (!openedMovement && stockEdit.movement) setOpenedMovement(stockEdit.movement);
  // Date, mass and moisture post one stock correction, so one dependency check locks all three.
  const stockLocked = isSaved && (!stockEdit.editable || (!!openedMovement && openedMovement.id !== stockEdit.movement?.id));
  const draw = useSubBinDraw({
    bin: !stockLocked && binId && facilityId ? { storageLocationId: binId, facilityId } : null,
    occurredAt: deliveryDate ? String(deliveryDate) : null,
    wetKg: wetMass,
    correction: openedMovement ? { movementId: openedMovement.id, kind: "delivery", sources: openedMovement.sources } : undefined,
  });
  const watchedSources = line?.sources;
  const massChanged = isSaved && (draw.changed || wetMass !== savedLine.deliveredWetMassKg || (!draw.active && moisture !== savedLine.moistureContentPercent) ||
    ((draw.sources ?? watchedSources) != null && JSON.stringify(draw.sources ?? watchedSources) !== JSON.stringify(openedMovement?.sources)));
  const stockChanged = !isSaved || (!stockLocked && (massChanged || dateChanged));
  const { preview: stockPreview, input: drawInput, estimate: moistureEstimate, gate, beginSubmit } = useOutputDrawDraft({
    draw, bypass: !stockChanged,
    singleMoistureReady: Number.isFinite(moisture) && moisture >= 0 && moisture < 100,
    moisturePercent: moisture,
    entry: binId && deliveryDate && wetMass > 0 && Number.isFinite(wetMass)
      ? { storageLocationId: binId, facilityId: facilityId ?? "", kind: "delivery", correctsMovementId: openedMovement?.id, occurredAt: String(deliveryDate), wetMassKg: wetMass }
      : null,
    estimateFor: { storageLocationId: binId, facilityId, occurredAt: deliveryDate ? String(deliveryDate) : null },
    // A split load saves its sub-bins and readings; its overall moisture is derived on save.
    writeReadings: (sources, split) => {
      if (!stockChanged) return;
      setValue(`lines.${index}.sources`, sources);
      if (split) setValue(`lines.${index}.moisturePercent`, undefined);
    },
  });
  const { canSave, submitDisabled, basisFingerprint } = gate();
  const blocked = stockPreview.data?.blockingMessage != null;
  const stockLockedAndChanged = stockLocked && (massChanged || dateChanged);

  // Reported after every commit: the form reads the gate for its button and the payload at submit.
  useEffect(() => {
    report(fieldId, {
      canSave: canSave && !stockLockedAndChanged,
      submitDisabled: submitDisabled || stockLockedAndChanged,
      lockedReason: stockLocked ? stockEdit.movement?.editLockedReason ?? (stockEdit.history.error ? "Stock edit availability could not be loaded. Reload this delivery." : stockEdit.movement ? "This delivery was corrected. Reload it before editing its date, mass or moisture." : "Loading stock edit availability...") : undefined,
      drawChanged: draw.changed,
      dateBlockingMessage: dateChanged && !massChanged ? stockPreview.data?.blockingMessage ?? undefined : undefined,
    }, {
      beginSubmit,
      restoreDraw: draw.restoreSaved,
      payload: (draft) => ({
        ...(savedLine ? { id: savedLine.id } : {}),
        orderId: draft.orderId,
        storageLocationId: draft.storageLocationId,
        deliveredWetMassKg: !stockChanged && savedLine ? savedLine.deliveredWetMassKg : draft.deliveredWetMassKg,
        moisturePercent: !stockChanged && savedLine ? savedLine.moistureContentPercent ?? undefined : draft.moisturePercent,
        sources: stockChanged ? draft.sources : undefined,
        ...(stockChanged && basisFingerprint ? { basisFingerprint } : {}),
        ...(savedLine && stockChanged && openedMovement?.id ? { correctsMovementId: openedMovement.id } : {}),
      }),
    });
  });

  // ---- Bins of the order's product, and the prefill ----
  const formulationId = order?.formulationId;
  const bins = useEntityOptions({
    entityType: "storageLocation",
    filterBy: facilityId && formulationId ? binFilter(facilityId, formulationId) : undefined,
    enabled: !!facilityId && !!formulationId,
  });
  const binOptions: EntityOption[] = bins.data ?? [];
  const bin = binOptions.find((option) => option.id === binId);
  const drawnByOthers: Record<string, number> = {};
  lines.forEach((other, i) => {
    if (i !== index && other.storageLocationId) drawnByOthers[other.storageLocationId] = (drawnByOthers[other.storageLocationId] ?? 0) + (Number(other.deliveredWetMassKg) || 0);
  });
  const binLeftKg = bin?.remainingMass?.wetKg != null ? Math.max(0, bin.remainingMass.wetKg - (drawnByOthers[binId] ?? 0)) : null;

  // The wet mass the prefill last wrote: a value that differs from it was typed.
  const [autoWetMassKg, setAutoWetMassKg] = useState<number | null>(null);
  const applyPrefill = async (nextOrderId: string, nextBinId: string) => {
    const nextOrder = orders.find((candidate) => candidate.id === nextOrderId);
    const nextBins = nextOrder && facilityId
      ? await queryClient.fetchQuery({
          queryKey: entityKeys.list("storageLocation", undefined, binFilter(facilityId, nextOrder.formulationId)),
          queryFn: async () => unwrap(await searchEntitiesFn({ entityType: "storageLocation", search: undefined, filterBy: binFilter(facilityId, nextOrder.formulationId) })),
          staleTime: ENTITY_LIST_STALE_TIME_MS,
        })
      : [];
    // A bin of another product no longer fits the order, so that pick starts over.
    const keptBinId = nextBins.some((option) => option.id === nextBinId) ? nextBinId : "";
    const context: PrefillContext = {
      order: nextOrder ? { code: nextOrder.code, openKg: openKgOf(nextOrder) } : null,
      bins: nextBins.map((option) => ({ id: option.id, wetKg: option.remainingMass?.wetKg ?? 0 })),
      drawnByOtherLinesKg: drawnByOthers,
    };
    const current = form.getValues(`lines.${index}`);
    const typed = Number(current.deliveredWetMassKg);
    const next = prefillLine(
      { binId: keptBinId, wetMassKg: current.deliveredWetMassKg == null || Number.isNaN(typed) ? null : typed, autoWetMassKg },
      context,
    );
    const options = { shouldDirty: true } as const;
    setValue(`lines.${index}.storageLocationId`, next.binId, options);
    setValue(`lines.${index}.deliveredWetMassKg`, next.wetMassKg, options);
    setAutoWetMassKg(next.autoWetMassKg);
    // Validating again (not clearing) also settles a check the order pick started: it may land after these values.
    if (next.binId) void form.trigger(`lines.${index}.storageLocationId`);
    if (next.wetMassKg != null) void form.trigger(`lines.${index}.deliveredWetMassKg`);
  };

  // ---- Errors ----
  const overStock = blocked && !(dateChanged && !massChanged) ? overStockMessage(binLeftKg) : undefined;
  const wetError = lineErrors?.deliveredWetMassKg?.message ?? lineErrors?.sources?.message ?? overStock;
  const orderError = lineErrors?.orderId?.message;
  const binError = lineErrors?.storageLocationId?.message;
  const wetId = `lines.${index}.deliveredWetMassKg`;
  const orderLocked = isSaved || linesLocked;

  const cue = !bin || binLeftKg == null || blocked || isSaved ? undefined
    : Number.isFinite(wetMass) && wetMass > 0
      ? `Leaves ${formatMassKg(binLeavesKg(binLeftKg, wetMass))} wet mass in this bin`
      : `${formatMassKg(binLeftKg)} wet mass in this bin`;
  const binHint = bin?.remainingMass
    ? `${bin.name} holds ${formatMassKg(bin.remainingMass.wetKg)} wet mass, an estimate from its last count${bin.remainingMass.dryKg != null ? `, and ${formatMassKg(bin.remainingMass.dryKg)} dry biochar` : ""}. Only bins holding the order's product are offered.`
    : "The product bin this order is loaded from. Only bins holding the order's product are offered.";

  // Each order is on a delivery once, so the picker leaves out the other rows' orders.
  const onOtherRows = new Set(lines.filter((_, i) => i !== index).map((other) => other.orderId));
  const orderOptions: EntityOption[] = orders
    .filter((candidate) => candidate.id === orderId || (candidate.customerLocationId === locationId && openKgOf(candidate) > 0 && !onOtherRows.has(candidate.id)))
    .map((candidate) => ({
      id: candidate.id,
      code: candidate.code,
      name: `${candidate.code} · ${candidate.formulationName ?? ""}`,
      subtitle: `${formatMassKg(openKgOf(candidate))} wet mass open`,
    }));

  const summary = {
    orderCode: order?.code ?? savedLine?.orderCode ?? null,
    productName: order?.formulationName ?? savedLine?.formulationName ?? null,
    binName: bin?.name ?? savedLine?.binName ?? null,
    wetMassKg: Number.isFinite(wetMass) && wetMass > 0 ? wetMass : null,
  };
  const creditBatchPreview = isSaved ? undefined
    : outputDrawCreditBatchPreview("delivery", { storageLocationId: binId, facilityId, occurredAt: deliveryDate }, drawInput);
  const disabled = isSubmitting || linesLocked;
  const massDisabled = disabled || stockLocked;

  return (
    <DeliveryLineRow
      index={index}
      summary={summary}
      open={open}
      hasError={hasError}
      panelId={panelId}
      removeDisabled={isSubmitting || linesLocked}
      onToggle={onToggle}
      onRemove={onRemove}
    >
      <FormField id={path("orderId")} label="Order" error={orderError} required>
        <Controller
          control={control}
          name={`lines.${index}.orderId`}
          render={({ field }) => (
            <EntitySelect
              id={path("orderId")}
              fieldName={field.name}
              optionLabel="order"
              placeholder="Select order..."
              alwaysShowSearch
              disabled={disabled}
              selectionLocked={orderLocked}
              options={orderOptions}
              selectedLabel={summary.orderCode ?? undefined}
              // The code alone, so the picked order never truncates on a phone; the list shows the product.
              formatSelectedLabel={(option) => option.code ?? option.name}
              emptyHint={{ message: "Every open order at this location is already on this delivery." }}
              value={field.value}
              error={!!orderError}
              onBlur={field.onBlur}
              onChange={(id) => {
                field.onChange(id ?? "");
                // The unique-order check of the other rows reads this one's order.
                void applyPrefill(id ?? "", binId);
              }}
            />
          )}
        />
      </FormField>

      <FormField id={path("storageLocationId")} label="Source bin" error={binError} required cue={cue} hint={binHint}>
        <Controller
          control={control}
          name={`lines.${index}.storageLocationId`}
          render={({ field }) => (
            <EntitySelect
              id={path("storageLocationId")}
              fieldName={field.name}
              optionLabel="bin"
              placeholder="Select source bin..."
              disabled={disabled}
              selectionLocked={isSaved || linesLocked}
              options={binOptions}
              isLoading={bins.isLoading}
              selectedLabel={savedLine?.binName ?? undefined}
              showRemainingMass={false}
              emptyHint={{ message: order ? `No product bin holds ${order.formulationName ?? "this product"}.` : "Select an order to see its matching bins." }}
              value={field.value}
              error={!!binError}
              onBlur={field.onBlur}
              onChange={(id) => {
                field.onChange(id ?? "");
                void applyPrefill(orderId, id ?? "");
              }}
            />
          )}
        />
      </FormField>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-16 gap-y-20">
        <div className="sm:col-start-1 sm:row-start-1">
          <WetMassField
            id={wetId}
            label="Wet mass"
            unit="kg"
            error={wetError}
            errorOutside
            cue={lineOrderHint(orderRef, line?.deliveredWetMassKg == null ? null : Number(line.deliveredWetMassKg))}
            hint="Measured wet mass at departure, water included. Picking the order fills in what is still open on it, up to what the bin holds."
            required
            disabled={massDisabled}
            placeholder="e.g. 1000"
            certifyRequired={isDeliveryCertifyField("deliveredWetMassKg")}
            certifyStatus={resolveCertFieldStatus(isEditMode, savedLine?.deliveredWetMassKg != null)}
            registration={register(`lines.${index}.deliveredWetMassKg`, { setValueAs: nullableNumericValue })}
          />
        </div>
        <FieldErrorRow id={`${wetId}-error`} message={wetError} className="sm:col-span-2 sm:row-start-2" />
        {(stockLocked || draw.usesSingleMoisture) && (
          <div className="sm:col-start-2 sm:row-start-1">
            <MoistureField
              id={`lines.${index}.moisturePercent`}
              label="Moisture"
              unit="%"
              error={lineErrors?.moisturePercent?.message}
              required
              disabled={massDisabled}
              placeholder="e.g. 20"
              estimate={isSaved ? undefined : moistureEstimate}
              reading={line?.moisturePercent}
              hideDeviationWarning={showsReestimate(stockPreview.data)}
              registration={register(`lines.${index}.moisturePercent`)}
            />
          </div>
        )}
      </div>

      {draw.active && (
        <SubBinDrawField draw={draw} timeZone={timeZone} idPrefix={`delivery-line-${index}`} disabled={massDisabled} showErrors={attempted} hideDeviationWarning={showsReestimate(stockPreview.data)} />
      )}
      {draw.query.error && <p role="alert" className="body-caption text-[var(--color-status-error)]">{draw.query.error.message}</p>}
      {stockPreview.error && <p role="alert" className="body-caption text-[var(--color-status-error)]">{stockPreview.error.message}</p>}
      {stockPreview.data && showsReestimate(stockPreview.data) && (
        <ReestimateNotice
          preview={stockPreview.data}
          kind="delivery"
          onMeasureAgain={(layerId) => focusMoistureField(moistureFieldSelectors(`delivery-line-${index}`, `lines.${index}.moisturePercent`, layerId))}
        />
      )}
      {stockPreview.data && stockPreview.data.discrepancySolidsKg > 0 && (
        <Notice>Count exceeds tracked solids by {formatMassKg(stockPreview.data.discrepancySolidsKg)}. This discrepancy adds no stock.</Notice>
      )}
      {savedLine && (
        <DeliveryStockDetails deliveryLineId={savedLine.id} storageLocationId={savedLine.storageLocationId} wetMassKg={savedLine.deliveredWetMassKg} dryMassKg={savedLine.massDryKg} />
      )}
      {!isSaved && creditBatchPreview !== undefined && (
        <RecordCreditBatchLine kind="delivery" preview={creditBatchPreview} facilityId={facilityId} />
      )}
    </DeliveryLineRow>
  );
}
