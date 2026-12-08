"use client";

/**
 * One order on a delivery: its row in the Orders list and the fields behind it
 * (order, source bin, wet mass, moisture). The row owns that order's stock
 * hooks (sub-bin draw, preview, moisture estimate) and reports its save gate
 * and draw to the form through `report`. New orders that share a bin are
 * planned in list order, as the save plans them: each row previews what the
 * rows above it on that bin leave.
 */
import { useEffect, useRef, useState } from "react";
import { Controller, useWatch } from "react-hook-form";
import { EntitySelect } from "@/components/forms/entity-select/entity-select";
import type { EntityOption } from "@/components/forms/entity-select/types";
import { FieldErrorRow } from "@/components/forms/form-error";
import { FormField } from "@/components/forms/form-field";
import { MoistureField, WetMassField } from "@/components/forms/mass-moisture-fields";
import { resolveCertFieldStatus } from "@/components/forms/cert-field-status";
import { RecordCreditBatchLine } from "@/components/credit-batches/record-credit-batch-line";
import { outputDrawCreditBatchPreview } from "@/components/credit-batches/record-credit-batch-preview-input";
import { OutputStockPreview } from "@/components/storage-locations/output-stock-preview";
import { SubBinDrawField } from "@/components/storage-locations/sub-bin-draw-field";
import { focusMoistureField, moistureFieldSelectors } from "@/components/storage-locations/reestimate-notice";
import { showsReestimate } from "@/components/storage-locations/reestimate-flow";
import type { DeliveryLineWithNames } from "@/data-access/deliveries";
import { useDeliveryStockEdit } from "@/hooks/use-delivery-stock-edit";
import type { useOrdersForSelect } from "@/hooks/use-orders";
import { useMatchingOutputBins, useMatchingOutputBinsLoader } from "@/hooks/use-output-stock";
import { useOutputDrawDraft } from "@/hooks/use-output-draw-draft";
import { useSubBinDraw } from "@/hooks/use-sub-bin-draw";
import { isCertifyFormField } from "@/lib/certification/certify-field-registry";
import { binLeavesKg, lineOrderHint, openKgOf, prefillLine, unpostedDrawsByBin } from "@/lib/delivery-line-prefill";
import { formatMassKg } from "@/lib/format-utils";
import { nullableNumericValue } from "@/lib/form-utils";
import { formatStockLimitKg, isStockOverdraw, pickerShowsRemainingStock } from "@/lib/stock-overdraw";
import { STRICT_FORMULATION_MATCH } from "@/schemas/biochar-products";
import { DeliveryLineRow } from "./delivery-line-row";
import { DeliveryStockDetails } from "./delivery-stock-details";
import type { DeliveryFormApi, DeliveryLineRequest, DeliveryLineStatus, DeliveryLineSubmit } from "./delivery-form-types";

export type DeliveryOrder = NonNullable<ReturnType<typeof useOrdersForSelect>["data"]>[number];

const PRODUCT_BIN = "product_bin";
export const isDeliveryCertifyField = (field: string) => isCertifyFormField("delivery", field);

/** The bins a delivery order may draw from: product bins of exactly its formulation, at its facility. */
const binFilter = (facilityId: string | null | undefined, formulationId: string | undefined): Record<string, string> =>
  facilityId && formulationId
    ? { facilityId, type: PRODUCT_BIN, formulationId, formulationMatch: STRICT_FORMULATION_MATCH }
    // Strict matching without a formulation lists nothing, so the picker waits for the order.
    : { formulationMatch: STRICT_FORMULATION_MATCH };

/** Plain words for a confirmed shortage: how much the bin holds. Any other refusal keeps the planner's own reason. */
const overStockMessage = (leftKg: number) =>
  `This bin holds ${formatStockLimitKg(leftKg)} of biochar. Reduce the wet mass or choose another bin.`;

/** Adds up what each earlier order on the bin takes from its sub-bins. */
function sumDrawnSolids(draws: readonly (Readonly<Record<string, number>> | null | undefined)[]) {
  const total: Record<string, number> = {};
  for (const draw of draws) for (const [layerId, kg] of Object.entries(draw ?? {})) total[layerId] = (total[layerId] ?? 0) + kg;
  return total;
}

interface DeliveryLineItemProps {
  index: number;
  /** The field array's stable id for this row. */
  fieldId: string;
  form: DeliveryFormApi;
  orders: readonly DeliveryOrder[];
  ordersLoading: boolean;
  ordersError: Error | null;
  facilityId: string | null | undefined;
  locationId: string;
  /** The delivery's date and time as the form holds it; the stock draws are as of it. */
  deliveryDate: unknown;
  timeZone: string;
  isEditMode: boolean;
  savedLine: DeliveryLineWithNames | undefined;
  /** Every saved line of the delivery: their draws are already posted. */
  savedLines: readonly DeliveryLineWithNames[];
  /** The date of a saved delivery was edited, which moves every saved line's stock entry. */
  dateChanged: boolean;
  lines: readonly { id?: string; orderId: string; storageLocationId: string; deliveredWetMassKg?: unknown }[];
  /** What every row reported, by position: the draws of the orders above this one on its bin. */
  lineStatuses: readonly (DeliveryLineStatus | undefined)[];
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
  /** Numbers this row's bin lookups, so only the latest one for a row still in the list writes. */
  prefillGuard: { begin: (key: string) => number; isCurrent: (key: string, token: number) => boolean };
}

export function DeliveryLineItem({
  index, fieldId, form, orders, ordersLoading, ordersError, facilityId, locationId, deliveryDate, timeZone, isEditMode, savedLine, savedLines,
  dateChanged, lines, lineStatuses, open, hasError, panelId, isSubmitting, linesLocked, attempted, onToggle, onRemove, report, prefillGuard,
}: DeliveryLineItemProps) {
  const { control, register, setValue, formState: { errors } } = form;
  const line = useWatch({ control, name: `lines.${index}` });
  const lineErrors = errors.lines?.[index];
  const path = (field: string) => `lines.${index}.${field}` as const;

  const orderId = line?.orderId ?? "";
  const binId = line?.storageLocationId ?? "";
  const order = orders.find((candidate) => candidate.id === orderId);
  const orderRef = order ? { code: order.code, openKg: openKgOf(order) } : null;
  const wetMass = Number(line?.deliveredWetMassKg);
  const wetMassValid = Number.isFinite(wetMass) && wetMass > 0;
  const moisture = line?.moisturePercent === "" || line?.moisturePercent == null ? NaN : Number(line.moisturePercent);
  const moistureValid = Number.isFinite(moisture) && moisture >= 0 && moisture < 100;
  const isSaved = !!savedLine;

  // ---- The other new orders on this bin: the save plans them in list order ----
  // A bin that a saved order also draws from is planned as a correction, so its new orders preview alone.
  const groupable = !isSaved && !!binId && !savedLines.some((saved) => saved.storageLocationId === binId);
  const onThisBin = (i: number) => groupable && lines[i]?.storageLocationId === binId && !lines[i]?.id && lineStatuses[i]?.request?.storageLocationId === binId;
  const drawnBefore = sumDrawnSolids(lineStatuses.filter((_, i) => i < index && onThisBin(i)).map((status) => status?.drawnSolids));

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
    drawnBefore: groupable ? drawnBefore : undefined,
  });
  const watchedSources = line?.sources;
  const massChanged = isSaved && (draw.changed || wetMass !== savedLine.deliveredWetMassKg || (!draw.active && moisture !== savedLine.moistureContentPercent) ||
    ((draw.sources ?? watchedSources) != null && JSON.stringify(draw.sources ?? watchedSources) !== JSON.stringify(openedMovement?.sources)));
  const stockChanged = !isSaved || (!stockLocked && (massChanged || dateChanged));

  // This order's draw as the save takes it, once complete; the rows after it on the bin plan after it.
  const ownRequest: DeliveryLineRequest | null = !isSaved && orderId && binId && wetMassValid
    && (draw.active ? draw.sources !== null : draw.usesSingleMoisture && moistureValid)
    ? { orderId, storageLocationId: binId, deliveredWetMassKg: wetMass, ...(draw.active ? { sources: draw.sources ?? undefined } : { moisturePercent: moisture }) }
    : null;
  const groupLines = ownRequest
    ? lines.flatMap((_, i) => (i === index ? [ownRequest] : onThisBin(i) ? [lineStatuses[i]!.request!] : []))
    : [];
  const group = ownRequest && groupLines.length > 1 ? { lines: groupLines, position: groupLines.indexOf(ownRequest) } : null;

  const { preview: stockPreview, input: drawInput, estimate: moistureEstimate, gate, beginSubmit } = useOutputDrawDraft({
    draw, bypass: !stockChanged, group,
    singleMoistureReady: moistureValid,
    moisturePercent: moisture,
    entry: binId && deliveryDate && wetMassValid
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
  const blockingMessage = stockPreview.data?.blockingMessage ?? undefined;
  const blockedByDate = dateChanged && !massChanged;
  const stockLockedAndChanged = stockLocked && (massChanged || dateChanged);
  const creditBatchPreview = isSaved ? undefined
    : outputDrawCreditBatchPreview("delivery", { storageLocationId: binId, facilityId, occurredAt: deliveryDate }, drawInput);

  // Reported after every commit: the form reads the gate for its button, and the payload at submit.
  useEffect(() => {
    report(fieldId, {
      canSave: canSave && !stockLockedAndChanged,
      submitDisabled: submitDisabled || stockLockedAndChanged,
      lockedReason: stockLocked ? stockEdit.movement?.editLockedReason ?? (stockEdit.history.error ? "Stock edit availability could not be loaded. Reload this delivery." : stockEdit.movement ? "This delivery was corrected. Reload it before editing its date, mass or moisture." : "Loading stock edit availability...") : undefined,
      drawChanged: draw.changed,
      dateBlockingMessage: blockedByDate ? blockingMessage : undefined,
      request: ownRequest,
      drawnSolids: draw.drawnSolids,
      creditBatchPreview: creditBatchPreview ?? null,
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
  const matchingBins = useMatchingOutputBins(facilityId ?? "", formulationId ?? "");
  const loadMatchingBins = useMatchingOutputBinsLoader();
  const bin = matchingBins.data?.find((candidate) => candidate.id === binId);
  const drawnByOthers = unpostedDrawsByBin(lines, index, savedLines);
  const binLeftKg = bin?.estimatedWetMassKg != null ? Math.max(0, bin.estimatedWetMassKg - (drawnByOthers[binId] ?? 0)) : null;

  // The operator typed the wet mass: the prefill never writes over it, even with the value it last wrote.
  const massTyped = useRef(isSaved);
  const wetRegistration = register(`lines.${index}.deliveredWetMassKg`, { setValueAs: nullableNumericValue });
  /** A typed wet mass is the operator's: a later prefill keeps it. */
  const markMassTyped: typeof wetRegistration.onChange = (event) => {
    massTyped.current = true;
    return wetRegistration.onChange(event);
  };
  const applyPrefill = async (nextOrderId: string, requestBinId: string) => {
    const token = prefillGuard.begin(fieldId);
    const nextOrder = orders.find((candidate) => candidate.id === nextOrderId);
    // Every matching bin, not a search page, so "the only bin with stock" is true of the facility.
    const nextBins = nextOrder && facilityId
      ? await loadMatchingBins(facilityId, nextOrder.formulationId).catch(() => null)
      : [];
    // A later pick on this row, or the row's removal, makes this answer stale.
    if (!prefillGuard.isCurrent(fieldId, token) || nextBins === null) return;
    const values = form.getValues("lines");
    // Each order is on a delivery once, so the order finds the row even after rows above it were removed.
    const at = nextOrder ? values.findIndex((candidate) => candidate.orderId === nextOrderId) : index;
    const current = values[at];
    if (!current) return;
    // A bin the operator chose while the lookup ran stays; a bin of another product starts over.
    const chosenMeanwhile = current.storageLocationId && current.storageLocationId !== requestBinId ? current.storageLocationId : "";
    const keptBinId = chosenMeanwhile || (nextBins.some((option) => option.id === requestBinId) ? requestBinId : "");
    const typed = Number(current.deliveredWetMassKg);
    const next = prefillLine(
      { binId: keptBinId, wetMassKg: current.deliveredWetMassKg == null || Number.isNaN(typed) ? null : typed, massTyped: massTyped.current },
      {
        order: nextOrder ? { code: nextOrder.code, openKg: openKgOf(nextOrder) } : null,
        bins: nextBins.map((option) => ({ id: option.id, wetKg: option.estimatedWetMassKg })),
        drawnByOtherLinesKg: unpostedDrawsByBin(values, at, savedLines),
      },
    );
    const options = { shouldDirty: true } as const;
    setValue(`lines.${at}.storageLocationId`, next.binId, options);
    setValue(`lines.${at}.deliveredWetMassKg`, next.wetMassKg, options);
    massTyped.current = next.massTyped;
    // Validating again (not clearing) also settles a check the order pick started: it may land after these values.
    if (next.binId) void form.trigger(`lines.${at}.storageLocationId`);
    if (next.wetMassKg != null) void form.trigger(`lines.${at}.deliveredWetMassKg`);
  };

  // ---- Errors ----
  // Shortage copy only for a confirmed overdraw of a new order; a lock or conflict keeps the planner's reason and links.
  const shortage = !isSaved && binLeftKg != null && wetMassValid && isStockOverdraw(wetMass, binLeftKg);
  const stockError = blockingMessage && !blockedByDate ? (shortage && binLeftKg != null ? overStockMessage(binLeftKg) : blockingMessage) : undefined;
  const wetError = lineErrors?.deliveredWetMassKg?.message ?? lineErrors?.sources?.message ?? stockError;
  const orderError = lineErrors?.orderId?.message;
  const binError = lineErrors?.storageLocationId?.message;
  const wetId = `lines.${index}.deliveredWetMassKg`;
  const orderLocked = isSaved || linesLocked;

  const cue = !bin || binLeftKg == null || blockingMessage || isSaved ? undefined
    : wetMassValid
      ? `Leaves ${formatMassKg(binLeavesKg(binLeftKg, wetMass))} wet mass in this bin`
      : `${formatMassKg(binLeftKg)} wet mass in this bin`;
  const binHint = bin && bin.estimatedWetMassKg != null
    ? `${bin.name} holds ${formatMassKg(bin.estimatedWetMassKg)} wet mass, an estimate from its last count${bin.dryMassKg != null ? `, and ${formatMassKg(bin.dryMassKg)} dry biochar` : ""}. Only bins holding the order's product are offered.`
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
    wetMassKg: wetMassValid ? wetMass : null,
  };
  const disabled = isSubmitting || linesLocked;
  const massDisabled = disabled || stockLocked;
  const moistureId = `lines.${index}.moisturePercent`;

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
              isLoading={ordersLoading}
              loadError={ordersError}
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
            // Server search, so a facility with many bins still finds each one by name.
            <EntitySelect
              id={path("storageLocationId")}
              fieldName={field.name}
              optionLabel="bin"
              entityType="storageLocation"
              filterBy={binFilter(facilityId, formulationId)}
              autoSelectSingle={false}
              placeholder="Select source bin..."
              disabled={disabled}
              selectionLocked={isSaved || linesLocked}
              // The cue states what the bin leaves; without it the picker shows the bin's stock.
              showRemainingMass={pickerShowsRemainingStock({ availableKg: cue ? binLeftKg : null, massError: wetError, overdrawError: shortage ? stockError : undefined })}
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
            registration={{ ...wetRegistration, onChange: markMassTyped }}
          />
        </div>
        <FieldErrorRow id={`${wetId}-error`} message={wetError} className="sm:col-span-2 sm:row-start-2" />
        {(stockLocked || draw.usesSingleMoisture) && (
          <div className="sm:col-start-2 sm:row-start-1">
            <MoistureField
              id={moistureId}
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
      {savedLine && (
        <DeliveryStockDetails deliveryLineId={savedLine.id} storageLocationId={savedLine.storageLocationId} wetMassKg={savedLine.deliveredWetMassKg} dryMassKg={savedLine.massDryKg} />
      )}
      {stockPreview.isFetching && <p role="status" className="body-caption text-[var(--color-text-tertiary)]">Refreshing stock preview...</p>}
      {stockPreview.error && <p role="alert" className="body-caption text-[var(--color-status-error)]">{stockPreview.error.message}</p>}
      {stockPreview.data && (
        <OutputStockPreview
          variant="movement"
          // The refusal already reads at the wet mass or the date; its blocker links stay here.
          hideBlockingMessage={blockingMessage != null}
          preview={stockPreview.data}
          entry={{ kind: "delivery", wetMassKg: wetMass }}
          onMeasureAgain={(layerId) => focusMoistureField(moistureFieldSelectors(`delivery-line-${index}`, moistureId, layerId))}
        />
      )}
      {!isSaved && creditBatchPreview !== undefined && (
        <RecordCreditBatchLine kind="delivery" preview={creditBatchPreview} facilityId={facilityId} />
      )}
    </DeliveryLineRow>
  );
}
