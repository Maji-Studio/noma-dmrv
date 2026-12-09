import type { Page } from "@playwright/test";
import { selectEntity } from "../fixtures/page-helpers";

/**
 * A new delivery's first order, as the location-first form takes it: the
 * customer location, then an order in the row the location opens, then the
 * source bin (picked again even when the form preselected it). `orderText`
 * picks the order whose option contains it; without it, the first open order.
 */
export async function pickDeliveryOrder(
  page: Page,
  { location, bin, orderText }: {
    location: { id: string; name: string | null };
    bin: { id: string; name: string };
    orderText?: string;
  },
) {
  await selectEntity(page, "Customer location", location.id, location.name ?? undefined);
  const row = page.getByTestId("delivery-order-0");
  await row.locator('[data-testid="entity-select-trigger"]').first().click();
  const options = page.locator('[role="option"][data-testid^="entity-option-"]:not([aria-disabled="true"])');
  await (orderText ? options.filter({ hasText: orderText }) : options).first().click();
  await selectEntity(page, "Source bin", bin.id, bin.name);
}
