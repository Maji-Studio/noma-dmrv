"use client";

import { afterEarlierDraws, drawnSolidsByLayer, drawnWetByLayer, orderSubBins, planSubBinRows, subBinSources } from "@/lib/output-stock/sub-bin-draw";
import type { OutputStockPreviewInput, OutputSubBin } from "@/types/output-stock";
import { useState } from "react";
import { useOutputSubBins } from "./use-output-stock";

interface SubBinDrawOptions {
  bin: { storageLocationId: string; facilityId: string } | null;
  occurredAt: string | null | undefined;
  wetKg: number | null | undefined;
  /** A correction reads the sub-bins as they were before the entry, and starts from its saved order and readings. */
  correction?: { movementId: string; kind: OutputStockPreviewInput["kind"]; sources?: { layerId: string; moisturePercent: number }[] };
  /**
   * Solids that earlier loads of the same save take from each sub-bin (the
   * orders above this one on a delivery). The rows start from what they leave.
   */
  drawnBefore?: Readonly<Record<string, number>>;
  /** The wet mass those earlier loads take from each sub-bin. */
  drawnWetBefore?: Readonly<Record<string, number>>;
  /**
   * A new load on a bin the save posts again: the saved draw to read the sub-bins back from, as they
   * were before this delivery. Only the lookup uses it; the load keeps its own choices.
   */
  restoreFrom?: string;
}

/** The operator's choices, kept per bin so another bin starts from its default. */
interface DrawChoices {
  binId: string | null;
  correctionId?: string;
  /** Null drains in the bin's default order; otherwise the ticked sub-bins in the order they were emptied. */
  order: string[] | null;
  /** Each reading as typed, so a half-typed "3." stays in the input. */
  readings: Record<string, string>;
}

function parseReading(raw: string | undefined): number | null {
  if (raw === undefined || raw.trim() === "") return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

/**
 * A split-bin draw as the form edits it: which sub-bins, in what order, and
 * one reading per sub-bin the load reaches. `sources` is what the preview and
 * the save take; it stays null until every reached sub-bin has a reading.
 * `active` is false for a mix bin, a bin with nothing in it at that time, or
 * a draw the form does not split, and the form then keeps its single moisture
 * field. `pending` covers the first load, so neither field flashes.
 */
export function useSubBinDraw({ bin, occurredAt, wetKg, correction, drawnBefore, drawnWetBefore, restoreFrom }: SubBinDrawOptions) {
  const validTime = typeof occurredAt === "string" && !Number.isNaN(Date.parse(occurredAt)) ? new Date(occurredAt).toISOString() : null;
  const enabled = bin !== null && validTime !== null;
  const query = useOutputSubBins(bin && validTime ? {
    ...bin, occurredAt: validTime,
    ...(correction ? { correctsMovementId: correction.movementId, kind: correction.kind }
      : restoreFrom ? { correctsMovementId: restoreFrom, kind: "delivery" as const } : {}),
  } : null);
  const saved = correction?.sources?.length ? correction.sources : null;
  const binId = bin?.storageLocationId ?? null;
  const [stored, setStored] = useState<DrawChoices>(() => ({
    binId, correctionId: correction?.movementId,
    order: saved ? saved.map(s => s.layerId) : null,
    readings: Object.fromEntries((saved ?? []).map(s => [s.layerId, String(s.moisturePercent)])),
  }));
  const choices: DrawChoices = stored.binId === binId && stored.correctionId === correction?.movementId ? stored : { binId, correctionId: correction?.movementId, order: saved ? saved.map(s => s.layerId) : null, readings: Object.fromEntries((saved ?? []).map(s => [s.layerId, String(s.moisturePercent)])) };
  const savedReadings = Object.fromEntries((saved ?? []).map(s => [s.layerId, String(s.moisturePercent)]));
  const changed = JSON.stringify(choices.order) !== JSON.stringify(saved ? saved.map(s => s.layerId) : null) ||
    Object.entries(choices.readings).some(([id, raw]) => raw !== savedReadings[id]);
  const subBins: OutputSubBin[] = query.data?.stockMode === "split" ? afterEarlierDraws(query.data.subBins, drawnBefore, drawnWetBefore) : [];
  const active = subBins.length > 0;
  // An earlier order on the same save can empty a ticked sub-bin: the ticks keep the ones still holding
  // stock, and with none left the load drains the bin's default order, so a reading row always shows.
  const liveTicks = active ? choices.order?.filter(id => subBins.some(s => s.layerId === id)) ?? null : choices.order;
  const order = liveTicks?.length ? liveTicks : null;
  const ordered = orderSubBins(subBins, order);
  const readings = Object.fromEntries(Object.entries(choices.readings).map(([id, raw]) => [id, parseReading(raw)]));
  const capacities = ordered.map(s => ({ layerId: s.layerId, solidsKg: s.solidsKg, estimatedMoisturePercent: s.moisturePercent }));
  const plan = planSubBinRows(capacities, readings, wetKg);
  // Only an order the operator chose can name a sub-bin the load never
  // reaches; the default order simply stops where the load does.
  const untickCode = order && plan.complete ? ordered.find(s => s.layerId === plan.unreached[0])?.code ?? null : null;
  // A chosen order the load outgrows while other sub-bins sit unticked needs
  // another tick, not a count: the bin holds more than the ticks do.
  const needsTick = Boolean(order && plan.complete && plan.shortfallWetKg > 0 && subBins.some(s => !order.includes(s.layerId)));
  const sources = active && !untickCode && !needsTick ? subBinSources(plan, readings) : null;
  const pending = enabled && query.data === undefined && !query.error;
  return {
    query,
    active,
    /** Still finding out whether the bin splits; the form shows neither kind of moisture field yet. */
    pending,
    /**
     * The bin does not split this draw, so the form's single moisture field
     * applies. False while the sub-bins load or after they fail to, so a split
     * bin is never drawn at one reading by accident.
     */
    usesSingleMoisture: !active && !pending && !query.error,
    subBins,
    ordered,
    plan,
    order,
    readings: choices.readings,
    /** Raw choices differ from the opened draw, even while its readings or order are invalid. */
    changed,
    sources,
    /** Solids this load takes from each sub-bin, for the loads after it; null until the walk completes. */
    drawnSolids: subBins.length > 0 ? drawnSolidsByLayer(capacities, readings, plan) : null,
    /** Wet mass this load takes from each sub-bin, for the loads after it; null until the walk completes. */
    drawnWet: subBins.length > 0 ? drawnWetByLayer(plan) : null,
    untickCode,
    needsTick,
    restoreSaved: () => setStored({
      binId, correctionId: correction?.movementId,
      order: saved ? saved.map(source => source.layerId) : null,
      readings: savedReadings,
    }),
    setOrder: (order: string[] | null) => setStored({ ...choices, order }),
    setReading: (layerId: string, raw: string) => setStored({ ...choices, readings: { ...choices.readings, [layerId]: raw } }),
  };
}

export type SubBinDraw = ReturnType<typeof useSubBinDraw>;
