"use client";

/**
 * One order on a delivery: its row in the Orders list and the fields behind it
 * (order, source bin, wet mass, moisture). The row owns that order's stock
 * hooks (sub-bin draw, preview, moisture estimate) and reports its save gate
 * and draw to the form through `report`. Orders that share a bin preview as
 * the save plans them (`deliveryDrawGroup`): new orders in list order after
 * the rows above them, and on a bin the save posts again, every line on it.
 */
import { useEffect, useRef, useState } from "react";
import { Controller, useWatch } from "react-hook-form";
import { EntitySelect } from "@/components/forms/entity-select/entity-select";
import type { EntityOption } from "@/components/forms/entity-select/types";
import { FieldErrorRow } from "@/components/forms/form-error";
import { FormField } from "@/components/forms/form-field";
import { MoistureField, WetMassField } from "@/components/forms/mass-moisture-fields";
import { resolveCertFieldStatus } from "@/components/forms/cert-field-status";
import { outputDrawCreditBatchPreview } from "@/components/credit-batches/record-credit-batch-preview-input";
import { OutputStockPreview } from "@/components/storage-locations/output-stock-preview";
import { SubBinDrawField } from "@/components/storage-locations/sub-bin-draw-field";
import { focusMoistureField, moistureFieldSelectors } from "@/components/storage-locations/reestimate-notice";
import { showsReestimate } from "@/components/storage-locations/reestimate-flow";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import type { DeliveryLineWithNames } from "@/data-access/deliveries";
import { liveDeliveryMovement, useDeliveryStockEdit } from "@/hooks/use-delivery-stock-edit";
import type { useOrdersForSelect } from "@/hooks/use-orders";
import { useMatchingOutputBins, useMatchingOutputBinsLoader, useOutputStockHistory } from "@/hooks/use-output-stock";
import { useOutputDrawDraft } from "@/hooks/use-output-draw-draft";
import { useSubBinDraw } from "@/hooks/use-sub-bin-draw";
import { afterEarlierDraws, takesAtOneMoisture } from "@/lib/output-stock/sub-bin-draw";
import { isCertifyFormField } from "@/lib/certification/certify-field-registry";
import { deliveryDrawGroup, repostsBin, savedLineEdited, type DeliveryDrawRequest, type DeliveryGroupRow } from "@/lib/delivery-line-group";
import { binLeftKg, lineOrderHint, openKgOf, plannedWetKgByBin, prefillLine, reservedDrawsByBin } from "@/lib/delivery-line-prefill";
import { TRY_AGAIN_LABEL } from "@/lib/copy-utils";
import { formatMassKg } from "@/lib/format-utils";
import { nullableNumericValue } from "@/lib/form-utils";
import { pickerShowsRemainingStock } from "@/lib/stock-overdraw";
import { STRICT_FORMULATION_MATCH } from "@/schemas/biochar-products";
import { DeliveryLineRow } from "./delivery-line-row";
import { DeliveryStockDetails } from "./delivery-stock-details";
import type { DeliveryDrawPreview, DeliveryFormApi, DeliveryLineStatus, DeliveryLineSubmit } from "./delivery-form-types";

export type DeliveryOrder = NonNullable<ReturnType<typeof useOrdersForSelect>["data"]>[number];

const PRODUCT_BIN = "product_bin";
export const isDeliveryCertifyField = (field: string) => isCertifyFormField("delivery", field);

/** The bins a delivery order may draw from: product bins of exactly its formulation, at its facility. */
const binFilter = (facilityId: string | null | undefined, formulationId: string | undefined): Record<string, string> =>
  facilityId && formulationId
    ? { facilityId, type: PRODUCT_BIN, formulationId, formulationMatch: STRICT_FORMULATION_MATCH }
    // Strict matching without a formulation lists nothing, so the picker waits for the order.
    : { formulationMatch: STRICT_FORMULATION_MATCH };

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
  latestStatusAt: (index: number) => DeliveryLineStatus | undefined;
  open: boolean;
  hasError: boolean;
  panelId: string;
  isSubmitting: boolean;
  /** A Sent delivery that may still get its first vehicle locks the lines. */
  linesLocked: boolean;
  attempted: boolean;
  onToggle: () => void;
  onRemove: () => void;
  report: (key: string, index: number, status: DeliveryLineStatus, submit: DeliveryLineSubmit) => void;
  /** Numbers this row's bin lookups, so only the latest one for a row still in the list writes. */
  prefillGuard: { begin: (key: string) => number; isCurrent: (key: string, token: number) => boolean };
}

export function DeliveryLineItem({
  index, fieldId, form, orders, ordersLoading, ordersError, facilityId, locationId, deliveryDate, timeZone, isEditMode, savedLine, savedLines,
  dateChanged, lines, lineStatuses, latestStatusAt, open, hasError, panelId, isSubmitting, linesLocked, attempted, onToggle, onRemove, report, prefillGuard,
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

  // ---- The orders above this one on its bin: the save draws them first ----
  // Whether the save posts this bin again, as the rows last reported (this row's own change is decided below).
  const reportedRows: DeliveryGroupRow[] = lines.map((other, i) => ({
    id: other.id, storageLocationId: other.storageLocationId, request: lineStatuses[i]?.request ?? null, stockChanged: !!lineStatuses[i]?.stockChanged,
  }));
  const reposting = !!binId && repostsBin(reportedRows, binId, savedLines);
  // A saved order reads its bin back as it was before this delivery, so the saved orders above it are taken
  // off first (and, on a bin posted again, the new ones too). A new order reads today's stock, where the saved
  // draws stay posted, less the new orders above it; on a bin posted again it reads the bin before this
  // delivery, less every order above it.
  const firstSavedOnBin = binId ? savedLines.find((saved) => saved.storageLocationId === binId) : undefined;
  const binHistory = useOutputStockHistory(binId, !!firstSavedOnBin);
  const restoreMovementId = liveDeliveryMovement(binHistory.data, firstSavedOnBin?.id)?.id;
  const drawsBefore = lineStatuses.filter((status, i) => i < index && !!binId && lines[i]?.storageLocationId === binId
    && status?.request?.storageLocationId === binId && (reposting || isSaved === !!lines[i]?.id));
  const takesBefore = drawsBefore.flatMap((status) => (status?.takes ? [status.takes] : []));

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
    correction: openedMovement ? { movementId: openedMovement.id, kind: "delivery", sources: openedMovement.sources, sourcesPosted: openedMovement.sourcesPosted } : undefined,
    drawsBefore: takesBefore,
    restoreFrom: !isSaved && reposting ? restoreMovementId : undefined,
  });
  const watchedSources = line?.sources;
  // Only this row's own edits count (`savedLineEdited`): readings it shows count once the operator touches
  // them, so a draw saved at one moisture, or readings another order's repost would plan differently, stay
  // as saved until then.
  const savedStock = savedLine ? { deliveredWetMassKg: savedLine.deliveredWetMassKg, moistureContentPercent: savedLine.moistureContentPercent ?? null,
    openedSources: openedMovement?.sources ?? null } : null;
  const draftStock = { wetMassKg: wetMass, moisturePercent: Number.isNaN(moisture) ? null : moisture,
    ...(draw.active ? { sources: draw.sources, readingsTouched: draw.changed }
      : watchedSources != null ? { sources: watchedSources, readingsTouched: true } : {}) };
  const massChanged = !!savedStock && savedLineEdited(savedStock, draftStock, false);
  const stockChanged = !isSaved || (!stockLocked && (massChanged || dateChanged));

  // This line as the save will send it (see `payload` below), once complete: the other rows on its bin plan with it.
  const drawComplete = !!orderId && !!binId && wetMassValid && (draw.active ? draw.sources !== null : draw.usesSingleMoisture && moistureValid);
  const ownRequest: DeliveryDrawRequest | null = savedLine && !stockChanged
    ? { id: savedLine.id, orderId: savedLine.orderId, storageLocationId: savedLine.storageLocationId, deliveredWetMassKg: savedLine.deliveredWetMassKg,
      ...(savedLine.moistureContentPercent != null ? { moisturePercent: savedLine.moistureContentPercent } : {}) }
    : drawComplete
      ? { ...(savedLine ? { id: savedLine.id } : {}), orderId, storageLocationId: binId, deliveredWetMassKg: wetMass,
        ...(draw.active ? { sources: draw.sources ?? undefined } : { moisturePercent: moisture }),
        ...(savedLine && openedMovement ? { correctsMovementId: openedMovement.id } : {}) }
      : null;

  // ---- How the save plans this bin, so the preview returns the fingerprint the save checks ----
  const groupRows: DeliveryGroupRow[] = lines.map((other, i) => i === index
    ? { id: savedLine?.id, storageLocationId: binId, request: ownRequest, stockChanged: isSaved && stockChanged }
    : { id: other.id, storageLocationId: other.storageLocationId,
      request: lineStatuses[i]?.request?.storageLocationId === other.storageLocationId ? lineStatuses[i]?.request ?? null : null,
      stockChanged: !!lineStatuses[i]?.stockChanged });
  const reposts = !!binId && repostsBin(groupRows, binId, savedLines);
  // The save restores the bin's draws from its first saved line's live movement, even one taken off the delivery.
  const group = deliveryDrawGroup(groupRows, index, savedLines, restoreMovementId);
  // On a bin posted again, a preview of this line alone would not be the save's plan: it waits for the other lines.
  const replaySaved = !!savedLine && !stockChanged && reposts;
  const waitingForSibling = reposts && !!ownRequest && !group && !!restoreMovementId && (!replaySaved || !!openedMovement);
  const groupPending = reposts && (!group || !restoreMovementId || (replaySaved && !openedMovement));

  const { preview: stockPreview, input: drawInput, estimate: moistureEstimate, gate, beginSubmit } = useOutputDrawDraft({
    draw, bypass: !stockChanged && !reposts, group,
    savedReadings: replaySaved ? (openedMovement?.sourcesPosted ? { sources: openedMovement.sources } : { moisturePercent: savedLine.moistureContentPercent }) : undefined,
    singleMoistureReady: moistureValid,
    moisturePercent: moisture,
    entry: binId && deliveryDate && wetMassValid && !groupPending
      ? { storageLocationId: binId, facilityId: facilityId ?? "", kind: "delivery", correctsMovementId: replaySaved ? undefined : openedMovement?.id, occurredAt: String(deliveryDate), wetMassKg: wetMass }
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
  const refusedPosition = stockPreview.data?.refusedPosition;
  const refusedElsewhere = refusedPosition !== undefined && refusedPosition !== group?.position;
  const reason = stockPreview.data?.blockingMessage;
  const blockingMessage = refusedElsewhere ? undefined : reason ?? undefined;
  // Another order on the bin is refused: it states why, this one names it. Only a changed draw above it can have caused it.
  const causedRefusal = refusedElsewhere && !!group && refusedPosition > group.position && stockChanged;
  const refusedOrderId = refusedElsewhere ? group?.lines[refusedPosition]?.orderId : undefined;
  const refusedOrderCode = refusedOrderId
    ? orders.find((candidate) => candidate.id === refusedOrderId)?.code ?? savedLines.find((saved) => saved.orderId === refusedOrderId)?.orderCode
    : undefined;
  const blockedByDate = dateChanged && !massChanged;
  const orderCode = order?.code ?? savedLine?.orderCode;
  const dateReason = blockingMessage && lines.length > 1 && orderCode ? `${orderCode}: ${blockingMessage}` : blockingMessage;
  const stockLockedAndChanged = stockLocked && (massChanged || dateChanged);
  // The trip's credit batch line: a saved order the save leaves posted keeps its saved batches; any other
  // order is planned with the same group as its stock preview (a saved order alone on its bin as its own correction).
  const keptAsSaved = isSaved && !stockChanged && !reposts;
  const ownCreditBatch = keptAsSaved ? null
    : outputDrawCreditBatchPreview("delivery", { storageLocationId: binId, facilityId, occurredAt: deliveryDate }, drawInput);
  const previewDraw = ownCreditBatch?.kind === "delivery" ? ownCreditBatch.draw : null;
  const previewGroup = group ?? (isSaved && stockChanged && ownRequest ? { lines: [ownRequest], position: 0 } : null);
  // A bin posted again plans from the stock before this delivery: without its restore movement (history
  // loading or failed) today's stock would be the wrong start, so the trip's line waits.
  const restorePending = reposts && !!firstSavedOnBin && !restoreMovementId;
  const creditBatchPreview: DeliveryDrawPreview | null = keptAsSaved && savedLine
    ? { deliveryId: savedLine.deliveryId, deliveryLineId: savedLine.id }
    : groupPending ? null
    : ownCreditBatch?.kind === "delivery"
      ? { bin: ownCreditBatch.bin, draw: previewDraw, ...(previewGroup && previewDraw ? { group: { lines: previewGroup.lines, position: previewGroup.position,
        ...(reposts && restoreMovementId ? { restoreMovementId } : {}) } } : {}) }
      : null;

  const lockReason = stockEdit.movement?.editLockedReason ?? (stockEdit.history.error ? "Stock edit availability could not be loaded. Reload this delivery." : stockEdit.movement ? "This delivery was corrected. Reload it before editing its date, mass or moisture." : "Loading stock edit availability...");
  // From two orders on, the one notice above the form names the locked order and its bin.
  const lockedName = lines.length > 1 ? [savedLine?.orderCode, savedLine?.binName].filter(Boolean).join(", ") : "";
  const lockNotice = lockedName ? `${lockedName}: ${lockReason}` : lockReason;

  const takes = savedLine && !stockChanged && !openedMovement?.sourcesPosted && savedLine.moistureContentPercent != null && draw.active
    ? takesAtOneMoisture(draw.subBins, savedLine.deliveredWetMassKg, savedLine.moistureContentPercent) : draw.takes;
  // Picking the next order can precede the preview response. Replay this split draw for its prefill too.
  // A failed refresh keeps its old data: its balance is stale, so the next order falls back to the bin estimate.
  const afterWetKg = stockPreview.error ? undefined
    : stockPreview.data ? stockPreview.data.afterEstimatedWetKg
    : ownRequest && takes && !keptAsSaved ? afterEarlierDraws(draw.subBins, [takes])
      .reduce<number | null>((sum, subBin) => sum !== null && subBin.wetEstimateKg !== null ? sum + subBin.wetEstimateKg : null, 0)
    : undefined;

  // Reported after every commit: the form reads the gate for its button, and the payload at submit.
  useEffect(() => {
    report(fieldId, index, {
      canSave: canSave && !stockLockedAndChanged,
      submitDisabled: (submitDisabled && !waitingForSibling) || stockLockedAndChanged,
      lockedReason: stockLocked ? lockNotice : undefined,
      drawChanged: draw.changed,
      dateBlockingMessage: blockedByDate ? dateReason : undefined,
      request: ownRequest,
      afterWetKg: reason ? undefined : afterWetKg,
      stockChanged: isSaved && stockChanged,
      // A failed sub-bin lookup keeps the preview from running, so it holds Save too.
      // Emptied ticks have no preview to name them under the date, so the row itself always says so.
      stockBlocked: draw.ticksEmptied || ((stockChanged || replaySaved) && !blockedByDate && (!!blockingMessage || !!stockPreview.error || !!draw.query.error)),
      takes,
      creditBatchWait: restorePending ? (binHistory.error ? "error" : "pending") : undefined,
      creditBatchPreview,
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
  const planned = plannedWetKgByBin(lines, lineStatuses, index);
  const availableKg = bin ? binLeftKg({ id: bin.id, wetKg: bin.estimatedWetMassKg }, {
    plannedWetKg: planned, drawnByOtherLinesKg: reservedDrawsByBin(lines, index, savedLines, planned),
  }) : null;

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
    const plannedWetKg = plannedWetKgByBin(values, values.map((_, i) => latestStatusAt(i)), at);
    const next = prefillLine(
      { binId: keptBinId, wetMassKg: current.deliveredWetMassKg == null || Number.isNaN(typed) ? null : typed, massTyped: massTyped.current },
      {
        order: nextOrder ? { code: nextOrder.code, openKg: openKgOf(nextOrder) } : null,
        bins: nextBins.map((option) => ({ id: option.id, wetKg: option.estimatedWetMassKg })),
        plannedWetKg,
        drawnByOtherLinesKg: reservedDrawsByBin(values, at, savedLines, plannedWetKg),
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
  // The planner's own reason, as of the delivery's time: today's stock figure cannot judge a backdated draw.
  const stockError = !blockedByDate ? blockingMessage : undefined;
  const wetError = lineErrors?.deliveredWetMassKg?.message ?? lineErrors?.sources?.message ?? stockError;
  const orderError = lineErrors?.orderId?.message;
  const binError = lineErrors?.storageLocationId?.message;
  const wetId = `lines.${index}.deliveredWetMassKg`;
  const orderLocked = isSaved || linesLocked;

  // What the bin holds, until a wet mass is in: then the stock preview states before and after.
  const cue = !bin || availableKg == null || blockingMessage || isSaved || wetMassValid ? undefined
    // Other orders on the bin reserve part of it: the figure is what is left for this one.
    : availableKg !== bin.estimatedWetMassKg ? `${formatMassKg(availableKg)} wet mass available to this order`
    : `${formatMassKg(availableKg)} wet mass in this bin`;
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
      // A saved order whose stock is locked (an application uses it, or it was sent) is refused on save, so
      // Remove is not offered; locked fields behave the same way.
      removeLockedReason={isSaved ? stockEdit.movement?.editLockedReason ?? undefined : undefined}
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
              // A saved order stays, and its picker opens only to edit the order record.
              {...(orderLocked ? { entityType: "order" as const, allowEdit: true } : { options: orderOptions })}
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
                const next = orders.find((candidate) => candidate.id === id);
                // A bin of another product cannot supply the new order, even while (or if) its bins fail to load.
                const keepBin = next && order && next.formulationId === order.formulationId ? binId : "";
                if (!keepBin && binId) {
                  setValue(`lines.${index}.storageLocationId`, "", { shouldDirty: true });
                  if (!massTyped.current) setValue(`lines.${index}.deliveredWetMassKg`, null, { shouldDirty: true });
                }
                field.onChange(id ?? "");
                // The unique-order check of the other rows reads this one's order.
                void applyPrefill(id ?? "", keepBin);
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
              allowEdit
              placeholder="Select source bin..."
              disabled={disabled}
              selectionLocked={isSaved || linesLocked}
              // The cue states what the bin leaves; without it the picker shows the bin's stock.
              // The movement preview below states the bin's before and after; the picker then shows no Remaining of its own.
              showRemainingMass={!stockPreview.data && pickerShowsRemainingStock({ availableKg: cue ? availableKg : null, massError: wetError })}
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
              // A saved order whose stock stays as saved keeps an unknown reading unknown.
              required={!isSaved || stockChanged}
              disabled={massDisabled}
              placeholder="e.g. 20"
              estimate={isSaved ? undefined : moistureEstimate}
              reading={line?.moisturePercent}
              hideDeviationWarning={showsReestimate(stockPreview.data)}
              // An empty reading is no reading: a saved order with an unknown moisture keeps it unknown.
              registration={register(`lines.${index}.moisturePercent`, { setValueAs: (value: unknown) => (value === "" ? undefined : value) })}
            />
          </div>
        )}
      </div>

      {draw.active && (
        <SubBinDrawField draw={draw} timeZone={timeZone} idPrefix={`delivery-line-${index}`} disabled={massDisabled} showErrors={attempted} readingsRequired={stockChanged} hideDeviationWarning={showsReestimate(stockPreview.data)} />
      )}
      {draw.query.error && (
        <Notice tone="warning" action={<Button type="button" variant="weak" size="small" busy={draw.query.isFetching} onClick={() => void draw.query.refetch()}>{TRY_AGAIN_LABEL}</Button>}>
          <span role="alert">{draw.query.error.message}</span>
        </Notice>
      )}
      {savedLine && (
        <DeliveryStockDetails deliveryLineId={savedLine.id} storageLocationId={savedLine.storageLocationId} wetMassKg={savedLine.deliveredWetMassKg} dryMassKg={savedLine.massDryKg} />
      )}
      {stockPreview.isFetching && <p role="status" className="body-caption text-[var(--color-text-tertiary)]">Refreshing stock preview...</p>}
      {stockPreview.error && <p role="alert" className="body-caption text-[var(--color-status-error)]">{stockPreview.error.message}</p>}
      {refusedElsewhere && (
        <p role="status" className="body-caption text-[var(--color-text-secondary)]">
          {causedRefusal
            ? `With this wet mass, ${refusedOrderCode ?? "a later order"} no longer fits in the bin.`
            : `${refusedOrderCode ?? "Another order on this bin"} does not fit in the bin, so this order shows no stock preview.`}
        </p>
      )}
      {stockPreview.data && !refusedElsewhere && (
        <OutputStockPreview
          variant="movement"
          // The refusal already reads at the wet mass or the date; its blocker links stay here.
          hideBlockingMessage={blockingMessage != null}
          preview={stockPreview.data}
          entry={{ kind: "delivery", wetMassKg: wetMass }}
          onMeasureAgain={(layerId) => focusMoistureField(moistureFieldSelectors(`delivery-line-${index}`, moistureId, layerId))}
        />
      )}
    </DeliveryLineRow>
  );
}
