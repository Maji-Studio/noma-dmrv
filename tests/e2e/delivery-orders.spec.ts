/**
 * Delivery with several orders (issue #1797)
 *
 * A delivery is one trip to one customer location that carries a list of
 * orders, each with one source bin. An application then picks one of those
 * orders on the delivery.
 */
import type { Page } from "@playwright/test";
import { test, expect, type SeededChainData } from "./fixtures";
import { fillStockMoisture } from "./helpers/stock-moisture";
import {
  selectEntity,
  waitForFacilityHydration,
  waitForSideSheet,
  waitForSideSheetClose,
} from "./fixtures/page-helpers";

const ORDER_KG = ["1000", "600"] as const;
/** Each order's option names what it has open, which tells the two orders apart. */
const OPEN_TEXT = ["1,000 kg wet mass open", "600 kg wet mass open"] as const;
const MOISTURE_PERCENT = "10";
const TRIP_LOAD_KG = "1,600 kg";

async function createOrder(page: Page, seededData: SeededChainData, quantityKg: string) {
  await page.goto(`/orders?facility=${seededData.facility.id}`);
  await waitForFacilityHydration(page, seededData.facility.name);
  await page.click('button:has-text("New order")');
  await waitForSideSheet(page);
  await page.fill('input[name="orderDate"]', "2026-03-02");
  await selectEntity(page, "Customer", seededData.customer.id, seededData.customer.name);
  await selectEntity(page, "Customer location", seededData.customerLocation.id, seededData.customerLocation.name);
  await selectEntity(page, "Formulation", seededData.formulation.id, seededData.formulation.name);
  await page.selectOption('select[name="packaging"]', "loose");
  await page.fill('input[name="quantityKg"]', quantityKg);
  await page.locator('[role="dialog"]').locator('button:has-text("Create order")').click();
  await waitForSideSheetClose(page);
}

/** Picks the order with this open mass in a row's order select, and returns the code the row then shows. */
async function pickOrder(page: Page, rowIndex: number, openText: string) {
  const row = page.getByTestId(`delivery-order-${rowIndex}`);
  const trigger = row.locator('[data-testid="entity-select-trigger"]').first();
  await trigger.click();
  await page.locator('[role="option"][data-testid^="entity-option-"]').filter({ hasText: openText }).click();
  await expect(trigger).toContainText(/OR-/);
  return ((await trigger.textContent()) ?? "").match(/OR-[A-Z0-9-]+/)![0];
}

async function createApplication(page: Page, seededData: SeededChainData, orderCode: string, field: string) {
  await page.goto(`/applications?facility=${seededData.facility.id}`);
  await waitForFacilityHydration(page, seededData.facility.name);
  await page.click('button:has-text("New application")');
  await waitForSideSheet(page);
  // The delivery carries two orders, so none is picked until the operator chooses.
  await page.getByTestId("entity-select-trigger").first().click();
  await page.locator('[role="option"][data-testid^="entity-option-"]').first().click();
  // The radio is visually hidden under its card: press the card, as the operator does.
  const radio = page.getByRole("radio", { name: new RegExp(orderCode) });
  await page.locator("label").filter({ has: radio }).click();
  await expect(radio).toBeChecked();
  await expect(page.locator('input[name="biocharAppliedKg"]')).not.toHaveValue("");
  await page.fill('input[name="fieldSizeHa"]', "2");
  await page.fill('input[name="fieldIdentifier"]', field);
  await page.fill('input[name="cropType"]', "maize");
  await page.locator('[role="dialog"]').locator('button:has-text("Create application")').click();
  await waitForSideSheetClose(page);
}

test.describe("Delivery with several orders", () => {
  test("a two-order delivery is created, then each order gets an application", async ({
    adminPage: page,
    seededData,
    cleanupTestData,
  }) => {
    void cleanupTestData;
    test.setTimeout(240_000);
    for (const quantityKg of ORDER_KG) await createOrder(page, seededData, quantityKg);

    await page.goto(`/deliveries?facility=${seededData.facility.id}`);
    await waitForFacilityHydration(page, seededData.facility.name);
    await page.click('button:has-text("New delivery")');
    await waitForSideSheet(page);

    // Before a location is picked, the list says so.
    await expect(page.getByText("Select a customer location first")).toBeVisible();
    await selectEntity(page, "Customer location", seededData.customerLocation.id, seededData.customerLocation.name);

    // The location's first order row opens on its own; the only bin and the open mass are prefilled.
    const largeOrder = await pickOrder(page, 0, OPEN_TEXT[0]);
    await expect(page.locator('[id="lines.0.storageLocationId"]')).toContainText(seededData.productStorageLocation.name);
    await expect(page.locator('[id="lines.0.deliveredWetMassKg"]')).not.toHaveValue("");
    await expect(page.getByTestId("delivery-order-0").getByText("Load from")).toBeVisible();
    await fillStockMoisture(page, "delivery", MOISTURE_PERCENT, 0);

    await page.getByRole("button", { name: "Add order" }).click();
    const smallOrder = await pickOrder(page, 1, OPEN_TEXT[1]);
    await expect(page.locator('[id="lines.1.deliveredWetMassKg"]')).not.toHaveValue("");
    await expect(page.getByTestId("delivery-order-1").getByText("Load from")).toBeVisible();
    await fillStockMoisture(page, "delivery", MOISTURE_PERCENT, 1);
    // Two orders: the trip load is the list's footer row.
    await expect(page.getByTestId("delivery-trip-load")).toBeVisible();

    await selectEntity(page, "Vehicle", seededData.vehicle.id, seededData.vehicle.name);
    await page.locator('[role="dialog"]').locator('button:has-text("Create delivery")').click();
    await waitForSideSheetClose(page);

    // One row for the delivery, with both orders.
    const rows = page.locator("tbody tr");
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText(TRIP_LOAD_KG);
    await expect(rows.first().locator("td").nth(2)).toContainText(",");

    // Both orders draw from one bin: the saved delivery opens without a lock and takes a mass change.
    await page.getByRole("button", { name: /Actions for/ }).first().click();
    await page.getByRole("menuitem", { name: "Edit" }).click();
    await waitForSideSheet(page);
    await expect(page.getByText(/Correction blocked/)).toHaveCount(0);
    // The 1,000 kg order is loaded with 900 kg instead.
    const largeRow = page.locator('[data-testid^="delivery-order-"]').filter({ hasText: largeOrder });
    await largeRow.getByRole("button", { name: `Open ${largeOrder}` }).click();
    await largeRow.locator('input[name$=".deliveredWetMassKg"]').fill("900");
    await expect(page.getByRole("button", { name: "Save changes" })).toBeEnabled();
    await page.getByRole("button", { name: "Save changes" }).click();
    await waitForSideSheetClose(page);
    await expect(page.locator("tbody tr").first()).toContainText("1,500 kg");

    // Each order gets its own application from the same delivery.
    await createApplication(page, seededData, largeOrder, "E2E-Field-A");
    await createApplication(page, seededData, smallOrder, "E2E-Field-B");
    await page.goto(`/applications?facility=${seededData.facility.id}`);
    await waitForFacilityHydration(page, seededData.facility.name);
    await expect(page.locator("tbody tr")).toHaveCount(2);
    // Each application took what its order delivered: 900 kg on the large order, 600 kg on the small one.
    await expect(page.locator("tbody tr").filter({ hasText: "900 kg" })).toHaveCount(1);
    await expect(page.locator("tbody tr").filter({ hasText: "600 kg" })).toHaveCount(1);
  });

  test("the order rows work with the keyboard and name their order", async ({ adminPage: page, seededData, cleanupTestData }) => {
    void cleanupTestData;
    test.setTimeout(180_000);
    for (const quantityKg of ORDER_KG) await createOrder(page, seededData, quantityKg);
    await page.goto(`/deliveries?facility=${seededData.facility.id}`);
    await waitForFacilityHydration(page, seededData.facility.name);
    await page.click('button:has-text("New delivery")');
    await waitForSideSheet(page);
    await selectEntity(page, "Customer location", seededData.customerLocation.id, seededData.customerLocation.name);
    await pickOrder(page, 0, OPEN_TEXT[0]);
    await page.getByRole("button", { name: "Add order" }).click();
    await pickOrder(page, 1, OPEN_TEXT[1]);

    // The second order is open, the first is a closed row whose controls name its order code.
    const open = page.getByRole("button", { name: /^Open OR-/ });
    await expect(open).toHaveCount(1);
    const first = page.getByTestId("delivery-order-0").getByRole("button", { name: /^(Open|Close) OR-/ });
    await first.focus();
    await page.keyboard.press("Enter");
    await expect(first).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Space");
    await expect(first).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByRole("button", { name: /^Remove OR-/ })).toHaveCount(2);

    // Deleting from the keyboard leaves the focus on a row control, not on the page.
    await page.getByRole("button", { name: /^Remove OR-/ }).first().focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: /^Remove OR-/ })).toHaveCount(1);
    await expect(page.locator(":focus")).toHaveAttribute("aria-expanded", /true|false/);
  });
});
