/**
 * An exact-id run list read finds runs archived together with their facility (the Emissions
 * tab of an archived batch links to them) and nothing else archived; a plain list read
 * hides every archived run.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { facilities, productionRuns } from "@/db/schema";
import { archiveFacility } from "@/data-access/facilities";
import { getProductionRuns } from "@/data-access/production-runs";
import { deleteProductionRun } from "@/lib/operations/production-runs";
import { runOperation } from "@/lib/operations/runner";
import {
  createApiProductionRunFixture, productionRunInput, removeApiFeedstockFixture, seedApiFeedstock, type ApiProductionRunFixture,
} from "./helpers/api-feedstock-fixture";
import { RUN_INTAKE_WET_KG, seedApiProductionRun } from "./helpers/api-production-run-fixture";

const TIMEOUT_MS = 30_000;
const INDEPENDENT_ARCHIVE_DATE = new Date("2026-01-01T00:00:00Z");
let fixture: ApiProductionRunFixture;
beforeEach(async () => { fixture = await createApiProductionRunFixture("archived-run-read"); });
afterEach(async () => { await removeApiFeedstockFixture(fixture); });

async function seedRun() {
  await seedApiFeedstock(fixture, RUN_INTAKE_WET_KG);
  const { row } = await seedApiProductionRun(fixture);
  return row;
}
async function archiveWorkingFacility() {
  const [facility] = await db.select({ version: facilities.version }).from(facilities)
    .where(and(eq(facilities.id, fixture.facilityId), eq(facilities.organizationId, fixture.ctx.organizationId)));
  await archiveFacility(fixture.ctx, fixture.facilityId, facility.version);
}
const ids = async (runIds: string[]) => (await getProductionRuns(fixture.ctx, { ids: runIds }));

describe("getProductionRuns with an archived run", { timeout: TIMEOUT_MS }, () => {
  it("finds a run archived with its facility by exact id and hides it from a plain list", async () => {
    const row = await seedRun();
    expect((await ids([row.id])).items[0].archivedAt).toBeNull();
    await archiveWorkingFacility();

    const exact = await ids([row.id]);
    expect(exact.items.map((run) => run.id)).toEqual([row.id]);
    expect(exact.total).toBe(1);
    expect(exact.items[0].archivedAt).toBeInstanceOf(Date);

    const plain = await getProductionRuns(fixture.ctx, {});
    expect(plain.items.map((run) => run.id)).not.toContain(row.id);
    expect(plain.total).toBe(0);
  });

  it("does not return a run archived on its own, in rows or count, before or after the facility archive", async () => {
    const row = await seedRun();
    await db.update(productionRuns).set({ archivedAt: INDEPENDENT_ARCHIVE_DATE })
      .where(and(eq(productionRuns.id, row.id), eq(productionRuns.organizationId, fixture.ctx.organizationId)));

    expect(await ids([row.id])).toMatchObject({ items: [], total: 0 });
    await archiveWorkingFacility();
    expect(await ids([row.id])).toMatchObject({ items: [], total: 0 });
  });
});

it("refuses deletion of a run archived with its facility", { timeout: TIMEOUT_MS }, async () => {
  const { row: { id } } = await seedApiProductionRun(fixture, productionRunInput(fixture, false));
  await archiveWorkingFacility();

  const readRun = () => db.select().from(productionRuns)
    .where(and(eq(productionRuns.id, id), eq(productionRuns.organizationId, fixture.ctx.organizationId)));
  const [archived] = await readRun();
  expect(archived.archivedAt).not.toBeNull();

  await expect(runOperation(deleteProductionRun, fixture.ctx, { productionRunId: id, expectedVersion: archived.version }))
    .rejects.toMatchObject({ code: "not_found", message: "Production run was not found.", issues: [] });
  expect(await readRun()).toEqual([archived]);
});
