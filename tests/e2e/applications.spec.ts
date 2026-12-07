/**
 * Application + Credit Batch UI CRUD Tests
 *
 * Tests creating applications and credit batches through the browser UI.
 * Depends on deliveries existing in the system (created by distribution tests or seeded).
 *
 * Chain: Delivery → Application → Credit Batch
 */
import type { Page } from "@playwright/test";
import { test, expect, type SeededChainData } from "./fixtures";
import {
  ACTION_LABEL_PREFIX,
  creditBatchRows,
  expectNoEntityOptions,
  getCreatedActionCode,
  getListedActionCodes,
  selectEntity,
  selectFirstCreditBatchProductionRun,
  selectFirstEntity,
  waitForSideSheet,
  waitForSideSheetClose,
  waitForFacilityHydration,
} from "./fixtures/page-helpers";
import { fillStockMoisture } from "./helpers/stock-moisture";
import { chooseRunStatus } from "./helpers/run-status";

const PRODUCTION_RUN_DATE = "2025-06-15";

async function createProductionRunForCreditBatch(
  page: Page,
  seededData: SeededChainData,
  date: string,
) {
  await page.goto(`/production-runs?facility=${seededData.facility.id}`);
  await waitForFacilityHydration(page, seededData.facility.name);
  const existingRunCodes = await getListedActionCodes(page);

  await page.click('button:has-text("New production run")');
  await waitForSideSheet(page);

  await chooseRunStatus(page, "running");
  await selectEntity(
    page,
    "Reactor",
    seededData.reactor.id,
    seededData.reactor.identifier,
  );
  await page.fill('input[name="startDate"]', date);
  await page.fill('input[name="startTime"]', "08:00");
  await selectEntity(
    page,
    "Source Bin",
    seededData.feedstockStorageLocation.id,
    seededData.feedstockStorageLocation.name,
  );
  await page.fill('input[name="feedstockDraws.0.wetMassKg"]', "50");
  await page.fill('input[name="feedstockMoisturePercent"]', "15");
  await selectEntity(
    page,
    "Biochar Storage",
    seededData.biocharStorageLocation.id,
    seededData.biocharStorageLocation.name,
  );
  await page.fill('input[name="biocharOutputKg"]', "10");
  await page.fill('input[name="biocharMoisturePercent"]', "10");

  await page
    .locator('[role="dialog"]')
    .locator('button:has-text("Create production run")')
    .click();
  await waitForSideSheetClose(page);
  const createdRunCode = await getCreatedActionCode(page, existingRunCodes);

  // A post-create list refetch can re-render the row and detach the menu's
  // "Edit" item mid-click, so retry the open->Edit sequence instead of waiting
  // for network idle (CI dev servers may never settle within budget).
  await expect(async () => {
    await page
      .locator("tbody")
      .getByRole("button", {
        name: `${ACTION_LABEL_PREFIX}${createdRunCode}`,
        exact: true,
      })
      .click({ timeout: 5000 });
    await page.getByRole("menuitem", { name: "Edit" }).click({ timeout: 5000 });
  }).toPass({ timeout: 30000 });
  await waitForSideSheet(page);
  await page.fill('input[name="endDate"]', date);
  await page.fill('input[name="endTime"]', "12:00");
  await chooseRunStatus(page, "complete");
  await page
    .locator('[role="dialog"]')
    .getByRole("button", { name: "Save changes" })
    .click();
  await waitForSideSheetClose(page);
}

test.describe("Application + Credit Batch UI CRUD", () => {
  test("create application via UI form", async ({
    adminPage: page,
    seededData,
  }) => {
    const ordersUrl = `/orders?facility=${seededData.facility.id}`;
    const deliveriesUrl = `/deliveries?facility=${seededData.facility.id}`;
    const applicationsUrl = `/applications?facility=${seededData.facility.id}`;

    // First, we need a delivery to exist. Create an order and delivery first.
    // Step 1: Create an order
    await page.goto(ordersUrl);
    await waitForFacilityHydration(page, seededData.facility.name);
    await page.click('button:has-text("New order")');
    await waitForSideSheet(page);

    const today = new Date().toISOString().split("T")[0];
    await page.fill('input[name="orderDate"]', today);
    await selectEntity(page, "Customer", seededData.customer.id, seededData.customer.name);

    // Wait for customer locations to load (cascading from customer selection)
    await selectEntity(page, "Customer location", seededData.customerLocation.id, seededData.customerLocation.name);

    await selectEntity(
      page,
      "Formulation", seededData.formulation.id, seededData.formulation.name
    );
    await page.selectOption('select[name="packaging"]', "loose");
    await page.fill('input[name="quantityKg"]', "10000");

    const dialog = page.locator('[role="dialog"]');
    await dialog.locator('button:has-text("Create order")').click();
    await waitForSideSheetClose(page);

    // Step 2: Create a delivery for this order
    await page.goto(deliveriesUrl);
    await waitForFacilityHydration(page, seededData.facility.name);
    await page.click('button:has-text("New delivery")');
    await waitForSideSheet(page);

    // Applications require a delivered delivery (issue #284)
    // The location comes first; its first open order row then opens on its own.
    await selectEntity(page, "Customer location", seededData.customerLocation.id, seededData.customerLocation.name);
    await page.getByTestId("delivery-order-0").locator('[data-testid="entity-select-trigger"]').first().click();
    await page.locator('[role="option"][data-testid^="entity-option-"]').first().click();
    await selectEntity(page, "Actual source bin", seededData.productStorageLocation.id, seededData.productStorageLocation.name);
    await selectEntity(page, "Vehicle", seededData.vehicle.id, seededData.vehicle.name);
    await page.fill('input[name="lines.0.deliveredWetMassKg"]', "10000");
    await fillStockMoisture(page, "delivery", "10");

    await page.locator('[role="dialog"]').locator('button:has-text("Create delivery")').click();
    await waitForSideSheetClose(page);

    // Step 3: Create an application
    await page.goto(applicationsUrl);
    await waitForFacilityHydration(page, seededData.facility.name);

    await page.click('button:has-text("New application")');
    await waitForSideSheet(page);

    await page.fill('input[name="applicationDate"]', today);

    // Select the first available delivery
    await selectFirstEntity(page, "Delivery");

    // Fill required and optional fields
    await page.fill('input[name="biocharAppliedKg"]', "5000");
    await expect(
      page.locator('input[name="biocharAppliedDryTons"]'),
    ).toHaveCount(0);
    await page.fill('input[name="fieldSizeHa"]', "2");
    await page.fill('input[name="fieldIdentifier"]', "E2E-Field-01");
    await page.fill('input[name="cropType"]', "maize");

    await expect(
      page.getByRole("radio", { name: /Customer location/ }),
    ).toBeChecked();
    const visualEvidenceOption = page.getByRole("radio", {
      name: /Visual evidence/,
    });
    await expect(visualEvidenceOption).toBeVisible();
    await expect(visualEvidenceOption).toBeDisabled();
    await expect(
      visualEvidenceOption
        .locator("..")
        .getByText("Available later", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("Supporting evidence", { exact: true }),
    ).toBeVisible();
    await expect(
      page.locator(
        'input[type="file"][accept="image/*,application/pdf,.pdf"]',
      ),
    ).toHaveCount(1);

    await page.locator('[role="dialog"]').locator('button:has-text("Create application")').click();
    await waitForSideSheetClose(page);

    // Verify application appears in list
    await expect(
      page.locator("table tbody tr, [role='row']").first()
    ).toBeVisible({ timeout: 10000 });

    // Regression: the saved 4,500 kg derived dry mass is not retained as a
    // hidden manual form value. Reducing wet mass must submit with a freshly
    // derived dry mass rather than fail dry <= wet validation invisibly.
    const firstApplicationRow = page.locator("tbody tr").first();
    await firstApplicationRow
      .getByRole("button", { name: /Actions for/ })
      .click();
    await page.getByRole("menuitem", { name: "Edit" }).click();
    await waitForSideSheet(page);
    await expect(
      page.locator('input[name="biocharAppliedDryTons"]'),
    ).toHaveCount(0);
    await page.fill('input[name="biocharAppliedKg"]', "4000");
    await page
      .locator('[role="dialog"]')
      .getByRole("button", { name: "Update application" })
      .click();
    await waitForSideSheetClose(page);

  });

  test("requires a completed delivery before an application can be recorded", async ({
    adminPage: page,
    seededData,
  }) => {
    const today = new Date().toISOString().split("T")[0];

    // Step 1: Create an order
    await page.goto(`/orders?facility=${seededData.facility.id}`);
    await waitForFacilityHydration(page, seededData.facility.name);
    await page.click('button:has-text("New order")');
    await waitForSideSheet(page);

    await page.fill('input[name="orderDate"]', today);
    await selectEntity(page, "Customer", seededData.customer.id, seededData.customer.name);
    await selectEntity(page, "Customer location", seededData.customerLocation.id, seededData.customerLocation.name);
    await selectEntity(
      page,
      "Formulation", seededData.formulation.id, seededData.formulation.name
    );
    await page.selectOption('select[name="packaging"]', "loose");
    await page.fill('input[name="quantityKg"]', "10000");

    await page.locator('[role="dialog"]').locator('button:has-text("Create order")').click();
    await waitForSideSheetClose(page);

    // An order reserves no stock and is not an application source. Without a
    // posted delivery, custody cannot advance to application.
    await page.goto(`/applications?facility=${seededData.facility.id}`);
    await waitForFacilityHydration(page, seededData.facility.name);
    await page.click('button:has-text("New application")');
    await waitForSideSheet(page);
    await expectNoEntityOptions(page, "Delivery");
    await page.locator('[role="dialog"]').getByRole("button", { name: "Create application", exact: true }).click();
    await expect(page.locator("#deliveryId-error")).toBeVisible();
    await expect(page.locator('[role="dialog"]')).toBeVisible();
  });

  test("create credit batch via UI form", async ({
    adminPage: page,
    seededData,
  }) => {
    await createProductionRunForCreditBatch(
      page,
      seededData,
      PRODUCTION_RUN_DATE,
    );

    await page.goto(`/credit-batches?facility=${seededData.facility.id}&view=list`);
    await waitForFacilityHydration(page, seededData.facility.name);

    await page.click('button:has-text("New credit batch")');
    await waitForSideSheet(page);

    // Fill Overview section
    await page.fill('input[name="startDate"]', PRODUCTION_RUN_DATE);
    await page.fill('input[name="endDate"]', PRODUCTION_RUN_DATE);

    await selectFirstCreditBatchProductionRun(page, seededData.feedstockType);

    // Durability is snapshotted from the facility default and rendered read-only.

    // Submit
    await page.locator('[role="dialog"]').locator('button:has-text("Create credit batch")').click();
    await waitForSideSheetClose(page);

    // Verify credit batch appears in list
    await expect(creditBatchRows(page).first()).toBeVisible({ timeout: 10000 });
  });
});
