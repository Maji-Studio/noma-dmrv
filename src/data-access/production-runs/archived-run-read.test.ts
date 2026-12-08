/**
 * An archived run (its facility was archived) stays out of a plain list read, but an exact-id
 * read finds it: the Emissions tab of an archived batch links to the runs it counted.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { productionRuns } from "@/db/schema";
import {
  createApiProductionRunFixture, removeApiFeedstockFixture, seedApiFeedstock, type ApiProductionRunFixture,
} from "../../../tests/helpers/api-feedstock-fixture";
import { RUN_INTAKE_WET_KG, seedApiProductionRun } from "../../../tests/helpers/api-production-run-fixture";
import { getProductionRuns } from "./queries";

const TIMEOUT_MS = 30_000;
let fixture: ApiProductionRunFixture;
beforeEach(async () => { fixture = await createApiProductionRunFixture("archived-run-read"); });
afterEach(async () => { await removeApiFeedstockFixture(fixture); });

describe("getProductionRuns with an archived run", { timeout: TIMEOUT_MS }, () => {
  it("finds the run by exact id and hides it from a list read without ids", async () => {
    await seedApiFeedstock(fixture, RUN_INTAKE_WET_KG);
    const { row } = await seedApiProductionRun(fixture);
    await db.update(productionRuns).set({ archivedAt: new Date() }).where(and(eq(productionRuns.id, row.id), eq(productionRuns.organizationId, fixture.ctx.organizationId)));

    const exact = await getProductionRuns(fixture.ctx, { ids: [row.id] });
    expect(exact.items.map((run) => run.id)).toEqual([row.id]);
    expect(exact.total).toBe(1);

    const plain = await getProductionRuns(fixture.ctx, {});
    expect(plain.items.map((run) => run.id)).not.toContain(row.id);
    expect(plain.total).toBe(0);
  });
});
