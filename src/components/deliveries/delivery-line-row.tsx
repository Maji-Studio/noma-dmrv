"use client";

/**
 * One order on a delivery, as a row of the Orders list. Every order starts with
 * the same header line: code and product, then (closed) bin and wet mass. Open,
 * the whole order is tinted and its fields follow the header, so each order has
 * exactly one header and one trash. The fields are a Base UI Collapsible panel,
 * so opening one order and closing another animates the height instead of
 * jumping. Trash and chevron form a fixed action column on the header line.
 */
import type { ReactNode } from "react";
import { Collapsible } from "@base-ui/react/collapsible";
import { CaretDownIcon, TrashIcon } from "@phosphor-icons/react/dist/ssr";
import { REVEAL_EVENT } from "@/components/forms/form-error-summary-dom";
import { Button } from "@/components/ui/button";
import { ICON_BUTTON_TOUCH_PROPS } from "@/components/ui/touch-target";
import { formatMassKg } from "@/lib/format-utils";
import { cn } from "@/lib/utils";

export interface DeliveryLineSummary {
  /** The order's code, or null while the row is still a blank order. */
  orderCode: string | null;
  productName: string | null;
  binName: string | null;
  wetMassKg: number | null;
}

/** The same hairline between rows as the Removal sheet's Records list. */
export const ROW_DIVIDER = "[border-top:var(--row-divider)] first:[border-top:none]";
/**
 * Order and product take the rest; bin and wet mass keep their own columns so
 * closed rows and the trip load line up. The last track stays empty under the
 * action column on the first line; on a phone the second line (product and
 * bin) runs under it at full width.
 */
export const ROW_COLUMNS =
  "grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto_76px] items-baseline gap-x-16 gap-y-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,9rem)_5.5rem_76px]";
/** The action column: trash and chevron, two 32px slots 12px apart (76px, the last ROW_COLUMNS track). */
const ACTION_COLUMN = "absolute right-16 top-12 z-[1] flex items-center gap-12";
/** Height animation as the shared Accordion panel does it (200ms ease-out), on Base UI's measured panel height. */
const PANEL_MOTION =
  "h-[var(--collapsible-panel-height)] overflow-hidden transition-[height] duration-200 ease-out data-[starting-style]:h-0 data-[ending-style]:h-0 motion-reduce:transition-none";

function RowActions({ name, open, panelId, disabled, disabledReason, onToggle, onRemove }: {
  name: string;
  open: boolean;
  panelId: string;
  disabled: boolean;
  disabledReason?: string;
  onToggle: () => void;
  onRemove: () => void;
}) {
  return (
    <div className={ACTION_COLUMN}>
      <Button
        type="button"
        variant="destructive"
        {...ICON_BUTTON_TOUCH_PROPS}
        disabled={disabled}
        onClick={(event) => {
          event.stopPropagation();
          onRemove();
        }}
        aria-label={`Remove ${name}`}
        aria-description={disabledReason}
      >
        <TrashIcon size={16} weight="bold" />
      </Button>
      <Button
        type="button"
        variant="noOutline"
        {...ICON_BUTTON_TOUCH_PROPS}
        onClick={(event) => {
          event.stopPropagation();
          onToggle();
        }}
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={`${open ? "Close" : "Open"} ${name}`}
      >
        <CaretDownIcon size={16} weight="bold" className={cn("transition-transform duration-200 motion-reduce:transition-none", open && "rotate-180")} />
      </Button>
    </div>
  );
}

/**
 * The order's header line; the whole line opens or closes it. Open, the fields
 * below show the bin and wet mass, so the header keeps only the code and product.
 */
function RowHeader({ index, summary, open, hasError, onToggle }: {
  index: number;
  summary: DeliveryLineSummary;
  open: boolean;
  hasError: boolean;
  onToggle: () => void;
}) {
  const { orderCode, productName } = summary;
  const binName = open ? null : summary.binName;
  const { wetMassKg } = summary;
  return (
    <button
      type="button"
      tabIndex={-1}
      onClick={onToggle}
      className={cn("flex w-full min-h-56 items-start px-16 py-16 text-left transition-colors focus:outline-none", !open && "hover:bg-[var(--row-hover-bg)]")}
    >
      <span className="sr-only">Order {index + 1}: </span>
      {/* On a phone the second line starts below the trash's 44px hit area, so a tap on it never removes the order (#1832). */}
      <span className={cn(ROW_COLUMNS, "max-sm:gap-y-10")}>
        {/* Open, the title takes the bin and mass tracks too, so a long product name stays on one line. */}
        <span className={cn("flex min-w-0 flex-wrap items-baseline gap-x-8", open && "col-span-2 sm:col-span-3")}>
          <span className="body-medium font-medium text-[var(--color-text-primary)]">{orderCode ?? "New order"}</span>
          {orderCode && productName && <span className="hidden body-small text-[var(--color-text-secondary)] sm:inline">{productName}</span>}
        </span>
        {/* On a phone the product joins the bin on one second line, so neither wraps word by word beside the mass. */}
        <span className={cn("col-span-full row-start-2 body-small text-[var(--color-text-secondary)]", !open && "sm:col-span-1 sm:col-start-2 sm:row-start-1", open && "sm:hidden")}>
          {orderCode && productName && <span className="sm:hidden">{productName}{binName ? ", " : ""}</span>}
          {binName ?? (orderCode && !open ? "No bin yet" : null)}
        </span>
        {!open && (
          <span className="col-start-2 row-start-1 whitespace-nowrap text-right body-medium tabular-nums text-[var(--color-text-primary)] sm:col-start-3">
            {wetMassKg != null ? formatMassKg(wetMassKg) : null}
          </span>
        )}
        {hasError && !open && (
          <span className="col-span-full body-caption text-[var(--color-signal-red)]">Open this order to fix it.</span>
        )}
      </span>
    </button>
  );
}

/**
 * The fields stay mounted while the row is closed, so a refusal the server files
 * on a closed order still finds its control, and an entered value is not lost.
 */
export function DeliveryLineRow({ index, summary, open, hasError, panelId, removeDisabled = false, removeLockedReason, onToggle, onRemove, children }: {
  index: number;
  summary: DeliveryLineSummary;
  open: boolean;
  hasError: boolean;
  panelId: string;
  removeDisabled?: boolean;
  /** Why a locked saved order cannot be removed; the lock notice above the form states it too. */
  removeLockedReason?: string;
  onToggle: () => void;
  onRemove: () => void;
  children: ReactNode;
}) {
  const name = summary.orderCode ?? `order ${index + 1}`;
  return (
    <li className={cn("relative transition-colors duration-200 motion-reduce:transition-none", ROW_DIVIDER, open && "bg-[var(--color-surface-light)]")} data-testid={`delivery-order-${index}`}>
      <RowActions name={name} open={open} panelId={panelId} disabled={removeDisabled || !!removeLockedReason} disabledReason={removeLockedReason} onToggle={onToggle} onRemove={onRemove} />
      <RowHeader index={index} summary={summary} open={open} hasError={hasError} onToggle={onToggle} />
      <Collapsible.Root open={open}>
        <Collapsible.Panel id={panelId} keepMounted className={PANEL_MOTION}>
          {/* An error summary link to a field in a closed order opens it (form-error-summary-dom). */}
          <div
            data-reveal=""
            ref={(node) => {
              if (!node) return;
              const reveal = () => { if (!open) onToggle(); };
              node.addEventListener(REVEAL_EVENT, reveal);
              return () => node.removeEventListener(REVEAL_EVENT, reveal);
            }}
            className="flex flex-col gap-20 px-16 pt-4 pb-20"
          >
            {children}
          </div>
        </Collapsible.Panel>
      </Collapsible.Root>
    </li>
  );
}
