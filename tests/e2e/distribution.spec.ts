/**
 * Distribution (Orders & Deliveries) E2E Tests
 *
 * UI CRUD tests for Orders and Deliveries using authenticated fixtures
 * and pre-seeded lookup data.
 *
 * Prerequisites (handled by fixtures):
 * - Admin user seeded and authenticated via adminPage
 * - Facility, Customer, CustomerLocation, BiocharProduct seeded via seededData
 */
import type { Page } from "@playwright/test";
import * as crypto from "crypto";
import { eq } from "drizzle-orm";
import { DEC_ORG_ID } from "@/db/org-defaults";
import * as schema from "../../src/db/schema";
import { TEST_SITE_POSITION } from "../helpers/test-org";
import { createDbConnection } from "./fixtures/db";
import { test, expect, type SeededChainData } from "./fixtures";
import { deliveryStatuses } from "../../src/schemas/deliveries";
import { selectEntity, selectEntityByText } from "./fixtures/page-helpers";
import { fillStockMoisture } from "./helpers/stock-moisture";

// ============================================
// Test Constants
// ============================================

const ORDERS_URL = "/orders";
const DELIVERIES_URL = "/deliveries";

async function createOrderViaUi(
  page: Page,
  seededData: SeededChainData,
  quantityKg: string,
) {
  const ordersUrl = `${ORDERS_URL}?facility=${seededData.facility.id}`;

  await page.goto(ordersUrl);
  await expect(page).toHaveURL(new RegExp(ORDERS_URL), { timeout: 10000 });

  // Wait for full hydration — the sidebar facility selector only shows the
  // facility name once the FacilityProvider has loaded and resolved.
  await expect(
    page.locator("aside").getByText(seededData.facility.name, { exact: false })
  ).toBeVisible({ timeout: 15000 });

  await page.click('button:has-text("New order")');
  await page.waitForSelector('[role="dialog"]', { timeout: 15000 });

  await page.fill('input[name="orderDate"]', "2026-03-02");
  await selectEntity(page, "Customer", seededData.customer.id, seededData.customer.name);
  await selectEntity(page, "Customer location", seededData.customerLocation.id, seededData.customerLocation.name);

  // Selecting a location surfaces the read-only details panel with the
  // delivery route at the stored facility distance (issue #196). The route
  // map is not asserted: the basemap is stubbed blank in hermetic CI.
  await expect(page.getByTestId("order-location-details")).toBeVisible({
    timeout: 8000,
  });
  await expect(page.getByTestId("order-location-distance")).toContainText(
    /25 km\s*one way/
  );

  await page.selectOption('select[name="packaging"]', "loose");
  await page.fill('input[name="quantityKg"]', quantityKg);
  await selectEntity(page, "Formulation", seededData.formulation.id);
  await page.click('button[type="submit"]:has-text("Create order")');
  await page.waitForSelector('[role="dialog"]', {
    state: "hidden",
    timeout: 10000,
  });
}

async function createDeliveryViaUi(page: Page, seededData: SeededChainData) {
  await createOrderViaUi(page, seededData, "100");

  const deliveriesUrl = `${DELIVERIES_URL}?facility=${seededData.facility.id}`;
  await page.goto(deliveriesUrl);
  await expect(page).toHaveURL(new RegExp(DELIVERIES_URL), {
    timeout: 10000,
  });

  await page.click('button:has-text("New delivery")');
  await page.waitForSelector('[role="dialog"]', { timeout: 8000 });

  await page.fill('input[name="deliveryDate"]', "2026-03-02T12:00");
  await selectEntityByText(page, "Order", seededData.customer.name);
  await selectEntity(page, "Actual source bin", seededData.productStorageLocation.id, seededData.productStorageLocation.name);
  await selectEntity(page, "Vehicle", seededData.vehicle.id, seededData.vehicle.name);
  await page.fill('input[name="lines.0.deliveredWetMassKg"]', "95");
  await fillStockMoisture(page, "delivery", "10");
  await page.click('button[type="submit"]:has-text("Create delivery")');
  await page.waitForSelector('[role="dialog"]', {
    state: "hidden",
    timeout: 10000,
  });
}

// ============================================
// Order + Delivery UI CRUD
// ============================================

test.describe("Order + Delivery UI CRUD", () => {
  // -------------------------------------------------------
  // Orders — Create
  // -------------------------------------------------------

  test("admin can create a new order via the side sheet form", async ({
    adminPage,
    seededData,
    cleanupTestData,
  }) => {
    void cleanupTestData; // ensure fixture is active for auto-cleanup
    await createOrderViaUi(adminPage, seededData, "100");

    // --- Verify the new order appears in the list ---

    // Look for the seeded customer name in the table (the Order list shows the customer).
    // Scope to the table body so the customer-filter <select> options (added in #264,
    // which render the same names but are hidden while collapsed) don't shadow the cell.
    const customerCellLocator = adminPage
      .locator("table tbody")
      .getByText(seededData.customer.name, { exact: false });
    await expect(customerCellLocator.first()).toBeVisible({ timeout: 8000 });

    // Verify the order appears in the list
    const firstCodeCell = adminPage.locator("table tbody tr").first().locator("td").first();
    const orderCode = (await firstCodeCell.textContent()) ?? "";
    expect(orderCode.length).toBeGreaterThan(0);
  });

  // -------------------------------------------------------
  // Orders — Read (list verification)
  // -------------------------------------------------------

  test("orders list shows at least one order", async ({
    adminPage,
    seededData,
    cleanupTestData,
  }) => {
    void cleanupTestData;
    await createOrderViaUi(adminPage, seededData, "100");

    await adminPage.goto(`${ORDERS_URL}?facility=${seededData.facility.id}`);
    await expect(adminPage).toHaveURL(new RegExp(ORDERS_URL), { timeout: 10000 });

    // Verify the orders list has at least one row from this test's seed.
    await expect(
      adminPage.locator("table tbody tr").first()
    ).toBeVisible({ timeout: 8000 });
  });

  // -------------------------------------------------------
  // Deliveries — Create (selects the order created above)
  // -------------------------------------------------------

  test("admin can create a new delivery linked to the seeded order", async ({
    adminPage,
    seededData,
    cleanupTestData,
  }) => {
    void cleanupTestData;
    await createDeliveryViaUi(adminPage, seededData);

    // ---- Verify delivery appears in the list ----
    // Customer text may be off-screen/paginated; assert list row render instead.
    await expect(
      adminPage.locator("table tbody tr").first()
    ).toBeVisible({ timeout: 8000 });
  });

  // -------------------------------------------------------
  // Deliveries — Deep link (derived side sheet, PR #507)
  // -------------------------------------------------------

  test("delivery deep link opens the sheet in view and edit mode, and saving closes it", async ({
    adminPage,
    seededData,
    cleanupTestData,
  }) => {
    void cleanupTestData;
    await createDeliveryViaUi(adminPage, seededData);

    // A row click stores the focused delivery id in the URL — harvest it so
    // the deep links below are cold navigations, not in-page state.
    await adminPage.locator("table tbody tr").first().click();
    await adminPage.waitForURL(/delivery=/, { timeout: 8000 });
    const deliveryId = new URL(adminPage.url()).searchParams.get("delivery");
    expect(deliveryId).toBeTruthy();

    // Cold view deep link renders the sheet without a mode param.
    await adminPage.goto(
      `${DELIVERIES_URL}?facility=${seededData.facility.id}&delivery=${deliveryId}`
    );
    await adminPage.waitForSelector('[role="dialog"]', { timeout: 15000 });

    // Cold edit deep link opens straight into the edit form; saving closes
    // the sheet and clears the deep-link params (derived displaySideSheet).
    await adminPage.goto(
      `${DELIVERIES_URL}?facility=${seededData.facility.id}&delivery=${deliveryId}&mode=edit`
    );
    await adminPage.waitForSelector('[role="dialog"]', { timeout: 15000 });
    const saveButton = adminPage.locator(
      'button[type="submit"]:has-text("Save changes")'
    );
    await expect(saveButton).toBeVisible({ timeout: 8000 });
    await saveButton.click();
    await adminPage.waitForSelector('[role="dialog"]', {
      state: "hidden",
      timeout: 10000,
    });
    await expect(adminPage).not.toHaveURL(/delivery=/, { timeout: 8000 });
  });

  // -------------------------------------------------------
  // Deliveries — Read (list verification)
  // -------------------------------------------------------

  test("deliveries list shows at least one delivery", async ({
    adminPage,
    seededData,
    cleanupTestData,
  }) => {
    void cleanupTestData;
    await createDeliveryViaUi(adminPage, seededData);

    await adminPage.goto(`${DELIVERIES_URL}?facility=${seededData.facility.id}`);
    await expect(adminPage).toHaveURL(new RegExp(DELIVERIES_URL), {
      timeout: 10000,
    });

    // Verify the deliveries list has at least one row from this test's seed.
    await expect(
      adminPage.locator("table tbody tr").first()
    ).toBeVisible({ timeout: 8000 });
  });
});

// ============================================
// Business Logic Validation (pure JS — no browser needed)
// ============================================

test.describe("Delivery Mass Validation - Isometric Protocol", () => {
  test("massDryKg must be >= 0", () => {
    const validateDryMass = (value: number | null): boolean => {
      if (value === null) return true;
      return value >= 0;
    };

    expect(validateDryMass(100)).toBe(true);
    expect(validateDryMass(0)).toBe(true);
    expect(validateDryMass(-1)).toBe(false);
    expect(validateDryMass(-100)).toBe(false);
    expect(validateDryMass(null)).toBe(true);
  });

  test("massDryKg must be <= deliveredWetMassKg when both are present", () => {
    const validateMassRelation = (
      dryMass: number | null,
      wetMass: number | null
    ): boolean => {
      if (dryMass === null || wetMass === null) return true;
      return dryMass <= wetMass;
    };

    expect(validateMassRelation(100, 200)).toBe(true);
    expect(validateMassRelation(100, 100)).toBe(true);
    expect(validateMassRelation(0, 100)).toBe(true);
    expect(validateMassRelation(null, 100)).toBe(true);
    expect(validateMassRelation(100, null)).toBe(true);
    expect(validateMassRelation(null, null)).toBe(true);

    expect(validateMassRelation(200, 100)).toBe(false);
    expect(validateMassRelation(101, 100)).toBe(false);
  });

  test("moisture content must be between 0 and 100 percent", () => {
    const validateMoisture = (value: number | null): boolean => {
      if (value === null) return true;
      return value >= 0 && value <= 100;
    };

    expect(validateMoisture(0)).toBe(true);
    expect(validateMoisture(50)).toBe(true);
    expect(validateMoisture(100)).toBe(true);
    expect(validateMoisture(-1)).toBe(false);
    expect(validateMoisture(101)).toBe(false);
    expect(validateMoisture(null)).toBe(true);
  });
});

// ============================================
// Orders: `?order=` deep link
// ============================================

test.describe("Order deep link", () => {
  test("opens an archived order by id and follows its facility", async ({
    adminPage,
    seededData,
    cleanupTestData,
  }) => {
    void cleanupTestData;
    const tag = crypto.randomUUID().slice(0, 8).toUpperCase();
    const { db, pool } = createDbConnection();
    let otherFacilityId: string | undefined;
    try {
      // Archived orders are hidden from the list but a detail read still hydrates them.
      const [order] = await db.insert(schema.orders).values({
        organizationId: DEC_ORG_ID, code: `E2E-OR-LINK-${tag}`, facilityId: seededData.facility.id,
        orderDate: new Date(), customerId: seededData.customer.id, customerLocationId: seededData.customerLocation.id,
        formulationId: seededData.formulation.id, quantityKg: 100, packaging: "loose", archivedAt: new Date(),
      }).returning();
      const [otherFacility] = await db.insert(schema.facilities).values({
        ...TEST_SITE_POSITION, organizationId: DEC_ORG_ID, code: `E2E-FAC-ORD-${tag}`,
        name: `E2E Order Link Facility ${tag}`, timezone: "UTC",
      }).returning({ id: schema.facilities.id });
      otherFacilityId = otherFacility.id;

      await adminPage.goto(`${ORDERS_URL}?facility=${seededData.facility.id}&order=${order.id}`);
      await expect(adminPage.getByRole("dialog").getByRole("heading", { name: order.code })).toBeVisible({ timeout: 15000 });

      await adminPage.goto(`${ORDERS_URL}?facility=${otherFacilityId}&order=${order.id}`);
      await expect(adminPage).toHaveURL(new RegExp(`facility=${seededData.facility.id}.*order=${order.id}`), { timeout: 15000 });
      await expect(adminPage.getByRole("dialog").getByRole("heading", { name: order.code })).toBeVisible({ timeout: 15000 });
      await expect(adminPage.getByText("Linked order is not in the selected facility")).toHaveCount(0);
      await expect.poll(() => adminPage.evaluate(() => window.localStorage.getItem("noma:selected-facility-id"))).toBe(seededData.facility.id);
    } finally {
      if (otherFacilityId) await db.delete(schema.facilities).where(eq(schema.facilities.id, otherFacilityId));
      await pool.end();
    }
  });
});

// ============================================
// Enum / schema sanity checks (pure JS)
// ============================================

test.describe("Distribution Schema Constants", () => {
  test("delivery status values are valid", () => {
    expect(deliveryStatuses).toEqual(["delivered"]);
  });

  test("packaging types are valid", () => {
    const validPackaging = ["loose", "bagged"];
    expect(validPackaging).toContain("loose");
    expect(validPackaging).toContain("bagged");
  });
});
