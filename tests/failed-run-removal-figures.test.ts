import { loadProductionSourceManifest } from "@/data-access/production-source-manifest";
import { SUBMISSION_METADATA_KEYS } from "@/lib/certification/submission-metadata";
import { LOCK_TTL_MS } from "@/lib/isometric/utils/lock";
import { getEmissionAllocation } from "@/data-access/emission-allocation";
import { getTransportFeedstockCountedRemovals } from "@/data-access/certification-lineage-guards";
import { creditBatches, certificationSubmissions } from "@/db/schema";
import { insertRemovalFixture } from "./helpers/removal-fixture";
import { eq } from "drizzle-orm";
import { productionRuns, storageLocations, creditBatchProductionRuns } from "@/db/schema";
import { loadCreditBatchRollups } from "@/data-access/credit-batch-accounting";
import { beforeAll, expect, it } from "vitest";
import { db } from "@/db";
import { transportLegs } from "@/db/schema";
import { loadBatchesEmissionAutomaticFacts } from "@/data-access/batch-emission-automatic-figures";
import { getFeedstockTransportOwnerBatches } from "@/data-access/feedstock-transport-ownership";
import { getTransportFreezeFeedstockIds } from "@/data-access/feedstock-transport-ownership-freeze";
import { ensureTestOrg, makeTestOrgContext } from "./helpers/test-org";
import { failedRunFixture } from "./helpers/failed-run-fixture";

const ROLLBACK = new Error("rollback failed figures fixture");
const TRIP_DISTANCE_KM = 10;
const TRIP_LOAD_KG = 1000;
const KG_PER_TONNE = 1000;
const TRIP_TKM = String(TRIP_DISTANCE_KM * TRIP_LOAD_KG / KG_PER_TONNE);

beforeAll(() => ensureTestOrg());
it("counts full failed production and transport with no material membership or stored mass", async () => {
  await expect(db.transaction(async tx => {
    const fixture = await failedRunFixture(tx);
    const ctx = makeTestOrgContext();
    await tx.insert(transportLegs).values({ ...fixture.org, entityType: "feedstock", entityId: fixture.stock.id,
      distanceKm: 10, loadMassKg: 1000, transportMethodType: "road" });
    const facts = (await loadBatchesEmissionAutomaticFacts(ctx, [fixture.batch!.id], {}, tx))[fixture.batch!.id];
    expect(facts.automaticFigures).toMatchObject({
      "run-startup-diesel": { magnitude: "2", unit: "L" },
      "run-genset-diesel": { magnitude: "7", unit: "L" },
      "run-electricity": { magnitude: "5", unit: "kWh" },
      "feedstock-dry-mass": { magnitude: "100", unit: "kg" },
      "feedstock-transport": { magnitude: "10", unit: "km * tonne" },
      "biochar-dry-mass": null, "safety-margin": null,
    });
    expect(facts.automaticRecordCounts?.["run-electricity"]).toBe(1);
    expect((await getFeedstockTransportOwnerBatches(ctx, [fixture.stock.id], tx)).get(fixture.stock.id)).toEqual([
      { creditBatchId: fixture.batch!.id, code: fixture.batch!.code },
    ]);
    expect(await getTransportFreezeFeedstockIds(ctx, tx, { batchIds: [fixture.batch!.id] })).toContain(fixture.stock.id);
    throw ROLLBACK;
  })).rejects.toBe(ROLLBACK);
});

it("shows a failed run's feedstock draw on the batch whose window holds its end day", async () => {
  await expect(db.transaction(async tx => {
    const fixture = await failedRunFixture(tx);
    const allocation = await getEmissionAllocation(makeTestOrgContext(), { creditBatchId: fixture.batch!.id }, tx);
    const feedstock = allocation.records.find(record => record.id === fixture.stock.id)?.feedstock;
    expect(feedstock?.used).toMatchObject([{ creditBatchId: fixture.batch!.id, kg: 100 }]);
    expect(feedstock?.unbatchedRunKg).toBe(0);
    throw ROLLBACK;
  })).rejects.toBe(ROLLBACK);
});

it("leaves every material rollup and figure unchanged by stale positive failed output", async () => {
  await expect(db.transaction(async tx => {
    const fixture = await failedRunFixture(tx);
    const ctx = makeTestOrgContext();
    const ids = [fixture.batch!.id];
    const [outputBin] = await tx.insert(storageLocations).values({ ...fixture.site, type: "biochar_bin",
      code: `FR-OUT-${crypto.randomUUID()}`, name: "Material output" }).returning();
    const [material] = await tx.insert(productionRuns).values({ ...fixture.run, id: undefined,
      code: `FR-MATERIAL-${crypto.randomUUID()}`, status: "complete", startTime: new Date("2026-03-02"), endTime: new Date("2026-03-03"),
      outputPostedAt: new Date("2026-03-03"), biocharStorageLocationId: outputBin.id,
      biocharOutputKg: 20, biocharDryMassKg: 20, biocharMoisturePercent: 0 }).returning();
    await tx.insert(creditBatchProductionRuns).values({ ...fixture.org, creditBatchId: fixture.batch!.id, productionRunId: material.id });
    const before = await loadCreditBatchRollups(ctx, ids, { includeRunForwards: true }, tx);
    const figures = await loadBatchesEmissionAutomaticFacts(ctx, ids, {}, tx);
    await tx.update(productionRuns).set({ biocharOutputKg: 999, biocharDryMassKg: 999, biocharMoisturePercent: 0 }).where(eq(productionRuns.id, fixture.run.id));
    expect(await loadCreditBatchRollups(ctx, ids, { includeRunForwards: true }, tx)).toEqual(before);
    expect(await loadBatchesEmissionAutomaticFacts(ctx, ids, {}, tx)).toEqual(figures);
    throw ROLLBACK;
  })).rejects.toBe(ROLLBACK);
});

it.each([null, 0])("preserves a failed electricity reading of %s", async electricityKwh => {
  await expect(db.transaction(async tx => {
    const fixture = await failedRunFixture(tx);
    await tx.update(productionRuns).set({ electricityKwh }).where(eq(productionRuns.id, fixture.run.id));
    const facts = (await loadBatchesEmissionAutomaticFacts(makeTestOrgContext(), [fixture.batch!.id], {}, tx))[fixture.batch!.id];
    expect(facts.automaticFigures["run-electricity"]).toEqual(electricityKwh === null ? null : { magnitude: "0", unit: "kWh" });
    expect(facts.automaticRecordCounts?.["run-electricity"]).toBe(1);
    throw ROLLBACK;
  })).rejects.toBe(ROLLBACK);
});


it.each([
  { name: "superseded never sent", submission: { status: "superseded", supersededAt: new Date() }, counted: false },
  { name: "superseded after send", submission: { status: "superseded", supersededAt: new Date(), submittedAt: new Date() }, counted: true },
  { name: "superseded with a retained lockedAt", submission: { status: "superseded", supersededAt: new Date(), lockedAt: new Date() }, counted: false },
  { name: "draft lease expired", submission: { status: "draft", lockedAt: new Date(Date.now() - LOCK_TTL_MS) }, counted: true },
  { name: "possible registry write", submission: { status: "draft", metadata: { externalMutation: "possible" } }, counted: true },
  { name: "registry ID recorded", submission: { status: "draft", externalId: "registry-removal" }, counted: true },
  { name: "submitted", submission: { status: "submitted", submittedAt: new Date() }, counted: true },
  { name: "locked draft", submission: { status: "draft", lockedAt: new Date() }, counted: true },
  { name: "unlocked draft", submission: { status: "draft" }, counted: false },
] as const)("resolves failed transport for a $name attempt", async ({ submission, counted }) => {
  await expect(db.transaction(async tx => {
    const f = await failedRunFixture(tx);
    const ctx = makeTestOrgContext();
    const [holder, current] = await insertRemovalFixture(tx, [
      { ...f.site }, { ...f.site },
    ]);
    await tx.insert(certificationSubmissions).values({ ...f.org, provider: "isometric", submissionType: "removal",
      localEntityType: "removal", localEntityId: holder.id, version: 1, ...submission, payloadSnapshot: { transportFeedstockIds: [f.stock.id] } });
    await tx.insert(transportLegs).values({ ...f.org, entityType: "feedstock", entityId: f.stock.id,
      distanceKm: TRIP_DISTANCE_KM, loadMassKg: TRIP_LOAD_KG, transportMethodType: "road" });
    const countedRemovals = await getTransportFeedstockCountedRemovals(ctx, [f.stock.id], tx);
    expect(countedRemovals.get(f.stock.id) ?? new Set()).toEqual(new Set(counted ? [holder.id] : []));
    const facts = (await loadBatchesEmissionAutomaticFacts(ctx, [f.batch!.id], { removalId: current.id }, tx))[f.batch!.id];
    const figure = facts.automaticFigures["feedstock-transport"];
    expect(figure).toEqual({ magnitude: counted ? "0" : TRIP_TKM, unit: "km * tonne" });
    expect(facts.automaticRecordCounts?.["feedstock-transport"]).toBe(counted ? 0 : 1);
    const manifest = await loadProductionSourceManifest(ctx, [f.batch!.id], tx, current.id);
    expect(manifest.failedContributors.map(run => run.runId)).toEqual([f.run.id]);
    expect(manifest.countedTransportFeedstockIds).toEqual(counted ? [] : [f.stock.id]);
    // Its own historical snapshot must not remove transport on a retry.
    expect((await loadProductionSourceManifest(ctx, [f.batch!.id], tx, holder.id)).countedTransportFeedstockIds).toEqual([f.stock.id]);
    if (!counted && submission.status === "superseded") {
      await tx.update(creditBatches).set({ productionEmissionsClaimedByRemovalId: current.id }).where(eq(creditBatches.id, f.batch!.id));
      const allocation = await getEmissionAllocation(ctx, { removalId: current.id }, tx);
      const trip = allocation.records.find(record => record.group === "feedstockTransport" && record.id === f.stock.id);
      expect(trip).toMatchObject({
        quantities: [{ value: Number(figure?.magnitude), unit: "t·km" }],
        removalParts: [{ key: current.id, fraction: 1, basis: [{ kind: "claim" }] }],
      });
    }
    throw ROLLBACK;
  })).rejects.toBe(ROLLBACK);
});

it("restores the replacement Removal's transport figure after the sent Removal is deleted", async () => {
  await expect(db.transaction(async tx => {
    const f = await failedRunFixture(tx);
    const ctx = makeTestOrgContext();
    const [original, replacement] = await insertRemovalFixture(tx, [f.site, f.site]);
    const batchId = f.batch!.id;
    const [sent] = await tx.insert(certificationSubmissions).values({
      ...f.org, provider: "isometric", submissionType: "removal", localEntityType: "removal",
      localEntityId: original.id, status: "submitted", submittedAt: new Date(), externalId: crypto.randomUUID(),
      payloadSnapshot: { transportFeedstockIds: [f.stock.id] },
    }).returning({ id: certificationSubmissions.id });
    await tx.insert(transportLegs).values({ ...f.org, entityType: "feedstock", entityId: f.stock.id,
      distanceKm: TRIP_DISTANCE_KM, loadMassKg: TRIP_LOAD_KG, transportMethodType: "road" });
    const counts = () => getTransportFeedstockCountedRemovals(ctx, [f.stock.id], tx);
    const figure = async () => (await loadBatchesEmissionAutomaticFacts(ctx, [batchId], { removalId: replacement.id }, tx))
      [batchId].automaticFigures["feedstock-transport"];
    expect((await counts()).get(f.stock.id)).toEqual(new Set([original.id]));
    expect(await figure()).toEqual({ magnitude: "0", unit: "km * tonne" });

    await tx.update(certificationSubmissions).set({ status: "rejected", lockedAt: null,
      metadata: { [SUBMISSION_METADATA_KEYS.deletion]: { deletedAt: new Date().toISOString() } },
    }).where(eq(certificationSubmissions.id, sent.id));
    expect((await counts()).has(f.stock.id)).toBe(false);
    expect(await figure()).toEqual({ magnitude: TRIP_TKM, unit: "km * tonne" });
    expect((await loadProductionSourceManifest(ctx, [batchId], tx, replacement.id)).countedTransportFeedstockIds)
      .toEqual([f.stock.id]);
    throw ROLLBACK;
  })).rejects.toBe(ROLLBACK);
});
