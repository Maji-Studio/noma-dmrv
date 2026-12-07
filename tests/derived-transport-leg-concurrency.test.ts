import { deliveryLines } from "@/db/schema";
import { customerLocationFacilityDistances } from "@/db/schema";
import { updateOrder } from "@/lib/operations/orders";
import { runOperationInProcess } from "@/lib/operations/runner";
import { labLogisticsVersion } from "./helpers/lab-logistics-version";
import { masterDataVersion } from "./helpers/master-data-version";
import { preparePureOutputProductFixture, ensureOutputFixtureActor } from "./helpers/output-contract-fixtures";
import { previewOutputStock } from "@/data-access/output-stock-operations";
import { deleteOutputDeliveryFixtures, deleteOutputProductFixtures, deleteOutputFacilityFixtures, outputProductFixtureValues, outputOrderFixtureValues } from "./helpers/output-contract-fixtures";
import { vehicles } from "@/db/schema/logistics";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  biocharProducts,
  customerLocations,
  customers,
  deliveries,
  facilities,
  orders,
  transportLegs,
} from "@/db/schema";
import { updateCustomerLocation } from "./helpers/customer-location-operations";
import { createDelivery } from "./helpers/create-delivery";
import { updateDelivery } from "@/lib/operations/deliveries";

import { syncBiocharProductTransportLegs } from "@/data-access/transport-legs";
import { TEST_SITE_POSITION,
  ensureTestOrg,
  makeTestOrgContext,
  TEST_ORG_ID,
} from "./helpers/test-org";

const ctx = makeTestOrgContext();
const vehicleId = crypto.randomUUID();
const BARRIER_TIMEOUT_MS = 5_000;
const CONCURRENCY_TEST_TIMEOUT_MS = 30_000;

interface DistributionFixture {
  facilityId: string;
  customerId: string;
  locationIds: string[];
  productIds: string[];
  orderId: string;
}

describe(
  "derived biochar transport-leg synchronization",
  { timeout: CONCURRENCY_TEST_TIMEOUT_MS },
  () => {
    const created = {
      facilityIds: [] as string[],
      customerIds: [] as string[],
      customerLocationIds: [] as string[],
      biocharProductIds: [] as string[],
      orderIds: [] as string[],
      deliveryIds: [] as string[],
    };

    beforeAll(async () => { await ensureTestOrg(); await ensureOutputFixtureActor(ctx);
    await db.insert(vehicles).values({ id: vehicleId, organizationId: ctx.organizationId, code: `VH-${vehicleId}`, name: "Transport truck", vehicleType: "truck" });
  });
  afterAll(async () => { await db.delete(vehicles).where(eq(vehicles.id, vehicleId)); });

    afterEach(async () => {
      if (created.biocharProductIds.length > 0) {
        await db
          .delete(transportLegs)
          .where(inArray(transportLegs.entityId, created.biocharProductIds));
      }
      if (created.deliveryIds.length > 0) {
        await deleteOutputDeliveryFixtures(db, inArray(deliveries.id, created.deliveryIds));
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
      if (created.facilityIds.length > 0) {
        await deleteOutputFacilityFixtures(db, inArray(facilities.id, created.facilityIds));
      }

      for (const ids of Object.values(created)) ids.length = 0;
    });

    async function createFixture(
      tagPrefix: string,
      locationDistances: number[],
      productCount: number,
    ): Promise<DistributionFixture> {
      const tag = `${tagPrefix}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
      const [facility] = await db
        .insert(facilities)
        .values({ ...TEST_SITE_POSITION, timezone: "UTC",
          organizationId: TEST_ORG_ID,
          code: `FAC-${tag}`,
          name: `Transport Sync Facility ${tag}`,
        })
        .returning({ id: facilities.id });
      created.facilityIds.push(facility.id);

      const [customer] = await db
        .insert(customers)
        .values({
          organizationId: TEST_ORG_ID,
          code: `CUS-${tag}`,
          name: `Transport Sync Customer ${tag}`,
        })
        .returning({ id: customers.id });
      created.customerIds.push(customer.id);

      const locations = await db
        .insert(customerLocations)
        .values(
          locationDistances.map((distance, index) => ({
            ...TEST_SITE_POSITION,
            organizationId: TEST_ORG_ID,
            customerId: customer.id,
            name: `Transport Sync Site ${tag}-${index}`,
          })),
        )
        .returning({ id: customerLocations.id });
      const locationIds = locations.map((location) => location.id);
      await db.insert(customerLocationFacilityDistances).values(locations.map((location, index) => ({ organizationId: TEST_ORG_ID, locationId: location.id, facilityId: facility.id, distanceKm: locationDistances[index], distanceSource: "manual" as const })));
      created.customerLocationIds.push(...locationIds);

      const recipe = await outputProductFixtureValues(db, { organizationId: TEST_ORG_ID, facilityId: facility.id, code: "unused", massKg: 1_000 });
      const products = await db
        .insert(biocharProducts)
        .values(
          await outputProductFixtureValues(db, Array.from({ length: productCount }, (_, index) => ({
            organizationId: TEST_ORG_ID,
            facilityId: facility.id,
            code: `BP-${tag}-${index}`,
            formulationId: recipe.formulationId,
            massKg: 1_000,
            moistureContentPercent: 0,
          }))),
        )
        .returning({ id: biocharProducts.id });
      const productIds = products.map((product) => product.id);
      created.biocharProductIds.push(...productIds);
      for (const productId of productIds) await preparePureOutputProductFixture(db, productId);

      const [order] = await db
        .insert(orders)
        .values(await outputOrderFixtureValues(db, {
          organizationId: TEST_ORG_ID,
          facilityId: facility.id,
          customerId: customer.id,
          customerLocationId: locationIds[0],
          biocharProductId: productIds[0],
          code: `OR-${tag}`,
          orderDate: new Date("2026-07-18T00:00:00Z"),
          quantityKg: 500,
          packaging: "bagged",
        }))
        .returning({ id: orders.id });
      created.orderIds.push(order.id);

      return {
        facilityId: facility.id,
        customerId: customer.id,
        locationIds,
        productIds,
        orderId: order.id,
      };
    }

    async function createDelivered(
      fixture: DistributionFixture,
      codeSuffix: string,
      productId: string,
      massKg: number,
      distanceKmOverride?: number,
    ) {
      const source = await preparePureOutputProductFixture(db, productId);
      const preview = await previewOutputStock(ctx, { kind: "delivery", facilityId: fixture.facilityId, storageLocationId: source.storageLocationId, occurredAt: "2026-07-19T12:00:00.000Z", wetMassKg: massKg, moisturePercent: 0 });
      const [order] = await db.select().from(orders).where(eq(orders.id, fixture.orderId));
      const delivery = await createDelivery(ctx, { vehicleId, code: `DL-${codeSuffix}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`, facilityId: fixture.facilityId, deliveryDate: new Date("2026-07-19T12:00:00.000Z"), idempotencyKey: crypto.randomUUID(), basisFingerprint: preview.basisFingerprint, status: "delivered", distanceKmOverride, distanceSource: distanceKmOverride === undefined ? null : "manual", customerLocationId: order.customerLocationId, lines: [{ orderId: fixture.orderId, storageLocationId: source.storageLocationId, moisturePercent: 0, deliveredWetMassKg: massKg }] });
      created.deliveryIds.push(delivery.id);
      return delivery;
    }

    it("serializes two delivery aggregates on one product across real connections", async () => {
      const fixture = await createFixture("RACE", [10], 1);
      const [secondOrder] = await db
        .insert(orders)
        .values(await outputOrderFixtureValues(db, {
          organizationId: TEST_ORG_ID,
          facilityId: fixture.facilityId,
          customerId: fixture.customerId,
          customerLocationId: fixture.locationIds[0],
          biocharProductId: fixture.productIds[0],
          code: `OR-RACE-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
          orderDate: new Date("2026-07-18T00:00:00Z"),
          quantityKg: 500,
          packaging: "bagged",
        }))
        .returning({ id: orders.id });
      created.orderIds.push(secondOrder.id);
      const secondOrderFixture = { ...fixture, orderId: secondOrder.id };
      const first = await
        createDelivered(fixture, "RACE-A", fixture.productIds[0], 100, 20);
      const second = await createDelivered(
          secondOrderFixture,
          "RACE-B",
          fixture.productIds[0],
          100,
          40,
        );

      let releaseBarrier = () => {};
      let signalBarrierReady = () => {};
      const barrierReady = new Promise<void>((resolve) => {
        signalBarrierReady = resolve;
      });
      const barrierRelease = new Promise<void>((resolve) => {
        releaseBarrier = resolve;
      });
      const barrierTransaction = db.transaction(async (tx) => {
        await tx.execute(sql`lock table ${transportLegs} in share mode`);
        signalBarrierReady();
        await barrierRelease;
      });

      let updates:
        | Promise<
            [
              PromiseSettledResult<Awaited<ReturnType<typeof updateDelivery>>>,
              PromiseSettledResult<Awaited<ReturnType<typeof updateDelivery>>>,
            ]
          >
        | undefined;

      try {
        await barrierReady;
        updates = Promise.allSettled([
          updateDelivery(ctx, first.id, { vehicleId, expectedVersion: await labLogisticsVersion(ctx, "deliveries", first.id),
            distanceKmOverride: 30,
            distanceSource: "manual",
          }),
          updateDelivery(ctx, second.id, { vehicleId, expectedVersion: await labLogisticsVersion(ctx, "deliveries", second.id),
            distanceKmOverride: 70,
            distanceSource: "manual",
          }),
        ]);

        // One transaction has passed the aggregate lock and is parked on the
        // table-write barrier. A distinct connection must be waiting on that
        // transaction's advisory lock before the barrier is released.
        await expect
          .poll(
            async () => {
              const result = await db.execute<{ ready: boolean }>(sql`
                with blocked_transport_writers as (
                  select pid
                  from pg_locks
                  where not granted
                    and mode = 'RowExclusiveLock'
                    and relation = 'transport_legs'::regclass
                )
                select exists (
                  select 1
                  from pg_locks waiting
                  join pg_locks held
                    on held.locktype = waiting.locktype
                   and held.database is not distinct from waiting.database
                   and held.classid is not distinct from waiting.classid
                   and held.objid is not distinct from waiting.objid
                   and held.objsubid is not distinct from waiting.objsubid
                  where waiting.locktype = 'advisory'
                    and not waiting.granted
                    and held.granted
                    and held.pid in (select pid from blocked_transport_writers)
                ) as ready
              `);
              return result.rows[0]?.ready ?? false;
            },
            { timeout: BARRIER_TIMEOUT_MS },
          )
          .toBe(true);

        releaseBarrier();
        await barrierTransaction;
        const results = await updates;
        expect(results.every((result) => result.status === "fulfilled")).toBe(true);

        const [derived] = await db
          .select({
            distanceKm: transportLegs.distanceKm,
            loadMassKg: transportLegs.loadMassKg,
          })
          .from(transportLegs)
          .where(and(
            eq(transportLegs.entityType, "biochar"),
            eq(transportLegs.entityId, fixture.productIds[0]),
            eq(transportLegs.isDerived, true),
          ));

        expect(derived).toEqual({ distanceKm: 50, loadMassKg: 200 });
      } finally {
        releaseBarrier();
        await barrierTransaction.catch(() => undefined);
        await updates?.catch(() => undefined);
      }
    });

    it("serializes a first delivery with its location route update", async () => {
      const fixture = await createFixture("ROUTE", [10], 1);

      let releaseBarrier = () => {};
      let signalBarrierReady = () => {};
      const barrierReady = new Promise<void>((resolve) => {
        signalBarrierReady = resolve;
      });
      const barrierRelease = new Promise<void>((resolve) => {
        releaseBarrier = resolve;
      });
      const barrierTransaction = db.transaction(async (tx) => {
        await tx.execute(sql`lock table ${deliveries} in share mode`);
        signalBarrierReady();
        await barrierRelease;
      });

      let deliveryPromise:
        | ReturnType<typeof createDelivered>
        | undefined;
      let locationUpdatePromise:
        | ReturnType<typeof updateCustomerLocation>
        | undefined;

      try {
        await barrierReady;
        deliveryPromise = createDelivered(
          fixture,
          "ROUTE-FIRST",
          fixture.productIds[0],
          100,
        );

        // The delivery holds the route-topology lock before it reaches the
        // insert barrier. This gives the location update a deterministic race.
        await expect
          .poll(
            async () => {
              const result = await db.execute<{ ready: boolean }>(sql`
                select exists (
                  select 1
                  from pg_locks
                  where not granted
                    and mode = 'RowExclusiveLock'
                    and relation = 'deliveries'::regclass
                ) as ready
              `);
              return result.rows[0]?.ready ?? false;
            },
            { timeout: BARRIER_TIMEOUT_MS },
          )
          .toBe(true);

        locationUpdatePromise = updateCustomerLocation(
          ctx,
          fixture.locationIds[0],
          { expectedVersion: await masterDataVersion(ctx, "customerLocations", fixture.locationIds[0]), facilityDistances: [{ facilityId: fixture.facilityId, distanceKm: 55, distanceSource: "manual" }] },
        );

        await expect
          .poll(
            async () => {
              const result = await db.execute<{ ready: boolean }>(sql`
                with blocked_delivery_writers as (
                  select pid
                  from pg_locks
                  where not granted
                    and mode = 'RowExclusiveLock'
                    and relation = 'deliveries'::regclass
                )
                select exists (
                  select 1
                  from pg_locks waiting
                  join pg_locks held
                    on held.locktype = waiting.locktype
                   and held.database is not distinct from waiting.database
                   and held.classid is not distinct from waiting.classid
                   and held.objid is not distinct from waiting.objid
                   and held.objsubid is not distinct from waiting.objsubid
                  where waiting.locktype = 'advisory'
                    and not waiting.granted
                    and held.granted
                    and held.pid in (select pid from blocked_delivery_writers)
                ) as ready
              `);
              return result.rows[0]?.ready ?? false;
            },
            { timeout: BARRIER_TIMEOUT_MS },
          )
          .toBe(true);

        releaseBarrier();
        await barrierTransaction;
        await deliveryPromise;
        await locationUpdatePromise;

        const [derived] = await db
          .select({
            distanceKm: transportLegs.distanceKm,
            loadMassKg: transportLegs.loadMassKg,
          })
          .from(transportLegs)
          .where(and(
            eq(transportLegs.entityType, "biochar"),
            eq(transportLegs.entityId, fixture.productIds[0]),
            eq(transportLegs.isDerived, true),
          ));

        expect(derived).toEqual({ distanceKm: 10, loadMassKg: 100 });
      } finally {
        releaseBarrier();
        await barrierTransaction.catch(() => undefined);
        await deliveryPromise?.catch(() => undefined);
        await locationUpdatePromise?.catch(() => undefined);
      }
    });

    it("keeps the order formulation and inherited delivery legs unchanged when a formulation repoint is rejected", async () => {
      const fixture = await createFixture("REPOINT", [20], 3);
      await createDelivered(
        fixture,
        "REPOINT-INHERITED",
        fixture.productIds[0],
        100,
      );
      await createDelivered(
        fixture,
        "REPOINT-SECOND",
        fixture.productIds[2],
        50,
      );

      const [orderBefore] = await db.select().from(orders).where(eq(orders.id, fixture.orderId));
      const otherRecipe = await outputProductFixtureValues(db, { organizationId: TEST_ORG_ID, facilityId: fixture.facilityId, code: "unused" });
      await expect(
        runOperationInProcess(updateOrder, ctx, { orderId: fixture.orderId, expectedVersion: await labLogisticsVersion(ctx, "orders", fixture.orderId),
          formulationId: otherRecipe.formulationId, }),
      ).rejects.toThrow(
        /Order relationship is used by delivery/,
      );

      const legs = await db
        .select({
          entityId: transportLegs.entityId,
          distanceKm: transportLegs.distanceKm,
          loadMassKg: transportLegs.loadMassKg,
        })
        .from(transportLegs)
        .where(and(
          inArray(transportLegs.entityId, fixture.productIds),
          eq(transportLegs.isDerived, true),
        ));

      expect(legs).toEqual(expect.arrayContaining([
        { entityId: fixture.productIds[0], distanceKm: 20, loadMassKg: 100 },
        { entityId: fixture.productIds[2], distanceKm: 20, loadMassKg: 50 },
      ]));
      expect(legs.find((leg) => leg.entityId === fixture.productIds[1])).toBeUndefined();

      const [orderAfter] = await db.select().from(orders).where(eq(orders.id, fixture.orderId));
      expect(orderAfter).toEqual(orderBefore);
    });

    it("keeps same-product deliveries at other destinations when a customer location changes", async () => {
      const fixture = await createFixture("LOCATION", [20, 60, 100], 1);
      const inherited = await createDelivered(
        fixture,
        "LOCATION-INHERITED",
        fixture.productIds[0],
        100,
      );
      const [secondOrder] = await db
        .insert(orders)
        .values(await outputOrderFixtureValues(db, {
          organizationId: TEST_ORG_ID,
          facilityId: fixture.facilityId,
          customerId: fixture.customerId,
          customerLocationId: fixture.locationIds[2],
          biocharProductId: fixture.productIds[0],
          code: `OR-LOCATION-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
          orderDate: new Date("2026-07-18T00:00:00Z"),
          quantityKg: 500,
          packaging: "bagged",
        }))
        .returning({ id: orders.id });
      created.orderIds.push(secondOrder.id);
      const otherDestination = await createDelivered(
        { ...fixture, orderId: secondOrder.id },
        "LOCATION-OTHER-DESTINATION",
        fixture.productIds[0],
        100,
      );
      await db.transaction((tx) =>
        syncBiocharProductTransportLegs(ctx, tx, [fixture.productIds[0]]),
      );

      await expect(runOperationInProcess(updateOrder, ctx, { orderId: fixture.orderId, expectedVersion: await labLogisticsVersion(ctx, "orders", fixture.orderId),
        customerLocationId: fixture.locationIds[1], })).rejects.toThrow(/Order relationship is used by delivery/);
      await updateCustomerLocation(ctx, fixture.locationIds[0], { expectedVersion: await masterDataVersion(ctx, "customerLocations", fixture.locationIds[0]), facilityDistances: [{ facilityId: fixture.facilityId, distanceKm: 60, distanceSource: "manual" }] });

      const [derived] = await db
        .select({
          distanceKm: transportLegs.distanceKm,
          loadMassKg: transportLegs.loadMassKg,
        })
        .from(transportLegs)
        .where(and(
          eq(transportLegs.entityId, fixture.productIds[0]),
          eq(transportLegs.isDerived, true),
        ));
      expect(derived).toEqual({ distanceKm: 60, loadMassKg: 200 });

      const deliveryLocations = await db
        .select({ id: deliveries.id, customerLocationId: orders.customerLocationId })
        .from(deliveries)
        .innerJoin(deliveryLines, eq(deliveryLines.deliveryId, deliveries.id))
        .innerJoin(orders, eq(deliveryLines.orderId, orders.id))
        .where(inArray(deliveries.id, [inherited.id, otherDestination.id]));
      expect(deliveryLocations).toHaveLength(2);
      expect(deliveryLocations).toEqual(expect.arrayContaining([
        { id: inherited.id, customerLocationId: fixture.locationIds[0] },
        { id: otherDestination.id, customerLocationId: fixture.locationIds[2] },
      ]));
    });
  },
);
