/** Real PostgreSQL tests of the lineage bin reads, in session-local TEMP
 * tables that are always rolled back. Same harness as
 * chain-of-custody-roll-forward.integration.test.ts.
 */
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Client } from "pg";
import { and, eq, is, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import type { db } from "@/db";
import * as schema from "@/db/schema";
import type { OrgContext } from "@/lib/auth/server";
import { TEST_SITE_POSITION } from "../../tests/helpers/test-org";
import { loadLineageBinFactsWithExecutor } from "./chain-of-custody-bins";

const url = process.env.DATABASE_URL;
const CONNECTION_TIMEOUT_MS = 1_000;
const probe = new Client({ connectionString: url, connectionTimeoutMillis: CONNECTION_TIMEOUT_MS });
const available = await probe.connect().then(() => true, () => false);
await probe.end();
if (!available && process.env.CI) throw new Error("Lineage bin tests require PostgreSQL in CI");

const ctx: OrgContext = { organizationId: "bins-org", userId: "bins-user", orgRole: "admin", isPlatformAdmin: false };
const OTHER_ORG = "other-org";
const org = { organizationId: ctx.organizationId };
const ids = Object.fromEntries([
  "facility", "foreignFacility", "feedstockType", "formulation", "feedstockBin", "biocharBin", "productBin", "foreignBin",
  "intake", "foreignIntake", "run", "product", "delivery", "deliveryLine", "destination", "order", "badBin", "badRunA", "badRunB",
].map((key) => [key, randomUUID()]));

const INTAKE_WET_KG = 5_000;
const DRAW_WET_KG = 3_000;
const RUN_OUTPUT_WET_KG = 1_000;
const PRODUCT_WET_KG = 600;
const WATER_ADDED_KG = 40;
const PRODUCT_MOISTURE_PERCENT = 10;
const INTAKE = { supplierId: randomUUID(), feedstockTypeId: ids.feedstockType, moistureContentPercent: 20 };
// TEMP shadows carry no column defaults, so rows the stock ledgers read set their times.
const RECORDED = { createdAt: new Date("2026-01-01T00:00:00Z") };

// The stock helpers read across the ledger, so every table gets a TEMP shadow.
const tables = (Object.values(schema) as unknown[]).filter((value): value is PgTable => is(value, PgTable));
const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
let client: Client;
let executor: typeof db;

describe.skipIf(!available)("lineage bin PostgreSQL reads", () => {
  beforeEach(async () => {
    client = new Client({ connectionString: url, connectionTimeoutMillis: CONNECTION_TIMEOUT_MS });
    await client.connect();
    await client.query("begin");
    for (const table of tables) {
      const config = getTableConfig(table);
      const columns = config.columns.map((column) => `${quote(column.name)} ${column.columnType === "PgEnumColumn" ? "text" : column.getSQLType()}${column.name === "id" ? " default gen_random_uuid()" : ""}`);
      await client.query(`create temporary table ${quote(config.name)} (${columns.join(", ")}) on commit drop`);
    }
    executor = drizzle(client, { schema }) as unknown as typeof db;

    await executor.insert(schema.facilities).values([
      { ...TEST_SITE_POSITION, timezone: "UTC", ...org, id: ids.facility, code: "F", name: "Fixture" },
      { ...TEST_SITE_POSITION, timezone: "UTC", organizationId: OTHER_ORG, id: ids.foreignFacility, code: "X", name: "Foreign" },
    ]);
    await executor.insert(schema.feedstockTypes).values({ ...org, id: ids.feedstockType, code: "MC", name: "Maize cobs", category: "agricultural", usage: "pyrolysis" as const });
    // Same id, other tenant: only the join's org predicate keeps its name out.
    await executor.insert(schema.feedstockTypes).values({ organizationId: OTHER_ORG, id: ids.feedstockType, code: "MC", name: "Foreign type", category: "agricultural", usage: "pyrolysis" as const });
    await executor.insert(schema.formulations).values({ ...org, id: ids.formulation, code: "FORM", name: "Pure", biocharRatio: 1 });
    const bin = (id: string, type: "feedstock_bin" | "biochar_bin" | "product_bin", code: string, name: string) => ({
      ...org, id, facilityId: ids.facility, code, name, type, stockMode: "mix" as const, uncarbonized: false,
    });
    await executor.insert(schema.storageLocations).values([
      { ...bin(ids.feedstockBin, "feedstock_bin", "FB", "Cob pile"), feedstockTypeId: ids.feedstockType },
      bin(ids.biocharBin, "biochar_bin", "BB", "Curing pad"),
      { ...bin(ids.productBin, "product_bin", "PB", "Bag store"), formulationId: ids.formulation },
      { ...bin(ids.foreignBin, "feedstock_bin", "XB", "Foreign pile"), organizationId: OTHER_ORG, facilityId: ids.foreignFacility },
    ]);
    await executor.insert(schema.feedstocks).values([
      { ...org, id: ids.intake, facilityId: ids.facility, code: "FS", status: "complete" as const, storageLocationId: ids.feedstockBin, massWetKg: INTAKE_WET_KG, massDryKg: 4_000, deliveryDate: new Date("2026-01-01"), ...INTAKE, ...RECORDED },
      // Our intake id list names it, but it sits in another tenant's bin.
      { ...org, id: ids.foreignIntake, facilityId: ids.facility, code: "FS-X", status: "complete" as const, storageLocationId: ids.foreignBin, massWetKg: 1, massDryKg: 1, deliveryDate: new Date("2026-01-01"), ...INTAKE, ...RECORDED },
    ]);
    await executor.insert(schema.productionRuns).values({
      ...org, id: ids.run, facilityId: ids.facility, code: "PR", reactorId: randomUUID(), status: "complete",
      startTime: new Date("2026-01-01T08:00:00Z"), biocharStorageLocationId: ids.biocharBin,
      biocharMoisturePercent: 0, biocharOutputKg: RUN_OUTPUT_WET_KG, biocharDryMassKg: RUN_OUTPUT_WET_KG, ...RECORDED,
    });
    await executor.insert(schema.productionRunFeedstockDraws).values([
      { ...org, productionRunId: ids.run, storageLocationId: ids.feedstockBin, wetMassKg: DRAW_WET_KG, ...RECORDED },
      // Another tenant's draw on our run id: only its org filter keeps it out.
      { organizationId: OTHER_ORG, productionRunId: ids.run, storageLocationId: ids.foreignBin, wetMassKg: 7, ...RECORDED },
    ]);
    await executor.insert(schema.biocharProducts).values({
      ...org, id: ids.product, facilityId: ids.facility, code: "BP", formulationId: ids.formulation,
      placedAt: new Date("2026-01-01T12:00:00Z"), productionDate: "2026-01-01", massKg: PRODUCT_WET_KG,
      moistureContentPercent: PRODUCT_MOISTURE_PERCENT, waterAddedKg: WATER_ADDED_KG, storageLocationId: ids.productBin,
      sourceBiocharStorageLocationId: ids.biocharBin, ...RECORDED,
    });
    await executor.insert(schema.biocharProductSourceAllocations).values([
      { ...org, biocharProductId: ids.product, productionRunId: ids.run, sourceStorageLocationId: ids.biocharBin, allocatedWetMassKg: PRODUCT_WET_KG, allocatedDryMassKg: 540 },
      { organizationId: OTHER_ORG, biocharProductId: ids.product, productionRunId: randomUUID(), sourceStorageLocationId: ids.foreignBin, allocatedWetMassKg: 1, allocatedDryMassKg: 1 },
    ]);
    await executor.execute(sql`insert into orders (organization_id, id, facility_id, formulation_id, code, order_date, quantity_kg) values (${ctx.organizationId}, ${ids.order}, ${ids.facility}, ${ids.formulation}, 'O', '2026-01-02', 400)`);
    await executor.insert(schema.deliveries).values({
      ...org, id: ids.delivery, facilityId: ids.facility, code: "D", customerLocationId: ids.destination, deliveryDate: new Date("2026-01-03"),
      status: "delivered",
    });
    await executor.insert(schema.deliveryLines).values({ ...org, id: ids.deliveryLine, deliveryId: ids.delivery, customerLocationId: ids.destination,
      orderId: ids.order, position: 0, storageLocationId: ids.productBin, deliveredWetMassKg: 400, massDryKg: 380 });
  });

  afterEach(async () => {
    if (client) {
      await client.query("rollback");
      await client.end();
    }
  });

  const keys = () => ({
    feedstockIds: [ids.intake, ids.foreignIntake].sort(),
    runIds: [ids.run],
    productIds: [ids.product],
    deliveryIds: [ids.delivery],
  });

  it("reads every recorded bin link of the lineage in one pass", async () => {
    const facts = await loadLineageBinFactsWithExecutor(ctx, keys(), executor);

    expect(facts.feedstockBinIds).toEqual({ [ids.intake]: ids.feedstockBin });
    expect(facts.runFeedstockDraws).toEqual({ [ids.run]: [{ binId: ids.feedstockBin, wetMassKg: DRAW_WET_KG }] });
    expect(facts.runOutputBinIds).toEqual({ [ids.run]: ids.biocharBin });
    expect(facts.productSourceBinIds).toEqual({ [`${ids.product}:${ids.run}`]: ids.biocharBin });
    expect(facts.productPlacements[ids.product]).toMatchObject({ binId: ids.productBin, wetMassKg: PRODUCT_WET_KG + WATER_ADDED_KG });
    expect(facts.productPlacements[ids.product].dryBiocharKg).toBeCloseTo(PRODUCT_WET_KG * (1 - PRODUCT_MOISTURE_PERCENT / 100));
    expect(facts.deliveryLines[ids.delivery]).toMatchObject([{ id: ids.deliveryLine, binId: ids.productBin }]);
    // The product's recorded draw from the run, as the roll-forward reads it (our tenant's row only).
    expect(facts.productRunDraws).toEqual({ [`${ids.product}:${ids.run}`]: { wetKg: PRODUCT_WET_KG, dryKg: 540 } });
    // No saved shipment allocations: the recorded share is left out, the trace still reads.
    expect(facts.deliveryRunShipments).toEqual({});
  });

  it("uses the frozen dry mass for products put in the bin", async () => {
    const frozenDryMassKg = 500;
    const allocations = schema.biocharProductSourceAllocations;
    await executor.update(allocations)
      .set({ allocatedDryMassKg: frozenDryMassKg })
      .where(and(
        eq(allocations.biocharProductId, ids.product),
        eq(allocations.organizationId, ctx.organizationId),
      ));

    const { productPlacements } = await loadLineageBinFactsWithExecutor(ctx, keys(), executor);

    expect(productPlacements[ids.product].dryBiocharKg).toBe(frozenDryMassKg);
  });

  it("reads each run's share of the delivery from saved provenance, as the roll-forward does", async () => {
    const [allocation] = await executor.insert(schema.outputStockAllocations).values({
      ...org, movementId: randomUUID(), sourceStorageLocationId: ids.productBin, biocharProductId: ids.product,
      deliveryLineId: ids.deliveryLine, dryMassKg: "380", wetMassKg: "400", basisSnapshot: {},
    }).returning();
    await executor.insert(schema.outputStockRunAllocations).values({
      ...org, allocationId: allocation!.id, productionRunId: ids.run, dryMassKg: "380",
    });
    const facts = await loadLineageBinFactsWithExecutor(ctx, keys(), executor);
    expect(facts.deliveryRunShipments).toEqual({
      [`${ids.deliveryLine}:${ids.product}:${ids.run}`]: { wetKg: 400, dryKg: 380 },
    });
  });

  it("describes each bin from its own record", async () => {
    const { bins } = await loadLineageBinFactsWithExecutor(ctx, keys(), executor);

    expect(Object.keys(bins).sort()).toEqual([ids.feedstockBin, ids.biocharBin, ids.productBin].sort());
    expect(bins[ids.feedstockBin]).toMatchObject({
      code: "FB", name: "Cob pile", binType: "feedstock_bin", feedstockTypeName: "Maize cobs", holds: "Maize cobs",
      stockMode: "mix", archived: false, currentWetMassKg: INTAKE_WET_KG - DRAW_WET_KG, currentDryMassKg: null,
    });
    expect(bins[ids.feedstockBin].href).toContain(`bin=${ids.feedstockBin}`);
    expect(bins[ids.biocharBin]).toMatchObject({ binType: "biochar_bin", holds: "Biochar" });
    expect(bins[ids.productBin]).toMatchObject({ binType: "product_bin", formulationName: "Pure" });
  });

  it("keeps each output bin's stock when another bin on the trace cannot be read", async () => {
    const before = (await loadLineageBinFactsWithExecutor(ctx, keys(), executor)).bins;
    expect(before[ids.productBin]).toMatchObject({ currentWetMassKg: 640, currentDryMassKg: 540 });
    // A second biochar bin whose two runs share one posting sequence: its ledger cannot be ordered.
    await executor.insert(schema.storageLocations).values({
      ...org, id: ids.badBin, facilityId: ids.facility, code: "BB2", name: "Broken pad", type: "biochar_bin",
      stockMode: "mix", uncarbonized: false,
    });
    const run = (id: string, code: string) => ({
      ...org, id, facilityId: ids.facility, code, reactorId: randomUUID(), status: "complete" as const,
      startTime: new Date("2026-01-01T08:00:00Z"), endTime: new Date("2026-01-01T10:00:00Z"),
      biocharStorageLocationId: ids.badBin, biocharMoisturePercent: 0, biocharOutputKg: 10, biocharDryMassKg: 10,
      stockPostingSequence: BigInt(1), ...RECORDED,
    });
    await executor.insert(schema.productionRuns).values([run(ids.badRunA, "PR-A"), run(ids.badRunB, "PR-B")]);

    const { bins } = await loadLineageBinFactsWithExecutor(ctx, { ...keys(), runIds: [ids.run, ids.badRunA, ids.badRunB] }, executor);
    expect(bins[ids.badBin]).toMatchObject({ currentDryMassKg: null, currentWetMassKg: null });
    for (const binId of [ids.feedstockBin, ids.biocharBin, ids.productBin]) {
      expect(bins[binId]).toMatchObject({
        currentDryMassKg: before[binId]!.currentDryMassKg,
        currentWetMassKg: before[binId]!.currentWetMassKg,
      });
    }
  });

  it("never reads another organization's bins, draws or allocations", async () => {
    const facts = await loadLineageBinFactsWithExecutor(ctx, keys(), executor);

    expect(facts.bins[ids.foreignBin]).toBeUndefined();
    expect(facts.feedstockBinIds[ids.foreignIntake]).toBeUndefined();
    expect(JSON.stringify(facts)).not.toContain(ids.foreignBin);
    expect(JSON.stringify(facts)).not.toContain("Foreign");

    const outsider: OrgContext = { ...ctx, organizationId: OTHER_ORG };
    const theirs = await loadLineageBinFactsWithExecutor(outsider, keys(), executor);
    expect(Object.keys(theirs.bins)).toEqual([ids.foreignBin]);
    expect(theirs.feedstockBinIds).toEqual({});
    expect(theirs.runFeedstockDraws).toEqual({ [ids.run]: [{ binId: ids.foreignBin, wetMassKg: 7 }] });
    expect(theirs.runOutputBinIds).toEqual({});
    expect(theirs.deliveryLines).toEqual({});
  });
});
