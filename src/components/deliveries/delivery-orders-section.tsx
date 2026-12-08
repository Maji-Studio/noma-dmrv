"use client";

/**
 * The delivery form's Orders section: one framed list of the orders on this
 * trip, the trip load as the list's footer row, and the empty states for a
 * delivery without a location or without orders. The rows come from the form
 * (`children`), because each row owns its own stock hooks.
 */
import Link from "next/link";
import type { ReactNode } from "react";
import { MapPinIcon, PackageIcon, PlusIcon } from "@phosphor-icons/react/dist/ssr";
import { FieldErrorRow } from "@/components/forms/form-error";
import { FormSection } from "@/components/forms/form-section";
import { SPINE_SECTION_TAG, type SpineMeta } from "@/components/forms/form-spine";
import { Button, buttonVariants } from "@/components/ui/button";
import { PHONE_TOUCH_TARGET } from "@/components/ui/touch-target";
import { cn } from "@/lib/utils";
import { EmptyState } from "@/components/ui/empty-state";
import { InfoHint } from "@/components/ui/tooltip";
import { formatMassKg } from "@/lib/format-utils";
import { ROW_COLUMNS } from "./delivery-line-row";

/** Below this the trip load is the one order's own wet mass, so no footer row repeats it. */
export const MIN_ORDERS_FOR_TRIP_LOAD = 2;

interface DeliveryOrdersSectionProps {
  /** The picked customer location; the list stays empty until there is one. */
  location: { id: string; name: string } | undefined;
  orderCount: number;
  /** Open orders at the location that a new row could still take. */
  openOrderCount: number;
  /** The facility's orders page, for a location with nothing open. */
  ordersHref: string;
  /** Sum of the orders' wet mass: the trip load the route and transport emissions use. Null until every order has one. */
  tripLoadKg: number | null;
  /** Set when a save was tried without an order. */
  error?: string;
  /** False on a Sent delivery that only takes its first vehicle: Add order is not offered. */
  canAdd: boolean;
  /** Add order waits while the delivery saves. */
  addDisabled?: boolean;
  onAdd: () => void;
  children: ReactNode;
  __spine?: SpineMeta;
}

function AddOrderButton({ onAdd, disabled, emptyAction }: { onAdd: () => void; disabled?: boolean; emptyAction?: boolean }) {
  return (
    <Button type="button" variant="default" size="small" className={PHONE_TOUCH_TARGET} disabled={disabled} onClick={onAdd} data-orders-empty-action={emptyAction || undefined}>
      <PlusIcon size={16} weight="bold" />
      Add order
    </Button>
  );
}

function TripLoadRow({ orderCount, tripLoadKg }: { orderCount: number; tripLoadKg: number }) {
  return (
    <div className="flex min-h-48 items-center px-16 py-8 [border-top:var(--hair-2)]" data-testid="delivery-trip-load">
      <span className={ROW_COLUMNS}>
        <span className="flex items-center gap-4 body-small font-medium text-[var(--color-text-secondary)]">
          Trip load
          <InfoHint label="More about trip load">
            {`The wet mass of the ${orderCount} orders. The route and transport emissions use it.`}
          </InfoHint>
        </span>
        <span className="col-start-2 whitespace-nowrap text-right body-medium font-medium tabular-nums text-[var(--color-text-primary)] sm:col-start-3">
          {formatMassKg(tripLoadKg)}
        </span>
      </span>
    </div>
  );
}

export function DeliveryOrdersSection({ location, orderCount, openOrderCount, ordersHref, tripLoadKg, error, canAdd, addDisabled, onAdd, children, __spine }: DeliveryOrdersSectionProps) {
  const listEmpty = orderCount === 0;
  const offerAdd = canAdd && openOrderCount > 0;
  const empty = !location ? (
    <EmptyState padding="sm" icon={<MapPinIcon size={32} />} title="Select a customer location first" description="The orders list then offers only that location's open orders." />
  ) : listEmpty ? (
    <EmptyState
      padding="sm"
      icon={<PackageIcon size={32} />}
      title="No orders on this delivery"
      description={openOrderCount > 0
        ? `${location.name} has ${openOrderCount} open ${openOrderCount === 1 ? "order" : "orders"} to choose from.`
        : `${location.name} has no open orders. Record the customer's order first.`}
      action={offerAdd ? <AddOrderButton onAdd={onAdd} disabled={addDisabled} emptyAction />
        : canAdd ? <Link href={ordersHref} data-orders-empty-action className={cn(buttonVariants({ variant: "default", size: "small" }), PHONE_TOUCH_TARGET)}>Open orders</Link> : undefined}
    />
  ) : null;
  return (
    <FormSection
      title="Orders"
      icon={<PackageIcon size={14} weight="bold" />}
      fields={["lines"]}
      __spine={__spine}
      // The empty list carries its own Add order, so the header holds it only beside a list.
      actions={location && offerAdd && !listEmpty ? <AddOrderButton onAdd={onAdd} disabled={addDisabled} /> : undefined}
    >
      {empty ?? (
        <div className="[border:var(--hair-2)] bg-[var(--color-background-white)]">
          <ul className="flex flex-col">{children}</ul>
          {/* A sum: left out until every order has its wet mass, each of which shows its own gap. */}
          {orderCount >= MIN_ORDERS_FOR_TRIP_LOAD && tripLoadKg != null && <TripLoadRow orderCount={orderCount} tripLoadKg={tripLoadKg} />}
        </div>
      )}
      <FieldErrorRow id="lines-error" message={error} />
    </FormSection>
  );
}

// Joins the FormSpine rail like FormSection does.
(DeliveryOrdersSection as unknown as Record<string, boolean>)[SPINE_SECTION_TAG] = true;
