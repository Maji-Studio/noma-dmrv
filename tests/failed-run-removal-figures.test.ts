import { loadProductionSourceManifest } from "@/data-access/production-source-manifest";
import { SUBMISSION_METADATA_KEYS } from "@/lib/certification/submission-metadata";
import { LOCK_TTL_MS } from "@/lib/isometric/utils/lock";
import { NOT_YET } from "@/types/emission-allocation";
import { getEmissionAllocation } from "@/data-access/emission-allocation";
import { getTransportFeedstockCountedRemovals } from "@/data-access/certification-lineage-guards";
import { creditBatches, certificationSubmissions, certifierRemovals } from "@/db/schema";
import { insertRemovalFixture } from "./helpers/removal-fixture";
import { and, eq } from "drizzle-orm";
import { productionRuns, storageLocations, creditBatchProductionRuns } from "@/db/schema";
import { loadCreditBatchRollups } from "@/data-access/credit-batch-accounting";
import { beforeAll, expect, it } from "vitest";
import { db, type DbTransaction } from "@/db";
import { transportLegs } from "@/db/schema";
import { loadBatchesEmissionAutomaticFacts } from "@/data-access/batch-emission-automatic-figures";
import { getFeedstockTransportOwnerBatches } from "@/data-access/feedstock-transport-ownership";
import { getTransportFreezeFeedstockIds } from "@/data-access/feedstock-transport-ownership-freeze";
import { ensureTestOrg, makeTestOrgContext } from "./helpers/test-org";
import { failedRunFixture } from "./helpers/failed-run-fixture";

const ROLLBACK = new Error("rollback failed figures fixture");
const TRIP_DISTANCE_KM = 10;
const TRIP_LOAD_KG = 1000;

async function fixtureWithDeletedSnapshot(tx: DbTransaction,
  sendEvidence: Pick<typeof certificationSubmissions.$inferInsert, "externalId" | "submittedAt">) {
  const f = await failedRunFixture(tx);
  const removals = await insertRemovalFixture(tx, [f.site, f.site]);
  const [deleted, replacement] = removals.sort((a, b) => a.id.localeCompare(b.id));
  const snapshot = { ...f.org, provider: "isometric", submissionType: "removal", localEntityType: "removal",
    payloadSnapshot: { transportFeedstockIds: [f.stock.id] } } as const;
  // Mirror finalized deletion in the fixture transaction: the Removal is hard-deleted and its audit row keeps send evidence.
  await tx.insert(certificationSubmissions).values({ ...snapshot, ...sendEvidence, localEntityId: deleted.id,
    status: "rejected", metadata: { deletion: { deletedAt: new Date().toISOString() } } });
  await tx.delete(certifierRemovals).where(and(eq(certifierRemovals.id, deleted.id),
    eq(certifierRemovals.facilityId, f.site.facilityId), eq(certifierRemovals.organizationId, f.org.organizationId)));
  await tx.insert(transportLegs).values({ ...f.org, entityType: "feedstock", entityId: f.stock.id,
    distanceKm: TRIP_DISTANCE_KM, loadMassKg: TRIP_LOAD_KG, transportMethodType: "road" });
  return { f, deleted, replacement, snapshot };
}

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
  { name: "submitted without send evidence", submission: { status: "submitted" }, holderBasis: "wouldClaim" },
  { name: "submitted", submission: { status: "submitted", submittedAt: new Date() }, holderBasis: "claim" },
  { name: "active draft", submission: { status: "draft", lockedAt: new Date() }, holderBasis: "wouldClaim" },
  { name: "rejected before send", submission: { status: "rejected" }, holderBasis: null },
  { name: "superseded before send", submission: { status: "superseded", supersededAt: new Date() }, holderBasis: null },
  { name: "superseded before send with a retained lockedAt", submission: { status: "superseded", lockedAt: new Date() }, holderBasis: null },
  { name: "draft lease expired before reservation", submission: { status: "draft", lockedAt: new Date(Date.now() - LOCK_TTL_MS) }, holderBasis: "wouldClaim" },
  { name: "unlocked draft", submission: { status: "draft" }, holderBasis: null },
  { name: "superseded after send", submission: { status: "superseded", submittedAt: new Date() }, holderBasis: "claim" },
  { name: "possible registry write", submission: { status: "draft", metadata: { externalMutation: "possible" } }, holderBasis: "wouldClaim" },
  { name: "confirmed registry write", submission: { status: "draft", metadata: { externalMutation: "confirmed" } }, holderBasis: "wouldClaim" },
  { name: "registry ID recorded", submission: { status: "draft", externalId: "registry-removal" }, holderBasis: "claim" },
] as const)("resolves failed transport for a $name attempt", async ({ submission, holderBasis }) => {
  const counted = holderBasis !== null;
  await expect(db.transaction(async tx => {
    const f = await failedRunFixture(tx);
    const ctx = makeTestOrgContext();
    const [holder, current] = await insertRemovalFixture(tx, [
      { ...f.site }, { ...f.site },
    ]);
    await tx.insert(certificationSubmissions).values({ ...f.org, provider: "isometric", submissionType: "removal",
      localEntityType: "removal", localEntityId: holder.id, version: 1, ...submission, payloadSnapshot: { transportFeedstockIds: [f.stock.id] } });
    await tx.insert(transportLegs).values({ ...f.org, entityType: "feedstock", entityId: f.stock.id,
      distanceKm: 10, loadMassKg: 1000, transportMethodType: "road" });
    const countedRemovals = await getTransportFeedstockCountedRemovals(ctx, [f.stock.id], tx);
    expect(countedRemovals.get(f.stock.id) ?? new Set()).toEqual(new Set(counted ? [holder.id] : []));
    const facts = (await loadBatchesEmissionAutomaticFacts(ctx, [f.batch!.id], { removalId: current.id }, tx))[f.batch!.id];
    expect(facts.automaticFigures["feedstock-transport"]).toEqual({ magnitude: counted ? "0" : "10", unit: "km * tonne" });
    expect(facts.automaticRecordCounts?.["feedstock-transport"]).toBe(counted ? 0 : 1);
    const manifest = await loadProductionSourceManifest(ctx, [f.batch!.id], tx, current.id);
    expect(manifest.failedContributors.map(run => run.runId)).toEqual([f.run.id]);
    expect(manifest.countedTransportFeedstockIds).toEqual(counted ? [] : [f.stock.id]);
    // Its own historical snapshot must not remove transport on a retry.
    expect((await loadProductionSourceManifest(ctx, [f.batch!.id], tx, holder.id)).countedTransportFeedstockIds).toEqual([f.stock.id]);
    await tx.insert(certificationSubmissions).values({ ...f.org, provider: "isometric", submissionType: "removal",
      localEntityType: "removal", localEntityId: current.id, status: "submitted", submittedAt: new Date(),
      payloadSnapshot: { transportFeedstockIds: manifest.countedTransportFeedstockIds } });
    await tx.update(creditBatches).set({ productionEmissionsClaimedByRemovalId: current.id }).where(eq(creditBatches.id, f.batch!.id));
    const allocation = await getEmissionAllocation(ctx, { removalId: current.id }, tx);
    const trip = allocation.records.find(record => record.group === "feedstockTransport" && record.id === f.stock.id);
    expect(trip?.quantities).toMatchObject([{ value: 10, unit: "t·km" }]);
    expect(trip?.removalParts).toMatchObject([{ key: counted ? holder.id : current.id, fraction: 1,
      basis: [{ kind: holderBasis ?? "claim" }] }]);
    throw ROLLBACK;
  })).rejects.toBe(ROLLBACK);
});

it("allocates the active draft snapshot to its Removal before the batch is reserved or claimed", async () => {
  await expect(db.transaction(async tx => {
    const f = await failedRunFixture(tx);
    const ctx = makeTestOrgContext();
    const [current] = await insertRemovalFixture(tx, f.site);
    await tx.insert(transportLegs).values({ ...f.org, entityType: "feedstock", entityId: f.stock.id,
      distanceKm: 10, loadMassKg: 1000, transportMethodType: "road" });
    expect(f.batch).toMatchObject({ productionEmissionsClaimedByRemovalId: null, productionEmissionsClaimReservedBySubmissionId: null });
    await tx.insert(certificationSubmissions).values({ ...f.org, provider: "isometric", submissionType: "removal",
      localEntityType: "removal", localEntityId: current.id, status: "draft", lockedAt: new Date(),
      payloadSnapshot: { transportFeedstockIds: [f.stock.id] } });
    const allocation = await getEmissionAllocation(ctx, { removalId: current.id }, tx);
    const trip = allocation.records.find(record => record.group === "feedstockTransport" && record.id === f.stock.id);
    expect(trip?.quantities).toMatchObject([{ value: 10, unit: "t·km" }]);
    expect(trip?.removalParts).toMatchObject([{ key: current.id, fraction: 1, basis: [{ kind: "wouldClaim" }] }]);
    throw ROLLBACK;
  })).rejects.toBe(ROLLBACK);
});

it.each([true, false])("resolves competing locked transport snapshots with a batch reservation: %s", async reserved => {
  await expect(db.transaction(async tx => {
    const f = await failedRunFixture(tx);
    const ctx = makeTestOrgContext();
    const removals = await insertRemovalFixture(tx, [f.site, f.site]);
    const [first, holder] = removals.sort((a, b) => a.id.localeCompare(b.id));
    const snapshot = { ...f.org, provider: "isometric", submissionType: "removal", localEntityType: "removal",
      status: "draft", lockedAt: new Date(), payloadSnapshot: { transportFeedstockIds: [f.stock.id] } } as const;
    await tx.insert(certificationSubmissions).values({ ...snapshot, localEntityId: first.id });
    const [attempt] = await tx.insert(certificationSubmissions).values({ ...snapshot, localEntityId: holder.id }).returning();
    if (reserved) await tx.update(creditBatches).set({ productionEmissionsClaimReservedBySubmissionId: attempt.id })
      .where(eq(creditBatches.id, f.batch!.id));

    const allocation = await getEmissionAllocation(ctx, { removalId: first.id }, tx);
    const trip = allocation.records.find(record => record.group === "feedstockTransport" && record.id === f.stock.id);
    expect(trip?.removalParts).toMatchObject([{ key: reserved ? holder.id : NOT_YET, fraction: 1,
      basis: [{ kind: reserved ? "wouldClaim" : "notYet" }] }]);
    throw ROLLBACK;
  })).rejects.toBe(ROLLBACK);
});

it("prefers the permanent batch claimant when two Removals have sent the trip", async () => {
  await expect(db.transaction(async tx => {
    const f = await failedRunFixture(tx);
    const removals = await insertRemovalFixture(tx, [f.site, f.site]);
    const [first, claimant] = removals.sort((a, b) => a.id.localeCompare(b.id));
    const snapshot = { ...f.org, provider: "isometric", submissionType: "removal", localEntityType: "removal",
      status: "submitted", submittedAt: new Date(), payloadSnapshot: { transportFeedstockIds: [f.stock.id] } } as const;
    await tx.insert(certificationSubmissions).values(removals.map(({ id }) => ({ ...snapshot, localEntityId: id })));
    await tx.update(creditBatches).set({ productionEmissionsClaimedByRemovalId: claimant.id }).where(eq(creditBatches.id, f.batch!.id));

    const allocation = await getEmissionAllocation(makeTestOrgContext(), { removalId: first.id }, tx);
    const trip = allocation.records.find(record => record.group === "feedstockTransport" && record.id === f.stock.id);
    expect(trip?.removalParts).toMatchObject([{ key: claimant.id, fraction: 1, basis: [{ kind: "claim" }] }]);
    throw ROLLBACK;
  })).rejects.toBe(ROLLBACK);
});

it("keeps the sent basis when the same Removal has a newer locked draft for the trip", async () => {
  await expect(db.transaction(async tx => {
    const f = await failedRunFixture(tx);
    const [holder] = await insertRemovalFixture(tx, f.site);
    const snapshot = { ...f.org, provider: "isometric", submissionType: "removal", localEntityType: "removal",
      localEntityId: holder.id, payloadSnapshot: { transportFeedstockIds: [f.stock.id] } } as const;
    await tx.insert(certificationSubmissions).values([
      { ...snapshot, version: 1, status: "superseded", submittedAt: new Date() },
      { ...snapshot, version: 2, status: "draft", lockedAt: new Date() },
    ]);

    const allocation = await getEmissionAllocation(makeTestOrgContext(), { removalId: holder.id }, tx);
    const trip = allocation.records.find(record => record.group === "feedstockTransport" && record.id === f.stock.id);
    expect(trip?.removalParts).toMatchObject([{ key: holder.id, fraction: 1, basis: [{ kind: "claim" }] }]);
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
    expect(await figure()).toEqual({ magnitude: "10", unit: "km * tonne" });
    expect((await loadProductionSourceManifest(ctx, [batchId], tx, replacement.id)).countedTransportFeedstockIds)
      .toEqual([f.stock.id]);
    throw ROLLBACK;
  })).rejects.toBe(ROLLBACK);
});

it("allocates the trip to a live replacement when an interrupted Removal's snapshot was retained", async () => {
  await expect(db.transaction(async tx => {
    const { f, replacement, snapshot } = await fixtureWithDeletedSnapshot(tx, { externalId: crypto.randomUUID() });
    const ctx = makeTestOrgContext();
    await tx.insert(certificationSubmissions).values({ ...snapshot, localEntityId: replacement.id,
      status: "submitted", submittedAt: new Date() });

    const counted = await getTransportFeedstockCountedRemovals(ctx, [f.stock.id], tx);
    expect(counted.get(f.stock.id)).toEqual(new Set([replacement.id]));
    const allocation = await getEmissionAllocation(ctx, { removalId: replacement.id }, tx);
    expect(allocation.removals.map(removal => removal.id)).toEqual([replacement.id]);
    const trip = allocation.records.find(record => record.group === "feedstockTransport" && record.id === f.stock.id);
    expect(trip?.quantities).toMatchObject([{ value: TRIP_DISTANCE_KM, unit: "t·km" }]);
    expect(trip?.removalParts).toMatchObject([{ key: replacement.id, fraction: 1, basis: [{ kind: "claim" }] }]);
    throw ROLLBACK;
  })).rejects.toBe(ROLLBACK);
});

it("gives the trip to the batch claimant once the only Removal that sent it is deleted", async () => {
  await expect(db.transaction(async tx => {
    const { f, replacement } = await fixtureWithDeletedSnapshot(tx, { submittedAt: new Date() });
    const ctx = makeTestOrgContext();
    const batchId = f.batch!.id;
    // The batch claimant takes the trip: the deleted Removal's registry records are gone.
    await tx.update(storageLocations).set({ uncarbonized: false }).where(eq(storageLocations.id, f.outputBin.id));
    await tx.update(productionRuns).set({ status: "complete" }).where(eq(productionRuns.id, f.run.id));
    await tx.insert(creditBatchProductionRuns).values({ ...f.org, creditBatchId: batchId, productionRunId: f.run.id });
    await tx.update(creditBatches).set({ productionEmissionsClaimedByRemovalId: replacement.id }).where(eq(creditBatches.id, batchId));

    const counted = await getTransportFeedstockCountedRemovals(ctx, [f.stock.id], tx);
    expect(counted.has(f.stock.id)).toBe(false);
    const allocation = await getEmissionAllocation(ctx, { removalId: replacement.id }, tx);
    expect(allocation.removals.map(removal => removal.id)).toEqual([replacement.id]);
    const trip = allocation.records.find(record => record.group === "feedstockTransport" && record.id === f.stock.id);
    expect(trip?.quantities).toMatchObject([{ value: TRIP_DISTANCE_KM, unit: "t·km" }]);
    expect(trip?.parts).toMatchObject([{ key: batchId, fraction: 1 }]);
    expect(trip?.removalParts).toMatchObject([{ key: replacement.id, fraction: 1, basis: [{ kind: "claim" }] }]);
    throw ROLLBACK;
  })).rejects.toBe(ROLLBACK);
});
