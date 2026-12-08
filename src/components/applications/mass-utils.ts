import { roundKg } from "@/lib/calculations/mass-dry";
import { KG_PER_TONNE } from "@/lib/calculations/unit-conversions";
import { UNKNOWN_FACILITY_TIMEZONE } from "@/lib/date-utils";
import { formatDayString, formatFacilityDay, formatMassKg } from "@/lib/format-utils";
import { formatWetDryStock } from "@/lib/mass-moisture";
import { formatRemainingMass } from "@/components/forms/entity-select/remaining-mass";
import type { DeliveryStatus } from "@/schemas/deliveries";
import { MISSING_VALUE } from "@/lib/copy-utils";
import {
  formatStockLimitKg,
  pickerShowsRemainingStock,
} from "@/lib/stock-overdraw";

import { SOIL_TEMPERATURE_SOURCE_GLOBAL } from "@/lib/application-guidance";

export interface ApplicationDeliveryOption {
  /** The selected delivery line. */
  id: string;
  deliveryId: string;
  code: string;
  status: DeliveryStatus;
  deliveryDate: Date | string;
  /** The delivery's calendar day on its facility clock ("YYYY-MM-DD"). */
  deliveryDay?: string | null;
  facilityTimezone?: string | null;
  orderCode: string | null;
  formulationName: string | null;
  productBinName: string | null;
  massDryKg: number | null;
  deliveredWetMassKg: number | null;
  orderQuantityKg: number | null;
  moistureContentPercent: number | null;
  defaultSoilTemperatureC: number | null;
  facilityDefaultSoilTemperatureC: number | null;
  destinationGpsLatitude: number | null;
  destinationGpsLongitude: number | null;
  /** Total kg already applied from this delivery across all applications */
  alreadyAppliedWetKg: number;
  /** Total dry kg already applied from this delivery across all applications */
  alreadyAppliedDryKg: number;
}

export interface ApplicationPositionDefault {
  gpsLatitude: number;
  gpsLongitude: number;
}

/**
 * Default field position from the delivery's destination customer location.
 * Requires both coordinates — a destination with partial/no GPS yields no
 * prefill (the position schema enforces lat/lng as a pair).
 */
export function resolveApplicationPositionDefault({
  delivery,
}: {
  delivery:
    | Pick<
        ApplicationDeliveryOption,
        "destinationGpsLatitude" | "destinationGpsLongitude"
      >
    | null
    | undefined;
}): ApplicationPositionDefault | null {
  const gpsLatitude = delivery?.destinationGpsLatitude ?? null;
  const gpsLongitude = delivery?.destinationGpsLongitude ?? null;

  if (gpsLatitude == null || gpsLongitude == null) {
    return null;
  }

  return { gpsLatitude, gpsLongitude };
}

export interface ApplicationSoilTemperatureDefault {
  soilTemperatureSource: typeof SOIL_TEMPERATURE_SOURCE_GLOBAL;
  soilTemperatureC: number;
}

export function resolveApplicationSoilTemperatureDefault({
  delivery,
}: {
  delivery:
    | Pick<
        ApplicationDeliveryOption,
        "defaultSoilTemperatureC" | "facilityDefaultSoilTemperatureC"
      >
    | null
    | undefined;
}): ApplicationSoilTemperatureDefault | null {
  const soilTemperatureC =
    delivery?.defaultSoilTemperatureC ??
    delivery?.facilityDefaultSoilTemperatureC ??
    null;

  if (soilTemperatureC == null) {
    return null;
  }

  return {
    soilTemperatureSource: SOIL_TEMPERATURE_SOURCE_GLOBAL,
    soilTemperatureC,
  };
}

export function applicationTonsToKg(value: number | null | undefined): number | null {
  if (value == null) {
    return null;
  }

  return roundKg(value * KG_PER_TONNE);
}

/** Kept as a named re-export so the application surfaces keep one import site. */
export const formatKg = formatMassKg;

/**
 * The delivery's calendar day on its facility clock, never the viewer's. The
 * server resolves `deliveryDay` in the facility zone; a delivery without one
 * (no facility row) falls back to the zone a missing facility resolves to.
 */
export function formatApplicationDeliveryDay(delivery: Pick<ApplicationDeliveryOption, "deliveryDate" | "deliveryDay">): string {
  return delivery.deliveryDay
    ? formatDayString(delivery.deliveryDay)
    : formatFacilityDay(delivery.deliveryDate, UNKNOWN_FACILITY_TIMEZONE);
}

export function getApplicationDeliveryMassLabel(delivery: ApplicationDeliveryOption): string | null {
  if (delivery.deliveredWetMassKg != null) {
    // Without a tracked dry biochar the delivery cannot be applied, so the label says so.
    return formatWetDryStock({ wetKg: delivery.deliveredWetMassKg, dryKg: delivery.massDryKg, missing: "not tracked" });
  }

  if (delivery.massDryKg != null) {
    // The delivered wet mass is the operator's to record.
    return formatWetDryStock({ wetKg: null, dryKg: delivery.massDryKg, missing: MISSING_VALUE.notRecorded });
  }

  if (delivery.orderQuantityKg != null) {
    return formatWetDryStock({ wetKg: delivery.orderQuantityKg, dryKg: null });
  }

  return null;
}

export function formatApplicationDeliveryOptionLabel(delivery: ApplicationDeliveryOption): string {
  return [
    delivery.productBinName,
    delivery.formulationName,
    formatApplicationDeliveryDay(delivery),
    getApplicationDeliveryMassLabel(delivery),
  ]
    .filter(Boolean)
    .join(" · ");
}

/** The line an edited application was saved on, and the wet mass it applied there. */
export interface SavedPick {
  lineId: string;
  appliedKg: number;
}

/**
 * What an application may still take from one order's line: delivered minus
 * applied. An edited application gets its own saved mass back on the line it
 * was saved on, before the floor at zero, so the figure matches the save's
 * check. Null while the delivered mass is unknown.
 */
export function lineRemainingWetKg(line: Pick<ApplicationDeliveryOption, "id" | "deliveredWetMassKg" | "alreadyAppliedWetKg">, saved?: SavedPick): number | null {
  if (line.deliveredWetMassKg == null) return null;
  const own = saved && saved.lineId === line.id ? saved.appliedKg : 0;
  return Math.max(0, line.deliveredWetMassKg - line.alreadyAppliedWetKg + own);
}

export function formatApplicationDeliveryHelperText(delivery: ApplicationDeliveryOption): string {
  const remainingWetKg = lineRemainingWetKg(delivery);
  const deliveredDryKg = delivery.massDryKg;
  const remainingDryKg =
    deliveredDryKg == null
      ? null
      : Math.max(0, deliveredDryKg - delivery.alreadyAppliedDryKg);

  return formatRemainingMass({
    wetKg: remainingWetKg,
    dryKg: remainingDryKg,
  });
}

export interface ApplicationStockCues {
  /** Below the delivery picker: the delivery's remaining stock, only while the applied mass cue is hidden. */
  deliveryCue: string | undefined;
  /** Below the applied mass: what this application may draw. */
  appliedMassCue: string | undefined;
}

/**
 * The stock figure the application form shows. The applied mass cue states
 * what this application may draw (on edit it adds back this application's own
 * draw), so the delivery's Remaining now line only returns while that cue is
 * hidden: availability unknown, or an applied mass error in its place.
 */
export function applicationStockCues({
  delivery,
  availableKg,
  isEditMode,
  massError,
  overdrawError,
  orderCode,
}: {
  delivery: ApplicationDeliveryOption | undefined;
  availableKg: number | null;
  isEditMode: boolean;
  /** The picked order, on a delivery of several orders: the figure is that order's, not the trip's. */
  orderCode?: string | null;
  /** The error the applied mass field shows; it hides the cue. */
  massError?: string;
  /** The over-draw error, which states the available figure itself. */
  overdrawError?: string;
}): ApplicationStockCues {
  const showDeliveryCue =
    delivery !== undefined &&
    pickerShowsRemainingStock({ availableKg, massError, overdrawError });
  return {
    deliveryCue: showDeliveryCue
      ? formatApplicationDeliveryHelperText(delivery)
      : undefined,
    appliedMassCue:
      availableKg !== null
        ? `${formatStockLimitKg(availableKg)} available ${isEditMode ? "to this application" : orderCode ? `on ${orderCode}` : "from this delivery"}`
        : undefined,
  };
}

export function formatApplicationKgFromTons(value: number | null | undefined): string {
  return formatKg(applicationTonsToKg(value));
}

/** Field size is a surveyed parcel area — two decimals resolve a 100 m² strip. */
const FIELD_SIZE_HA_FRACTION_DIGITS = 2;
/**
 * Field size in hectares, one precision for every read surface (list column,
 * detail sheet, entity card). The unit rides with the value so a row and a
 * detail row can never disagree about which of the two carries it.
 * Returns "Not recorded" for null/undefined.
 */
export function formatFieldSizeHa(value: number | null | undefined): string {
  if (value == null || Number.isNaN(value)) return MISSING_VALUE.notRecorded;
  return `${value.toFixed(FIELD_SIZE_HA_FRACTION_DIGITS)} ha`;
}
