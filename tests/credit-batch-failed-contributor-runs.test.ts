import { beforeAll, describe, expect, it } from "vitest";
import { db, type DbTransaction } from "@/db";
import { eq } from "drizzle-orm";
import { certificationSubmissions, creditBatches, facilities, productionRuns } from "@/db/schema";
import { loadProductionSourceManifest } from "@/data-access/production-source-manifest";
import { insertRemovalFixture } from "./helpers/removal-fixture";
import { getCreditBatchFailedContributorRuns } from "@/data-access/credit-batch-production-run-options";
import { ensureTestOrg, makeTestOrgContext } from "./helpers/test-org";
import { failedRunFixture } from "./helpers/failed-run-fixture";

const ROLLBACK = new Error("rollback failed contributor runs fixture");

/** The facility archive cascade: facility, its runs and the batch share one timestamp. */
async function archive(tx: DbTransaction, fixture: Awaited<ReturnType<typeof failedRunFixture>>) {
  const archivedAt = new Date("2026-06-01T00:00:00Z");
  await tx.update(facilities).set({ archivedAt }).where(eq(facilities.id, fixture.site.facilityId));
  await tx.update(productionRuns).set({ archivedAt }).where(eq(productionRuns.facilityId, fixture.site.facilityId));
  await tx.update(creditBatches).set({ archivedAt }).where(eq(creditBatches.id, fixture.batch!.id));
}
beforeAll(() => ensureTestOrg());
const ctx = makeTestOrgContext();

describe("getCreditBatchFailedContributorRuns", () => {
  it("returns the failed runs that count in the batch, with their production inputs (#1779)", async () => {
    await expect(db.transaction(async (tx) => {
      const fixture = await failedRunFixture(tx);
      // A running run in the same window is not a contributor until it is complete.
      await tx.insert(productionRuns).values({
        ...fixture.site, reactorId: fixture.run.reactorId, code: `FR-RUN-${crypto.randomUUID()}`,
        startTime: new Date("2026-03-10T08:00:00Z"), status: "running", dieselOperationLiters: 100,
      });
      const runs = await getCreditBatchFailedContributorRuns(ctx, fixture.batch!.id, tx);
      expect(runs).toEqual([expect.objectContaining({
        id: fixture.run.id, status: "failed",
        dieselOperationLiters: 2, dieselGensetLiters: 3, preprocessingFuelLiters: 4, electricityKwh: 5, feedstockMassDryKg: 100,
      })]);
      expect(await getCreditBatchFailedContributorRuns({ ...ctx, organizationId: crypto.randomUUID() }, fixture.batch!.id, tx)).toEqual([]);
      throw ROLLBACK;
    })).rejects.toBe(ROLLBACK);
  });

  it("returns nothing when the failed run ends outside the batch window", async () => {
    await expect(db.transaction(async (tx) => {
      const fixture = await failedRunFixture(tx, { endTime: "2026-04-01T12:00:00Z" });
      expect(await getCreditBatchFailedContributorRuns(ctx, fixture.batch!.id, tx)).toEqual([]);
      throw ROLLBACK;
    })).rejects.toBe(ROLLBACK);
  });

  it("leaves the failed run out of an archived batch whose Removal never sent it (#1779)", async () => {
    await expect(db.transaction(async (tx) => {
      const fixture = await failedRunFixture(tx);
      await archive(tx, fixture);
      expect(await getCreditBatchFailedContributorRuns(ctx, fixture.batch!.id, tx)).toEqual([]);
      throw ROLLBACK;
    })).rejects.toBe(ROLLBACK);
  });

  it("replays the failed run an archived batch's submitted manifest names (#1779)", async () => {
    await expect(db.transaction(async (tx) => {
      const fixture = await failedRunFixture(tx);
      const [sender] = await insertRemovalFixture(tx, [fixture.site]);
      const manifest = await loadProductionSourceManifest(ctx, [fixture.batch!.id], tx, sender.id);
      await tx.insert(certificationSubmissions).values({ ...fixture.org, provider: "isometric", submissionType: "removal",
        localEntityType: "removal", localEntityId: sender.id, version: 1, status: "submitted", submittedAt: new Date(),
        payloadSnapshot: { productionSourceManifest: manifest } });
      await tx.update(creditBatches).set({ productionEmissionsClaimedByRemovalId: sender.id }).where(eq(creditBatches.id, fixture.batch!.id));
      await archive(tx, fixture);
      const runs = await getCreditBatchFailedContributorRuns(ctx, fixture.batch!.id, tx);
      expect(runs).toEqual([expect.objectContaining({ id: fixture.run.id, status: "failed", dieselOperationLiters: 2 })]);
      throw ROLLBACK;
    })).rejects.toBe(ROLLBACK);
  });

  it("reads in its own snapshot when the caller passes no transaction", async () => {
    expect(await getCreditBatchFailedContributorRuns(ctx, crypto.randomUUID())).toEqual([]);
  });
});
