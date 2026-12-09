"use client";

/**
 * The application form's delivery pick: the delivery first, then, when it
 * carried several orders, the one order this field received. An application
 * draws from one order's line, so a delivery with one order needs no choice and
 * that order reads as text. A field that got two products is two applications.
 */
import { ChoiceCardGroup } from "@/components/forms/choice-card-group";
import { EntitySelect } from "@/components/forms/entity-select/entity-select";
import type { EntityOption } from "@/components/forms/entity-select/types";
import { FormField } from "@/components/forms/form-field";
import { formatMassKg } from "@/lib/format-utils";
import { formatStockLimitKg } from "@/lib/stock-overdraw";
import {
  formatApplicationDeliveryDay,
  formatApplicationDeliveryOptionLabel,
  lineRemainingWetKg,
  type ApplicationDeliveryOption,
  type SavedPick,
} from "./mass-utils";

const ORDER_LABEL = "Order on this delivery";

/** What this application may still take from a line; an unknown delivered mass offers nothing. */
const lineAvailableToKg = (line: ApplicationDeliveryOption, saved: SavedPick | undefined) => lineRemainingWetKg(line, saved) ?? 0;

/** "OR-031 · Pure biochar": the order's row title. */
const lineTitle = (line: ApplicationDeliveryOption) =>
  [line.orderCode, line.formulationName].filter(Boolean).join(" · ");

/** "From Blend bay 3": the bin the order was loaded from. */
const lineSource = (line: ApplicationDeliveryOption) => (line.productBinName ? `From ${line.productBinName}` : undefined);

/** "From Blend bay 3, 800 kg left to apply": the bin the order was loaded from, then what is left. */
const lineDescription = (line: ApplicationDeliveryOption, saved: SavedPick | undefined) =>
  [line.productBinName && `From ${line.productBinName}`, `${formatStockLimitKg(lineAvailableToKg(line, saved))} left to apply`].filter(Boolean).join(", ");

/**
 * One option per delivery. A delivery with one order reads like that order; several read as the trip:
 * its code, orders, day and wet mass (left out while an order has none), and "fully applied" once no
 * order has anything left for this application.
 */
export function deliveryPickOptions(deliveries: readonly ApplicationDeliveryOption[], saved: SavedPick | undefined): EntityOption[] {
  const byTrip = new Map<string, ApplicationDeliveryOption[]>();
  for (const line of deliveries) byTrip.set(line.deliveryId, [...(byTrip.get(line.deliveryId) ?? []), line]);
  return Array.from(byTrip.values(), (lines) => {
    const first = lines.find((line) => line.id === saved?.lineId) ?? lines[0];
    const delivered = first.status === "delivered";
    if (lines.length === 1) {
      const name = formatApplicationDeliveryOptionLabel(first);
      return { id: first.deliveryId, code: first.code, name: delivered ? name : `${name} · not yet delivered`, disabled: !delivered };
    }
    const allMassed = lines.every((line) => line.deliveredWetMassKg != null);
    const fullyApplied = delivered && lines.every((line) => lineAvailableToKg(line, saved) <= 0);
    const name = [
      first.code,
      lines.map((line) => line.orderCode).filter(Boolean).join(", "),
      formatApplicationDeliveryDay(first),
      allMassed && `${formatMassKg(lines.reduce((total, line) => total + (line.deliveredWetMassKg ?? 0), 0))} wet mass`,
      !delivered && "not yet delivered",
      fullyApplied && "fully applied",
    ].filter(Boolean).join(" · ");
    // Several orders name their products below, so a search by formulation finds the trip too.
    const products = [...new Set(lines.map((line) => line.formulationName).filter(Boolean))].join(", ");
    return { id: first.deliveryId, code: first.code, name, disabled: !delivered || fullyApplied, ...(products ? { subtitle: products } : {}) };
  });
}

interface ApplicationDeliveryPickProps {
  deliveries: readonly ApplicationDeliveryOption[];
  options: EntityOption[];
  deliveryId: string;
  /** The one order line the application draws from; "" until a delivery with several orders gets its pick. */
  lineId: string;
  /** An edited application's saved line and applied mass. */
  saved?: SavedPick;
  disabled: boolean;
  deliveryError?: string;
  lineError?: string;
  /** The picked line's remaining stock, shown under the delivery only when it carries one order. */
  deliveryCue?: string;
  /** The applied mass shows no figure for what is left (no cue, or an error that hides it without stating it): the picked order keeps its balance. */
  massCueHidden?: boolean;
  onDeliveryChange: (deliveryId: string) => void;
  onLineChange: (lineId: string) => void;
  /** The line field's blur: on the delivery while it picks the line, on the order group once there is one. */
  onBlur?: () => void;
}

export function ApplicationDeliveryPick({
  deliveries, options, deliveryId, lineId, saved, disabled, deliveryError, lineError, deliveryCue, massCueHidden = false, onDeliveryChange, onLineChange, onBlur,
}: ApplicationDeliveryPickProps) {
  const lines = deliveries.filter((line) => line.deliveryId === deliveryId);
  return (
    <>
      <FormField id="deliveryId" label="Delivery" error={deliveryError} required cue={lines.length <= 1 ? deliveryCue : undefined} helperText="Choose a delivery by order, formulation, and kg.">
        <EntitySelect
          id="deliveryId"
          // A delivery with one order has no order pick, so the server's refusal on its line shows here.
          fieldName={lines.length > 1 ? "deliveryId" : "deliveryLineId"}
          optionLabel="delivery"
          placeholder="Select delivery..."
          disabled={disabled}
          error={!!deliveryError}
          options={options}
          value={deliveryId}
          onBlur={lines.length > 1 ? undefined : onBlur}
          onChange={(id) => onDeliveryChange(id ?? "")}
        />
      </FormField>
      {/* The delivery's option already names its bin and product, and the applied mass states what is left: only the order is new. */}
      {lines.length === 1 && lines[0].orderCode && (
        <div className="flex flex-col gap-6" data-testid="application-order-readonly">
          <span className="body-small font-medium text-[var(--color-text-secondary)]">{ORDER_LABEL}</span>
          <span className="body-medium text-[var(--color-text-primary)]">{lines[0].orderCode}</span>
        </div>
      )}
      {lines.length > 1 && (
        <FormField id="deliveryLineId" label={ORDER_LABEL} required error={lineError}>
          <ChoiceCardGroup
            id="deliveryLineId"
            // Named for the field, so a refusal of the picked order shows here with its reason.
            name="deliveryLineId"
            legend={ORDER_LABEL}
            required
            singleColumn
            radioIndicator
            value={lineId}
            onValueChange={onLineChange}
            onBlur={onBlur}
            error={!!lineError}
            disabled={disabled}
            options={lines.map((line) => ({
              value: line.id,
              title: lineTitle(line),
              // The picked order's remainder is stated once, beside the applied mass; the others keep theirs to compare.
              // While a mass error hides that cue, the picked order keeps its own, so the operator still sees what is left.
              description: line.id === lineId && !massCueHidden ? lineSource(line) : lineDescription(line, saved),
              disabled: lineAvailableToKg(line, saved) <= 0 && line.id !== lineId,
            }))}
          />
        </FormField>
      )}
    </>
  );
}
