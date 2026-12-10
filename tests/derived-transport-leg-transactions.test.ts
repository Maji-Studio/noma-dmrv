import { savedLineInput } from "./helpers/delivery-line-input";
import { customerLocationFacilityDistances, supplierLocationFacilityDistances } from "@/db/schema";
import { createTestApplication } from "./helpers/application-writers";
import { cleanupFeedstockFixtureParents } from "./helpers/feedstock-fixture";
import { getChainOfCustodyData } from "@/data-access/chain-of-custody";
import { loadTransportLegsByCategory } from "@/lib/certification/shared";
import { deleteOutputApplicationFixtures } from "./helpers/output-contract-fixtures";
import { loadBiocharDeliveryTransportLegs } from "@/data-access/biochar-delivery-transport";
import { aggregateBiocharTransportMassDistance } from "@/lib/isometric/utils/aggregation";
import { labLogisticsVersion } from "./helpers/lab-logistics-version";
import { masterDataVersion } from "./helpers/master-data-version";
import { preparePureOutputProductFixture, ensureOutputFixtureActor } from "./helpers/output-contract-fixtures";
import { previewOutputStock } from "@/data-access/output-stock-operations";
import { deleteOutputDeliveryFixtures, deleteOutputProductFixtures, deleteOutputFacilityFixtures, outputProductFixtureValues, outputOrderFixtureValues } from "./helpers/output-contract-fixtures";
import { vehicles } from "@/db/schema/logistics";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import {
  applications,
  biocharProducts,
  customerLocations,
  customers,
  deliveries,
  facilities,
  feedstocks,
  feedstockTypes,
  orders,
  storageLocations,
  supplierLocations,
  suppliers,
  transportLegs,
} from "@/db/schema";
import { updateSupplierLocation } from "./helpers/supplier-location-operations";
import { getTransportDistanceFixLinks } from "@/data-access/transport-distance-fix-links";
import { missingFeedstockTransportIds } from "@/lib/certification/submission-readiness";
import { updateCustomerLocation } from "./helpers/customer-location-operations";
import { deleteDelivery } from "@/data-access/deliveries";
import { createDelivery } from "./helpers/create-delivery";
import { expectDerivedLegEvidenceSwept } from "./helpers/document-retirement";
import { updateDelivery, updateDeliveryOperation } from "@/lib/operations/deliveries";
import { runOperationInProcess } from "@/lib/operations/runner";
import {
  createFeedstockInTransaction,
  updateFeedstockInTransaction,
} from "@/data-access/feedstocks";
import { TEST_SITE_POSITION,
  ensureTestOrg,
  makeTestOrgContext,
  TEST_ORG_ID,
} from "./helpers/test-org";

const ctx = makeTestOrgContext();
const vehicleId = crypto.randomUUID();
const DELIVERY_WET_MASS_KG = 100;
const DELIVERY_DISTANCE_KM = 25;

describe("derived transport-leg transaction boundaries", () => {
  const created = {
    facilityIds: [] as string[],
    supplierIds: [] as string[],
    supplierLocationIds: [] as string[],
    feedstockTypeIds: [] as string[],
    storageLocationIds: [] as string[],
    customerIds: [] as string[],
    customerLocationIds: [] as string[],
    biocharProductIds: [] as string[],
    orderIds: [] as string[],
    deliveryIds: [] as string[],
    applicationIds: [] as string[],
  };

  beforeAll(async () => { await ensureTestOrg(); await ensureOutputFixtureActor(ctx);
    await db.insert(vehicles).values({ id: vehicleId, organizationId: ctx.organizationId, code: `VH-${vehicleId}`, name: "Transport truck", vehicleType: "truck" });
  });
  afterAll(async () => { await db.delete(vehicles).where(eq(vehicles.id, vehicleId)); });

  afterEach(async () => {
    // Feedstock codes are generated, so feedstocks are tracked by facility.
    const trackedFeedstocks = created.facilityIds.length > 0
      ? await db
          .select({ id: feedstocks.id })
          .from(feedstocks)
          .where(and(
            eq(feedstocks.organizationId, TEST_ORG_ID),
            inArray(feedstocks.facilityId, created.facilityIds),
          ))
      : [];
    const entityIds = [
      ...created.biocharProductIds,
      ...trackedFeedstocks.map((row) => row.id),
    ];
    if (entityIds.length > 0) {
      await db.delete(transportLegs).where(inArray(transportLegs.entityId, entityIds));
    }
    if (created.applicationIds.length > 0) {
      await deleteOutputApplicationFixtures(db, inArray(applications.id, created.applicationIds));
    }
    if (created.deliveryIds.length > 0) {
      await deleteOutputDeliveryFixtures(db, inArray(deliveries.id, created.deliveryIds));
    }
    if (trackedFeedstocks.length > 0) {
      await db
        .delete(feedstocks)
        .where(inArray(feedstocks.id, trackedFeedstocks.map((row) => row.id)));
      await cleanupFeedstockFixtureParents(db);
    }
    if (created.orderIds.length > 0) {
      await db.delete(orders).where(inArray(orders.id, created.orderIds));
    }
    if (created.customerLocationIds.length > 0) {
      await db
        .delete(customerLocations)
        .where(inArray(customerLocations.id, created.customerLocationIds));
    }
    if (created.customerIds.length > 0) {
      await db.delete(customers).where(inArray(customers.id, created.customerIds));
    }
    if (created.biocharProductIds.length > 0) {
      await deleteOutputProductFixtures(db, inArray(biocharProducts.id, created.biocharProductIds));
    }
    if (created.storageLocationIds.length > 0) {
      await db
        .delete(storageLocations)
        .where(inArray(storageLocations.id, created.storageLocationIds));
    }
    if (created.feedstockTypeIds.length > 0) {
      await db
        .delete(feedstockTypes)
        .where(inArray(feedstockTypes.id, created.feedstockTypeIds));
    }
    if (created.supplierLocationIds.length > 0) {
      await db
        .delete(supplierLocations)
        .where(inArray(supplierLocations.id, created.supplierLocationIds));
    }
    if (created.supplierIds.length > 0) {
      await db.delete(suppliers).where(inArray(suppliers.id, created.supplierIds));
    }
    if (created.facilityIds.length > 0) {
      await deleteOutputFacilityFixtures(db, inArray(facilities.id, created.facilityIds));
    }

    for (const ids of Object.values(created)) ids.length = 0;
  });

  it("resolves the supplier default pair for each intake facility (DEF-003)", async () => {
    const tag = crypto.randomUUID();
    const [supplier] = await db.insert(suppliers).values({ organizationId: TEST_ORG_ID, code: `SUP-PAIR-${tag}`, name: "E2E pair supplier" }).returning();
    created.supplierIds.push(supplier.id);
    const [location] = await db.insert(supplierLocations).values({ ...TEST_SITE_POSITION, organizationId: TEST_ORG_ID, supplierId: supplier.id, isDefault: true }).returning();
    created.supplierLocationIds.push(location.id);
    const [feedstockType] = await db.insert(feedstockTypes).values({ organizationId: TEST_ORG_ID, code: `FT-PAIR-${tag}`, name: "E2E pair feedstock", usage: "pyrolysis", category: "forestry" }).returning();
    created.feedstockTypeIds.push(feedstockType.id);
    let locationVersion = location.version;
    for (const distanceKm of [20, 80]) {
      const [facility] = await db.insert(facilities).values({ ...TEST_SITE_POSITION, timezone: "UTC", organizationId: TEST_ORG_ID, code: `FAC-PAIR-${distanceKm}-${tag}`, name: `E2E pair facility ${distanceKm} ${tag}` }).returning();
      created.facilityIds.push(facility.id);
      const [bin] = await db.insert(storageLocations).values({ organizationId: TEST_ORG_ID, facilityId: facility.id, code: `BIN-PAIR-${distanceKm}-${tag}`, name: "E2E pair bin", type: "feedstock_bin" }).returning();
      created.storageLocationIds.push(bin.id);
      const result = await db.transaction(tx => createFeedstockInTransaction(ctx, tx, {
        facilityId: facility.id, supplierId: supplier.id, feedstockTypeId: feedstockType.id,
        deliveryDate: new Date("2026-07-19T00:00:00Z"), totalWetMassKg: 100, moisturePercent: 10,
        allocations: [{ storageLocationId: bin.id, allocatedWetMassKg: 100 }],
      }));
      const feedstockId = result.feedstocks[0].id;
      const before = await db.select().from(transportLegs).where(eq(transportLegs.entityId, feedstockId));
      expect(missingFeedstockTransportIds([feedstockId], before)).toEqual([feedstockId]);
      const links = await getTransportDistanceFixLinks(ctx, [feedstockId], []);
      expect(links.get(feedstockId)).toContain(`location=${location.id}`);
      const saved = await updateSupplierLocation(ctx, location.id, { expectedVersion: locationVersion,
        facilityDistances: [{ facilityId: facility.id, distanceKm, distanceSource: "manual" }] });
      locationVersion = saved.version;
      const legs = await db.select().from(transportLegs).where(eq(transportLegs.entityId, result.feedstocks[0].id));
      expect(missingFeedstockTransportIds([feedstockId], legs)).toEqual([]);
      expect(legs).toEqual(expect.arrayContaining([expect.objectContaining({ distanceKm })]));
    }
  });

  it("rolls back feedstock creation and bin locking when derived persistence fails", async () => {
    const tag = crypto.randomUUID().slice(0, 8).toUpperCase();
    const [facility] = await db
      .insert(facilities)
      .values({ ...TEST_SITE_POSITION, timezone: "UTC",
        organizationId: TEST_ORG_ID,
        code: `FAC-TL-${tag}`,
        name: `Transport Transaction Facility ${tag}`,
      })
      .returning({ id: facilities.id });
    created.facilityIds.push(facility.id);

    const [supplier] = await db
      .insert(suppliers)
      .values({
        organizationId: TEST_ORG_ID,
        code: `SUP-TL-${tag}`,
        name: `Transport Transaction Supplier ${tag}`,
      })
      .returning({ id: suppliers.id });
    created.supplierIds.push(supplier.id);

    const [feedstockType] = await db
      .insert(feedstockTypes)
      .values({
        usage: "pyrolysis",
        organizationId: TEST_ORG_ID,
        code: `FT-TL-${tag}`,
        name: `Transport Transaction Feedstock ${tag}`,
        category: "forestry",
      })
      .returning({ id: feedstockTypes.id });
    created.feedstockTypeIds.push(feedstockType.id);

    const [bin] = await db
      .insert(storageLocations)
      .values({
        organizationId: TEST_ORG_ID,
        facilityId: facility.id,
        code: `BIN-TL-${tag}`,
        name: `Transport Transaction Bin ${tag}`,
        type: "feedstock_bin",
      })
      .returning({ id: storageLocations.id });
    created.storageLocationIds.push(bin.id);

    await expect(
      db.transaction((tx) => createFeedstockInTransaction(ctx, tx, {
          facilityId: facility.id,
          deliveryDate: new Date("2026-07-19T00:00:00Z"),
          supplierId: supplier.id,
          feedstockTypeId: feedstockType.id,
          totalWetMassKg: 100,
          moisturePercent: 10,
          allocations: [{ storageLocationId: bin.id, allocatedWetMassKg: 100 }],
          transportDistanceKm: 25,
          // Exercise a database rejection specifically in derived persistence.
          transportDistanceSource: "invalid_source" as never,
        })),
    ).rejects.toThrow();

    const [persistedFeedstock] = await db
      .select({ id: feedstocks.id })
      .from(feedstocks)
      .where(and(
        eq(feedstocks.organizationId, TEST_ORG_ID),
        eq(feedstocks.facilityId, facility.id),
      ));
    const [persistedBin] = await db
      .select({ feedstockTypeId: storageLocations.feedstockTypeId })
      .from(storageLocations)
      .where(eq(storageLocations.id, bin.id));

    expect(persistedFeedstock).toBeUndefined();
    expect(persistedBin.feedstockTypeId).toBeNull();
  });

  it("preserves feedstock overrides on partial updates and resets them on reroute", async () => {
    const tag = crypto.randomUUID().slice(0, 8).toUpperCase();
    const [facility] = await db
      .insert(facilities)
      .values({ ...TEST_SITE_POSITION, timezone: "UTC",
        organizationId: TEST_ORG_ID,
        code: `FAC-OVR-${tag}`,
        name: `Override Facility ${tag}`,
      })
      .returning({ id: facilities.id });
    created.facilityIds.push(facility.id);

    const [supplier, newRouteSupplier] = await db
      .insert(suppliers)
      .values([
        {
          organizationId: TEST_ORG_ID,
          code: `SUP-OVR-${tag}`,
          name: `Override Supplier ${tag}`,
        },
        {
          organizationId: TEST_ORG_ID,
          code: `SUP-ROUTE-${tag}`,
          name: `New Route Supplier ${tag}`,
        },
      ])
      .returning({ id: suppliers.id });
    created.supplierIds.push(supplier.id, newRouteSupplier.id);
    const [originalLocation] = await db.insert(supplierLocations).values({
      organizationId: TEST_ORG_ID, supplierId: supplier.id, ...TEST_SITE_POSITION,
      isDefault: true,
    }).returning();
    created.supplierLocationIds.push(originalLocation.id);
    await db.insert(supplierLocationFacilityDistances).values({ organizationId: TEST_ORG_ID, locationId: originalLocation.id, facilityId: facility.id, distanceKm: 10, distanceSource: "map_estimate" });

    const [newDefaultLocation] = await db
      .insert(supplierLocations)
      .values({
        ...TEST_SITE_POSITION,
        organizationId: TEST_ORG_ID,
        supplierId: newRouteSupplier.id,
        name: `New Route Source ${tag}`,
        isDefault: true,
      })
      .returning({ id: supplierLocations.id });
    created.supplierLocationIds.push(newDefaultLocation.id);
    await db.insert(supplierLocationFacilityDistances).values({ organizationId: TEST_ORG_ID, locationId: newDefaultLocation.id, facilityId: facility.id, distanceKm: 45, distanceSource: "map_estimate" });

    const [feedstockType] = await db
      .insert(feedstockTypes)
      .values({
        usage: "pyrolysis",
        organizationId: TEST_ORG_ID,
        code: `FT-OVR-${tag}`,
        name: `Override Feedstock ${tag}`,
        category: "forestry",
      })
      .returning({ id: feedstockTypes.id });
    created.feedstockTypeIds.push(feedstockType.id);

    const [bin] = await db
      .insert(storageLocations)
      .values({
        organizationId: TEST_ORG_ID,
        facilityId: facility.id,
        code: `BIN-OVR-${tag}`,
        name: `Override Bin ${tag}`,
        type: "feedstock_bin",
      })
      .returning({ id: storageLocations.id });
    created.storageLocationIds.push(bin.id);

    const result = await db.transaction((tx) => createFeedstockInTransaction(ctx, tx, {
        facilityId: facility.id,
        deliveryDate: new Date("2026-07-19T00:00:00Z"),
        supplierId: supplier.id,
        feedstockTypeId: feedstockType.id,
        totalWetMassKg: 100,
        moisturePercent: 10,
        allocations: [{ storageLocationId: bin.id, allocatedWetMassKg: 100 }],
        transportDistanceKm: 25,
        transportDistanceSource: "document",
      }));
    expect(result.feedstocks[0]).toMatchObject({ status: "complete", distanceKmOverride: 25, distanceSource: "document" });
    const feedstockId = result.feedstocks[0].id;

    const partialUpdate = await db.transaction((tx) => updateFeedstockInTransaction(ctx, tx, feedstockId, {
      expectedVersion: result.feedstocks[0].version,
      notes: "Partial update",
    }));

    const [derived] = await db
      .select({
        distanceKm: transportLegs.distanceKm,
        distanceSource: transportLegs.distanceSource,
      })
      .from(transportLegs)
      .where(and(
        eq(transportLegs.entityId, feedstockId),
        eq(transportLegs.isDerived, true),
      ));

    expect(derived).toEqual({
      distanceKm: 25,
      distanceSource: "document",
    });

    // With no explicit transport fields, a route-anchor change discards the
    // stale saved override and recomputes from the new supplier's default.
    const routeUpdate = await db.transaction((tx) => updateFeedstockInTransaction(ctx, tx, feedstockId, {
      expectedVersion: partialUpdate.version,
      supplierId: newRouteSupplier.id,
    }));

    const [rerouted] = await db
      .select({
        originName: transportLegs.originName,
        distanceKm: transportLegs.distanceKm,
        distanceSource: transportLegs.distanceSource,
      })
      .from(transportLegs)
      .where(and(
        eq(transportLegs.entityId, feedstockId),
        eq(transportLegs.isDerived, true),
      ));

    expect(rerouted).toEqual({
      originName: `New Route Source ${tag}`,
      distanceKm: 45,
      distanceSource: "map_estimate",
    });

    // An explicit override submitted with a reroute is authoritative. It must
    // not be discarded merely because the supplier anchor also changed.
    await db.transaction((tx) => updateFeedstockInTransaction(ctx, tx, feedstockId, {
      expectedVersion: routeUpdate.version,
      supplierId: supplier.id,
      transportDistanceKm: 30,
      transportDistanceSource: "document",
    }));

    const [explicitReroute] = await db
      .select({
        originName: transportLegs.originName,
        distanceKm: transportLegs.distanceKm,
        distanceSource: transportLegs.distanceSource,
      })
      .from(transportLegs)
      .where(and(
        eq(transportLegs.entityId, feedstockId),
        eq(transportLegs.isDerived, true),
      ));

    expect(explicitReroute).toEqual({
      originName: `Override Supplier ${tag}`,
      distanceKm: 30,
      distanceSource: "document",
    });
  });

  it.each(["update_delivery", "update_posted_delivery"])("%s sweeps retired derived-leg evidence after clearing the only distance", async (operationId) => {
    const tag = crypto.randomUUID().slice(0, 8).toUpperCase();
    const [facility] = await db.insert(facilities).values({
      ...TEST_SITE_POSITION,
      organizationId: TEST_ORG_ID, timezone: "UTC",
      code: `FAC-RET-${tag}`, name: `Retirement Facility ${tag}`,
    }).returning({ id: facilities.id });
    created.facilityIds.push(facility.id);
    const [customer] = await db.insert(customers).values({
      organizationId: TEST_ORG_ID,
      code: `CUS-RET-${tag}`, name: `Retirement Customer ${tag}`,
    }).returning({ id: customers.id });
    created.customerIds.push(customer.id);
    const [location] = await db.insert(customerLocations).values({
      ...TEST_SITE_POSITION,
      organizationId: TEST_ORG_ID, customerId: customer.id,
      name: `Retirement Site ${tag}`,
    }).returning({ id: customerLocations.id });
    created.customerLocationIds.push(location.id);
    const [product] = await db.insert(biocharProducts).values(await outputProductFixtureValues(db, {
      organizationId: TEST_ORG_ID, facilityId: facility.id,
      code: `BP-RET-${tag}`, massKg: DELIVERY_WET_MASS_KG, moistureContentPercent: 0,
    })).returning({ id: biocharProducts.id });
    created.biocharProductIds.push(product.id);
    const [order] = await db.insert(orders).values(await outputOrderFixtureValues(db, {
      organizationId: TEST_ORG_ID, facilityId: facility.id,
      customerId: customer.id, customerLocationId: location.id, biocharProductId: product.id,
      code: `OR-RET-${tag}`, orderDate: new Date("2026-07-18T00:00:00Z"),
      quantityKg: DELIVERY_WET_MASS_KG, packaging: "bagged",
    })).returning({ id: orders.id });
    created.orderIds.push(order.id);
    const source = await preparePureOutputProductFixture(db, product.id);
    const preview = await previewOutputStock(ctx, {
      kind: "delivery", facilityId: facility.id, storageLocationId: source.storageLocationId,
      occurredAt: "2026-07-19T12:00:00.000Z", wetMassKg: DELIVERY_WET_MASS_KG, moisturePercent: 0,
    });
    const delivery = await createDelivery(ctx, { vehicleId, code: `DL-RET-${tag}`, facilityId: facility.id, deliveryDate: new Date("2026-07-19T12:00:00Z"), distanceKmOverride: DELIVERY_DISTANCE_KM, distanceSource: "document", basisFingerprint: preview.basisFingerprint, idempotencyKey: crypto.randomUUID(), customerLocationId: location.id, lines: [{ orderId: order.id, storageLocationId: source.storageLocationId, deliveredWetMassKg: DELIVERY_WET_MASS_KG, moisturePercent: 0 }] });
    created.deliveryIds.push(delivery.id);
    const [leg] = await db.select({ id: transportLegs.id }).from(transportLegs).where(and(
      eq(transportLegs.organizationId, ctx.organizationId),
      eq(transportLegs.entityId, product.id),
      eq(transportLegs.isDerived, true),
    ));
    await expectDerivedLegEvidenceSwept(leg.id, tag, async () => {
      const changes = { vehicleId, expectedVersion: delivery.version, distanceKmOverride: null };
      const updated = operationId === "update_delivery"
        ? await runOperationInProcess(updateDeliveryOperation, ctx, { deliveryId: delivery.id, ...changes })
        : await updateDelivery(ctx, delivery.id, changes);

      expect(updated).toMatchObject({ id: delivery.id, distanceKmOverride: null });
    });
  });

  it("preserves posted source relationships, freezes location-affected legs without touching manual legs", async () => {
    const tag = crypto.randomUUID().slice(0, 8).toUpperCase();
    const [facility] = await db
      .insert(facilities)
      .values({ ...TEST_SITE_POSITION, timezone: "UTC",
        organizationId: TEST_ORG_ID,
        code: `FAC-DIST-${tag}`,
        name: `Distribution Transaction Facility ${tag}`,
      })
      .returning({ id: facilities.id });
    created.facilityIds.push(facility.id);

    const [customer] = await db
      .insert(customers)
      .values({
        organizationId: TEST_ORG_ID,
        code: `CUS-DIST-${tag}`,
        name: `Distribution Transaction Customer ${tag}`,
      })
      .returning({ id: customers.id });
    created.customerIds.push(customer.id);

    const [firstLocation, secondLocation] = await db
      .insert(customerLocations)
      .values([
        {
          ...TEST_SITE_POSITION,
          organizationId: TEST_ORG_ID,
          customerId: customer.id,
          name: `First Site ${tag}`,
        },
        {
          ...TEST_SITE_POSITION,
          organizationId: TEST_ORG_ID,
          customerId: customer.id,
          name: `Second Site ${tag}`,
        },
      ])
      .returning({ id: customerLocations.id });
    created.customerLocationIds.push(firstLocation.id, secondLocation.id);
    await db.insert(customerLocationFacilityDistances).values([{ organizationId: TEST_ORG_ID, locationId: firstLocation.id, facilityId: facility.id, distanceKm: 20, distanceSource: "manual" }, { organizationId: TEST_ORG_ID, locationId: secondLocation.id, facilityId: facility.id, distanceKm: 60, distanceSource: "document" }]);

    const [firstProduct, secondProduct] = await db
      .insert(biocharProducts)
      .values(await outputProductFixtureValues(db, [
        {
          organizationId: TEST_ORG_ID,
          facilityId: facility.id,
          code: `BP-DIST-A-${tag}`,
          massKg: 1_000,
          moistureContentPercent: 0,
        },
        {
          organizationId: TEST_ORG_ID,
          facilityId: facility.id,
          code: `BP-DIST-B-${tag}`,
          massKg: 1_000,
          moistureContentPercent: 0,
        },
      ]))
      .returning({ id: biocharProducts.id });
    created.biocharProductIds.push(firstProduct.id, secondProduct.id);

    const [firstOrder, secondOrder] = await db
      .insert(orders)
      .values(await outputOrderFixtureValues(db, [
        {
          organizationId: TEST_ORG_ID,
          facilityId: facility.id,
          customerId: customer.id,
          customerLocationId: firstLocation.id,
          biocharProductId: firstProduct.id,
          code: `OR-DIST-A-${tag}`,
          orderDate: new Date("2026-07-18T00:00:00Z"),
          quantityKg: 200,
          packaging: "bagged" as const,
        },
        {
          organizationId: TEST_ORG_ID,
          facilityId: facility.id,
          customerId: customer.id,
          customerLocationId: secondLocation.id,
          biocharProductId: secondProduct.id,
          code: `OR-DIST-B-${tag}`,
          orderDate: new Date("2026-07-18T00:00:00Z"),
          quantityKg: 100,
          packaging: "bagged" as const,
        },
      ]))
      .returning({ id: orders.id });
    created.orderIds.push(firstOrder.id, secondOrder.id);

    const sources = await Promise.all([firstProduct, secondProduct].map(product => preparePureOutputProductFixture(db, product.id)));
    async function postDelivery(index: number, orderId: string) {
      const preview = await previewOutputStock(ctx, { kind: "delivery", facilityId: facility.id, storageLocationId: sources[index].storageLocationId, occurredAt: "2026-07-19T12:00:00.000Z", wetMassKg: 100, moisturePercent: 0 });
      const delivery = await createDelivery(ctx, { vehicleId, code: `DL-DIST-${index}-${crypto.randomUUID().toUpperCase()}`, facilityId: facility.id, deliveryDate: new Date("2026-07-19T12:00:00.000Z"), basisFingerprint: preview.basisFingerprint, idempotencyKey: crypto.randomUUID(), customerLocationId: [firstLocation, secondLocation][index].id, lines: [{ orderId, storageLocationId: sources[index].storageLocationId, deliveredWetMassKg: 100, moisturePercent: 0 }] });
      created.deliveryIds.push(delivery.id);
      return delivery;
    }
    const delivery = await postDelivery(0, firstOrder.id);
    const secondDelivery = await postDelivery(1, secondOrder.id);
    const selectedApplicationIds: string[] = [];
    for (const deliveryLineId of [delivery.lines[0].id, secondDelivery.lines[0].id]) {
      const application = await createTestApplication(ctx, {
        code: `AP-DIST-${crypto.randomUUID().toUpperCase()}`,
        deliveryLineId, applicationDate: new Date("2026-07-20T12:00:00.000Z"),
        appliedWetMassKg: 25, fieldSizeHa: 1,
      });
      created.applicationIds.push(application.id);
      selectedApplicationIds.push(application.id);
    }
    const deliveryIds = [delivery.id, secondDelivery.id];
    const removalTransport = async () => {
      // Live application lineages exercise route edits here. Frozen Removal
      // ownership and masses are covered in biochar-removal-transport.test.ts.
      const lineages = await Promise.all(selectedApplicationIds.map(id => getChainOfCustodyData(ctx, id)));
      const recorded = await loadBiocharDeliveryTransportLegs(ctx, { deliveryIds: lineages.map(lineage => lineage.delivery.id) });
      const preview = await loadTransportLegsByCategory(ctx, { feedstockIds: [], biocharProductIds: [firstProduct.id, secondProduct.id], sampleIds: [] }, lineages, ["biochar"], null);
      expect(preview.biochar.map(leg => leg.id)).toEqual(recorded.map(leg => leg.id));
      return aggregateBiocharTransportMassDistance(preview.biochar).massDistanceTonneKm;
    };
    expect(await removalTransport()).toBe(8);


    await db.insert(transportLegs).values({
      organizationId: TEST_ORG_ID,
      entityType: "biochar",
      entityId: firstProduct.id,
      distanceKm: 99,
      distanceSource: "document",
      transportMethodType: "road",
      calculationMethodType: "distance_based",
      loadMassKg: 100,
      isDerived: false,
    });

    await expect(updateDelivery(ctx, delivery.id, { vehicleId, expectedVersion: await labLogisticsVersion(ctx, "deliveries", delivery.id), lines: [{ ...savedLineInput(delivery.lines[0]), orderId: secondOrder.id }] })).rejects.toThrow("The order and source bin are fixed once saved. Remove the order and add it again.");

    const legsAfterReassignment = await db
      .select({
        entityId: transportLegs.entityId,
        isDerived: transportLegs.isDerived,
        distanceKm: transportLegs.distanceKm,
      })
      .from(transportLegs)
      .where(inArray(transportLegs.entityId, [firstProduct.id, secondProduct.id]));

    expect(legsAfterReassignment).toEqual(expect.arrayContaining([
      { entityId: firstProduct.id, isDerived: false, distanceKm: 99 },
      { entityId: firstProduct.id, isDerived: true, distanceKm: 20 },
      { entityId: secondProduct.id, isDerived: true, distanceKm: 60 },
    ]));
    expect(legsAfterReassignment).toHaveLength(3);

    await updateCustomerLocation(ctx, secondLocation.id, { expectedVersion: await masterDataVersion(ctx, "customerLocations", secondLocation.id),
      facilityDistances: [{ facilityId: facility.id, distanceKm: 80, distanceSource: "map_estimate" }],
    });

    const [updatedDerived] = await db
      .select({ distanceKm: transportLegs.distanceKm })
      .from(transportLegs)
      .where(and(
        eq(transportLegs.entityId, secondProduct.id),
        eq(transportLegs.isDerived, true),
      ));
    expect(updatedDerived.distanceKm).toBe(60);
    expect(await removalTransport()).toBe(8);

    await updateCustomerLocation(ctx, firstLocation.id, { expectedVersion: await masterDataVersion(ctx, "customerLocations", firstLocation.id),
      facilityDistances: [{ facilityId: facility.id, distanceKm: 40, distanceSource: "map_estimate" }],
    });
    const firstDerived = await db
      .select({ distanceKm: transportLegs.distanceKm })
      .from(transportLegs)
      .where(and(
        eq(transportLegs.entityId, firstProduct.id),
        eq(transportLegs.isDerived, true),
      ));
    expect(firstDerived).toEqual([{ distanceKm: 20 }]);
    expect(await removalTransport()).toBe(8);

    await expect(deleteDelivery(ctx, delivery.id, await labLogisticsVersion(ctx, "deliveries", delivery.id))).rejects.toThrow(/application/i);
    const remainingLegs = await db
      .select({
        entityId: transportLegs.entityId,
        isDerived: transportLegs.isDerived,
      })
      .from(transportLegs)
      .where(inArray(transportLegs.entityId, [firstProduct.id, secondProduct.id]));

    expect(remainingLegs).toEqual(expect.arrayContaining([
      { entityId: firstProduct.id, isDerived: false },
      { entityId: firstProduct.id, isDerived: true },
      { entityId: secondProduct.id, isDerived: true },
    ]));
    expect(remainingLegs).toHaveLength(3);
    const laterDelivery = await postDelivery(0, firstOrder.id);
    await updateDelivery(ctx, laterDelivery.id, { vehicleId,
      expectedVersion: await labLogisticsVersion(ctx, "deliveries", laterDelivery.id),
      distanceKmOverride: 100,
    });
    expect(await removalTransport()).toBe(8);
    await expect(loadBiocharDeliveryTransportLegs({ ...ctx, organizationId: "foreign-org" }, { deliveryIds })).rejects.toThrow(/could not be loaded/);
    await updateCustomerLocation(ctx, secondLocation.id, {
      expectedVersion: await masterDataVersion(ctx, "customerLocations", secondLocation.id),
      facilityDistances: [{ facilityId: facility.id, distanceKm: null, distanceSource: "manual" }],
    });
    // An incomplete unrelated delivery cannot poison the selected first delivery.
    const firstOnly = await loadBiocharDeliveryTransportLegs(ctx, { deliveryIds: [delivery.id] });
    expect(aggregateBiocharTransportMassDistance(firstOnly).massDistanceTonneKm).toBe(2);
    const frozen = await loadBiocharDeliveryTransportLegs(ctx, { deliveryIds });
    expect(frozen).toHaveLength(2);
    expect(aggregateBiocharTransportMassDistance(frozen).massDistanceTonneKm).toBe(8);

  });
});
