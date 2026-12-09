import { countQueries } from "./helpers/query-counter";
import { loadRunEmissionContributors } from "@/data-access/credit-batch-emission-contributors";
import { loadProductionSourceManifest, loadCountedFailedTransportOwners } from "@/data-access/production-source-manifest";
import { getTransportFeedstockCountedRemovals } from "@/data-access/certification-lineage-guards";
import { insertRemovalFixture } from "./helpers/removal-fixture";
import { eq } from "drizzle-orm";
import { buildCreateDatapointRequest } from "@/lib/isometric/transformers/datapoint";
import { beforeAll, expect, it } from "vitest";
import { db } from "@/db";
import { certificationSubmissions, creditBatches, creditBatchProductionRuns, facilities, feedstocks, productionRunFeedstocks, productionRuns, storageLocations, transportLegs } from "@/db/schema";
import { getRecordedEnergyInputs } from "@/data-access/energy";
import { getEmissionAllocation } from "@/data-access/emission-allocation";
import { loadBatchesEmissionAutomaticFacts } from "@/data-access/batch-emission-automatic-figures";
import { buildEnergyBreakdown } from "@/lib/energy/attribution";
import { aggregateProductionRuns, enrichWithTransportLegs } from "@/lib/isometric/utils/aggregation";
import { NOT_YET } from "@/types/emission-allocation";
import { withLineageFixture } from "./helpers/certification-lineage-fixture";
import { failedRunFixture } from "./helpers/failed-run-fixture";
import { ensureTestOrg, makeTestOrgContext, TEST_ORG_ID } from "./helpers/test-org";

const ROLLBACK = new Error("rollback energy parity fixture");
const ARCHIVED_TRIP_DISTANCE_KM = 12;
const ARCHIVED_TRIP_LOAD_KG = 1_500;
const ARCHIVED_TRIP_TONNE_KM = 18;
beforeAll(() => ensureTestOrg());

it("agrees on complete and failed batch activity and once-only transport while keeping start-day flows", async () => {
  await expect(db.transaction(async tx => {
    const f = await failedRunFixture(tx);
    const ctx = makeTestOrgContext();
    const batchId = f.batch!.id;
    const [bin] = await tx.insert(storageLocations).values({ ...f.site, type: "biochar_bin",
      code: `FR-OUT-${crypto.randomUUID()}`, name: "Material output" }).returning();
    const [complete] = await tx.insert(productionRuns).values({ ...f.run, id: undefined,
      code: `FR-COMPLETE-${crypto.randomUUID()}`, status: "complete", startTime: new Date("2026-03-02"), endTime: new Date("2026-03-03"),
      outputPostedAt: new Date("2026-03-03"), biocharStorageLocationId: bin.id,
      biocharOutputKg: 20, biocharDryMassKg: 20, biocharMoisturePercent: 0 }).returning();
    await tx.insert(creditBatchProductionRuns).values({ ...f.org, productionRunId: complete.id, creditBatchId: batchId });
    // The failed run is earlier and owns both this shared intake and its exclusive intake.
    await tx.insert(productionRunFeedstocks).values({ ...f.org, productionRunId: complete.id, feedstockId: f.stock.id, wetMassUsedKg: 100 });
    const [exclusive] = await tx.insert(feedstocks).values({ ...f.stock, id: undefined, code: `FR-EXCLUSIVE-${crypto.randomUUID()}` }).returning();
    await tx.insert(productionRunFeedstocks).values({ ...f.org, productionRunId: f.run.id, feedstockId: exclusive.id, wetMassUsedKg: 100 });
    const legs = await tx.insert(transportLegs).values([f.stock.id, exclusive.id].map(entityId => ({
      ...f.org, entityType: "feedstock" as const, entityId, distanceKm: 10, loadMassKg: 1000, transportMethodType: "road" as const,
    }))).returning();
    await tx.update(productionRuns).set({ biocharDryMassKg: 999, biocharOutputKg: 999 }).where(eq(productionRuns.id, f.run.id));
    const { inputs } = await getRecordedEnergyInputs(ctx, f.facility.id, tx);
    const energy = buildEnergyBreakdown(inputs, { from: null, to: "2026-03-31" });
    const activity = energy.records.find(record => record.scope === "batch" && record.id === batchId)!.footprint.activity;
    const automatic = (await loadBatchesEmissionAutomaticFacts(ctx, [batchId], {}, tx))[batchId].automaticFigures;
    const removalInputs = enrichWithTransportLegs(aggregateProductionRuns([complete], undefined, { failedContributors: [f.run] }),
      { feedstock: legs, biochar: [], sample: [] });
    expect(energy.records.find(record => record.scope === "batch" && record.id === batchId)?.dryMassKg).toBe(20);
    expect(inputs.runs.find(run => run.id === f.run.id)?.biocharDryMassKg).toBeNull();
    expect(activity.startup).toBe(4);
    expect(activity.genset + activity.preprocessing).toBe(14);
    expect(activity.grid).toBe(10);
    expect(activity.feedstockTransport).toBe(20);
    expect(activity.startup).toBe(Number(automatic["run-startup-diesel"]!.magnitude));
    expect(activity.genset + activity.preprocessing).toBe(Number(automatic["run-genset-diesel"]!.magnitude));
    expect(activity.grid).toBe(Number(automatic["run-electricity"]!.magnitude));
    expect(activity.feedstockTransport).toBe(Number(automatic["feedstock-transport"]!.magnitude));
    expect(removalInputs).toMatchObject({ totalStartupDieselLitres: activity.startup,
      totalGensetDieselLitres: activity.genset + activity.preprocessing, totalElectricityKwh: activity.grid,
      feedstockTransportMassDistanceTonneKm: activity.feedstockTransport, totalBiocharDryMassKg: 20 });
    const payloadCases = [
      { source: "run-startup-diesel", group: "pyrolysis", blueprint: "fuel_usage_by_volume", key: "volume_of_fuel", kind: "volume", unit: "l", value: activity.startup },
      { source: "run-genset-diesel", group: "pyrolysis", blueprint: "fuel_usage_by_volume", key: "volume_of_fuel", kind: "volume", unit: "l", value: activity.genset + activity.preprocessing },
      { source: "run-electricity", group: "pyrolysis", blueprint: "grid_electricity_use", key: "electricity_use", kind: "energy", unit: "kWh", value: activity.grid },
      { source: "feedstock-transport", group: "biomass-feedstock-transport", blueprint: "mass_distance_based_ci_emissions", key: "mass_distance", kind: "mass_distance", unit: "tonne * km", value: activity.feedstockTransport },
    ] as const;
    for (const item of payloadCases) {
      const payload = buildCreateDatapointRequest({
        groupKey: item.group, componentBlueprintKey: item.blueprint,
        lineContract: { scope: "operating", automaticSource: item.source, entryPolicy: "additive", origin: "reviewed" },
        rtcInput: { input_key: item.key, quantity_kind: item.kind, type: "monitored", datapoint_id: null, display_name: item.key },
        blueprintInput: { input_key: item.key, quantity_kind: item.kind, compatible_unit: item.unit, data_shape: "SCALAR", description: "" },
        agg: { ...removalInputs, weightedOrganicCarbonPercent: null, weightedHToCorgRatio: null, weightedOToCorgRatio: null },
        projectId: "test-project", supplierRefId: f.run.id,
      });
      expect(payload.quantity.magnitude).toBe(item.value);
    }
    expect(energy.records.find(record => record.id === f.run.id)?.day).toBe("2026-02-28");
    expect(energy.flows.filter(flow => flow.source === "startup")).toContainEqual({
      source: "startup", creditBatchId: batchId, day: "2026-02-28", activity: 2,
    });
    const allocation = await getEmissionAllocation(ctx, { creditBatchId: batchId }, tx);
    expect(allocation.records.find(record => record.id === f.run.id)?.parts).toMatchObject([{ key: batchId, fraction: 1 }]);
    expect(allocation.records.find(record => record.id === exclusive.id)?.feedstock?.firstRun?.id).toBe(f.run.id);
    throw ROLLBACK;
  })).rejects.toBe(ROLLBACK);
});


it.each([
  { status: "draft", own: true, claimed: false, reserved: true },
  { status: "draft", own: false, claimed: false, reserved: true },
  { status: "draft", own: true, claimed: true },
  { status: "submitted", own: true, claimed: true },
  { status: "draft", own: false, claimed: true },
  { status: "submitted", own: false, claimed: true },
  { status: "draft", own: false, claimed: false },
] as const)("keeps Energy and batch transport relative to the claim: %j", async (scenario) => {
  const { status, own, claimed } = scenario;
  const reserved = "reserved" in scenario && scenario.reserved;
  await expect(db.transaction(async tx => {
    const f = await failedRunFixture(tx);
    const ctx = makeTestOrgContext();
    const batchId = f.batch!.id;
    const [claim, other] = await insertRemovalFixture(tx, [f.site, f.site]);
    if (claimed) await tx.update(creditBatches).set({ productionEmissionsClaimedByRemovalId: claim.id })
      .where(eq(creditBatches.id, batchId));
    await tx.insert(transportLegs).values({ ...f.org, entityType: "feedstock", entityId: f.stock.id,
      distanceKm: 10, loadMassKg: 1000, transportMethodType: "road" });
    const before = (await loadBatchesEmissionAutomaticFacts(ctx, [batchId], {}, tx))[batchId];
    const [reservation] = await tx.insert(certificationSubmissions).values({ ...f.org, provider: "isometric", submissionType: "removal",
      localEntityType: "removal", localEntityId: claim.id, version: 1, status, lockedAt: status === "draft" ? new Date() : null,
      payloadSnapshot: { transportFeedstockIds: own ? [f.stock.id] : [] } }).returning();
    if (!own) await tx.insert(certificationSubmissions).values({ ...f.org, provider: "isometric", submissionType: "removal",
      localEntityType: "removal", localEntityId: other.id, version: 1, status, lockedAt: status === "draft" ? new Date() : null,
      payloadSnapshot: { transportFeedstockIds: [f.stock.id] } });
    if (reserved) await tx.update(creditBatches).set({ productionEmissionsClaimReservedBySubmissionId: reservation.id })
      .where(eq(creditBatches.id, batchId));
    const facts = (await loadBatchesEmissionAutomaticFacts(ctx, [batchId], {}, tx))[batchId];
    const { inputs } = await getRecordedEnergyInputs(ctx, f.facility.id, tx);
    const energy = buildEnergyBreakdown(inputs, { from: null, to: "2026-03-31" });
    const activity = energy.records.find(record => record.scope === "batch" && record.id === batchId)!.footprint.activity;
    expect(activity.feedstockTransport).toBe(own ? 10 : 0);
    expect(facts.automaticFigures["feedstock-transport"]).toEqual({ magnitude: own ? "10" : "0", unit: "km * tonne" });
    expect(facts.automaticRecordCounts?.["feedstock-transport"]).toBe(own ? 1 : 0);
    if (own) expect(facts).toEqual(before);
    throw ROLLBACK;
  })).rejects.toBe(ROLLBACK);
});


// Ownership resolution costs four reads; counted snapshots must always cost one.
const FAILED_OWNER_QUERY_BUDGET = 5;
const CLAIMED_BATCH_COUNT = 3;

it("loads counted snapshots once for batches with distinct claiming Removals", async () => {
  await expect(db.transaction(async tx => {
    const ctx = makeTestOrgContext();
    const fixtures: Awaited<ReturnType<typeof failedRunFixture>>[] = [];
    const claims = new Map<string, string>();
    for (let i = 0; i < CLAIMED_BATCH_COUNT; i++) {
      const f = await failedRunFixture(tx);
      fixtures.push(f);
      const [removal] = await insertRemovalFixture(tx, [f.site]);
      claims.set(f.batch!.id, removal.id);
      await tx.update(creditBatches).set({ productionEmissionsClaimedByRemovalId: removal.id })
        .where(eq(creditBatches.id, f.batch!.id));
      await tx.insert(certificationSubmissions).values({ ...f.org, provider: "isometric",
        submissionType: "removal", localEntityType: "removal", localEntityId: removal.id,
        version: 1, status: "draft", lockedAt: new Date(), payloadSnapshot: { transportFeedstockIds: [f.stock.id] } });
    }
    const contributors = await loadRunEmissionContributors(ctx, fixtures.map(f => f.run.id), tx);
    const single = await countQueries(() => loadCountedFailedTransportOwners(ctx, contributors.slice(0, 1), tx, claims));
    const many = await countQueries(() => loadCountedFailedTransportOwners(ctx, contributors, tx, claims));
    expect(single.result.size).toBe(1);
    expect(many.result).toEqual(new Map(fixtures.map(f => [f.stock.id, f.run.id])));
    expect(many.queries).toBe(single.queries);
    expect(many.queries).toBe(FAILED_OWNER_QUERY_BUDGET);
    const relationships = await countQueries(() =>
      getTransportFeedstockCountedRemovals(ctx, fixtures.map(f => f.stock.id), tx));
    expect(relationships.queries).toBe(1);
    for (const f of fixtures) {
      expect(relationships.result.get(f.stock.id)).toEqual(new Set([claims.get(f.batch!.id)]));
    }
    // A second listing Removal must exclude the intake even when its own snapshot also lists it.
    await tx.insert(certificationSubmissions).values({ ...fixtures[0].org, provider: "isometric",
      submissionType: "removal", localEntityType: "removal", localEntityId: claims.get(fixtures[1].batch!.id)!,
      version: 2, status: "submitted", payloadSnapshot: { transportFeedstockIds: [fixtures[0].stock.id] } });
    const excluded = await loadCountedFailedTransportOwners(ctx, contributors, tx, claims);
    expect(excluded.has(fixtures[0].stock.id)).toBe(false);
    expect(excluded.size).toBe(CLAIMED_BATCH_COUNT - 1);
    throw ROLLBACK;
  })).rejects.toBe(ROLLBACK);
});

it.each(["legacy", "sent"] as const)("replays the archived failed run in Emissions and Allocation with a %s snapshot", async (snapshot) => {
  await expect(db.transaction(async tx => {
    const ctx = makeTestOrgContext();
    const f = await failedRunFixture(tx);
    const batchId = f.batch!.id;
    const [sender] = await insertRemovalFixture(tx, [f.site]);
    const archivedAt = new Date();
    const [earlier] = await tx.insert(productionRuns).values({ ...f.run, id: undefined,
      code: `FR-EARLIER-${crypto.randomUUID()}`, startTime: new Date("2026-02-27"), archivedAt }).returning();
    await tx.insert(productionRunFeedstocks).values({ ...f.org, productionRunId: earlier.id, feedstockId: f.stock.id, wetMassUsedKg: 100 });
    await tx.insert(transportLegs).values({ ...f.org, entityType: "feedstock", entityId: f.stock.id,
      distanceKm: 10, loadMassKg: 1000, transportMethodType: "road" });
    const manifest = await loadProductionSourceManifest(ctx, [batchId], tx, sender.id);
    expect(manifest.failedContributors.map(run => run.runId)).toEqual([f.run.id]);
    await tx.insert(certificationSubmissions).values({ ...f.org, provider: "isometric", submissionType: "removal",
      localEntityType: "removal", localEntityId: sender.id, version: 1, status: "submitted", submittedAt: new Date(),
      payloadSnapshot: { productionSourceManifest: manifest, ...(snapshot === "sent" ? { transportFeedstockIds: [f.stock.id] } : {}) } });
    await tx.update(creditBatches).set({ archivedAt, productionEmissionsClaimedByRemovalId: sender.id }).where(eq(creditBatches.id, batchId));
    await tx.update(productionRuns).set({ archivedAt }).where(eq(productionRuns.id, f.run.id));
    const facts = (await loadBatchesEmissionAutomaticFacts(ctx, [batchId], { useArchivedSubmission: true }, tx))[batchId];
    const allocation = await getEmissionAllocation(ctx, { creditBatchId: batchId }, tx);
    const counted = allocation.records.filter(record => record.parts.some(part => part.key === batchId && part.fraction === 1));
    const electricity = counted.filter(record => record.group === "production").flatMap(record => record.quantities.filter(q => q.unit === "kWh"));
    expect(electricity).toMatchObject([{ value: 5 }]);
    expect(facts.automaticFigures["run-electricity"]?.magnitude).toBe(String(electricity[0].value));
    const trip = counted.find(record => record.id === f.stock.id);
    expect(trip?.feedstock).toMatchObject({ firstRun: { id: f.run.id }, tonneKm: 10 });
    expect(facts.automaticFigures["feedstock-transport"]?.magnitude).toBe(String(trip?.feedstock?.tonneKm));
    throw ROLLBACK;
  })).rejects.toBe(ROLLBACK);
});

it.each([
  { scenario: "archive after send", archiveBeforeSubmission: false, earlierBatch: "none", snapshot: "sent" },
  { scenario: "archive before ledger finalization", archiveBeforeSubmission: true, earlierBatch: "none", snapshot: "sent" },
  { scenario: "earlier run batched after send", archiveBeforeSubmission: false, earlierBatch: "unclaimed", snapshot: "sent" },
  { scenario: "earlier run in another batch claimed by the sender", archiveBeforeSubmission: false, earlierBatch: "claimed", snapshot: "sent" },
  { scenario: "intake omitted from the sent snapshot", archiveBeforeSubmission: false, earlierBatch: "none", snapshot: "omitted" },
  { scenario: "legacy snapshot without intake IDs", archiveBeforeSubmission: true, earlierBatch: "none", snapshot: "legacy" },
] as const)("agrees on archived completed-run transport with $scenario", async ({ archiveBeforeSubmission, earlierBatch, snapshot }) => {
  await withLineageFixture(async ({ batchId, facilityId, feedstockId, productionRunId, removalId, feedstockTypeId, productionProcessId }) => {
    await expect(db.transaction(async tx => {
      const ctx = makeTestOrgContext();
      const organizationId = TEST_ORG_ID;
      const endTime = new Date("2026-06-13T12:00:00Z");
      const [complete] = await tx.update(productionRuns).set({ status: "complete", endTime, outputPostedAt: endTime })
        .where(eq(productionRuns.id, productionRunId)).returning();
      const legs = await tx.insert(transportLegs).values({ organizationId, entityType: "feedstock", entityId: feedstockId,
        distanceKm: ARCHIVED_TRIP_DISTANCE_KM, loadMassKg: ARCHIVED_TRIP_LOAD_KG, transportMethodType: "road" }).returning();
      const aggregated = enrichWithTransportLegs(aggregateProductionRuns([complete]), { feedstock: legs, biochar: [], sample: [] });
      const sent = buildCreateDatapointRequest({
        groupKey: "biomass-feedstock-transport", componentBlueprintKey: "mass_distance_based_ci_emissions",
        lineContract: { scope: "operating", automaticSource: "feedstock-transport", entryPolicy: "additive", origin: "reviewed" },
        rtcInput: { input_key: "mass_distance", quantity_kind: "mass_distance", type: "monitored", datapoint_id: null, display_name: "Mass distance" },
        blueprintInput: { input_key: "mass_distance", quantity_kind: "mass_distance", compatible_unit: "tonne * km", data_shape: "SCALAR", description: "" },
        agg: { ...aggregated, weightedOrganicCarbonPercent: null, weightedHToCorgRatio: null, weightedOToCorgRatio: null },
        projectId: "test-project", supplierRefId: removalId,
      });
      expect(sent.quantity.magnitude).toBe(ARCHIVED_TRIP_TONNE_KM);
      const submittedAt = new Date("2026-06-17");
      const archivedAt = new Date(archiveBeforeSubmission ? "2026-06-16" : "2026-07-01");
      const submission = { organizationId, provider: "isometric", submissionType: "removal", localEntityType: "removal", localEntityId: removalId } as const;
      const payloadSnapshot = {
        ...(snapshot === "legacy" ? {} : { transportFeedstockIds: snapshot === "sent" ? [feedstockId] : [] }),
        ...(snapshot === "omitted" ? {} : { transport: { datapointBodies: [{ rtcId: "transport-component", inputKey: "mass_distance", body: sent }] } }),
      };
      await tx.insert(certificationSubmissions).values([
        { ...submission, version: 1, status: "submitted", submittedAt, externalId: `archive-trip-${removalId}`, payloadSnapshot },
        { ...submission, version: 2, status: "draft", payloadSnapshot: { transportFeedstockIds: [] } },
      ]);
      // A legacy snapshot names no intakes, so its archived batch keeps the live owner like an unsent one (#1813).
      let expectedOwner = snapshot === "omitted" ? NOT_YET : batchId;
      let expectedRun = snapshot === "omitted" ? undefined : productionRunId;
      let unclaimedBatchId: string | undefined;
      if (earlierBatch !== "none") {
        const earlierEnd = new Date("2026-06-12T12:00:00Z");
        const attachedAt = new Date(earlierBatch === "claimed" ? "2026-06-13" : "2026-06-18");
        const [otherBatch] = await tx.insert(creditBatches).values({ organizationId, facilityId, feedstockTypeId, productionProcessId,
          code: `CB-EARLIER-${batchId}`, startDate: "2026-06-01", endDate: "2026-06-12", archivedAt,
          productionEmissionsClaimedByRemovalId: earlierBatch === "claimed" ? removalId : null,
        }).returning({ id: creditBatches.id });
        const [otherRun] = await tx.insert(productionRuns).values({ ...complete, id: undefined, code: `PR-EARLIER-${batchId}`,
          startTime: new Date("2026-06-12T08:00:00Z"), endTime: earlierEnd, outputPostedAt: earlierEnd, archivedAt,
        }).returning({ id: productionRuns.id });
        await tx.insert(creditBatchProductionRuns).values({ organizationId, creditBatchId: otherBatch.id,
          productionRunId: otherRun.id, createdAt: attachedAt });
        await tx.insert(productionRunFeedstocks).values({ organizationId, productionRunId: otherRun.id,
          feedstockId, wetMassUsedKg: ARCHIVED_TRIP_LOAD_KG });
        await tx.update(creditBatches).set({ startDate: "2026-06-13" }).where(eq(creditBatches.id, batchId));
        if (earlierBatch === "claimed") {
          expectedOwner = otherBatch.id;
          expectedRun = otherRun.id;
        } else {
          unclaimedBatchId = otherBatch.id;
        }
      }
      await tx.update(facilities).set({ archivedAt }).where(eq(facilities.id, facilityId));
      await tx.update(creditBatches).set({ archivedAt, productionEmissionsClaimedByRemovalId: removalId }).where(eq(creditBatches.id, batchId));
      await tx.update(productionRuns).set({ archivedAt }).where(eq(productionRuns.id, productionRunId));
      await tx.update(feedstocks).set({ archivedAt }).where(eq(feedstocks.id, feedstockId));
      const facts = (await loadBatchesEmissionAutomaticFacts(ctx, [batchId], { useArchivedSubmission: true }, tx))[batchId];
      const expectedMagnitude = expectedOwner === batchId ? sent.quantity.magnitude : 0;
      expect(facts.automaticRecordCounts?.["feedstock-transport"]).toBe(expectedOwner === batchId ? legs.length : 0);
      expect(facts.automaticFigures["feedstock-transport"]).toEqual({
        magnitude: String(expectedMagnitude), unit: "km * tonne",
      });
      if (unclaimedBatchId) {
        const siblingFacts = (await loadBatchesEmissionAutomaticFacts(ctx, [unclaimedBatchId], { useArchivedSubmission: true }, tx))[unclaimedBatchId];
        expect(siblingFacts.automaticRecordCounts?.["feedstock-transport"]).toBe(0);
        expect(siblingFacts.automaticFigures["feedstock-transport"]).toEqual({ magnitude: "0", unit: "km * tonne" });
        expect(siblingFacts.feedstockTripsCountedOn).toMatchObject([{ feedstockId, creditBatchId: batchId }]);
      }
      const allocation = await getEmissionAllocation(ctx, { creditBatchId: batchId }, tx);
      const trip = allocation.records.find(record => record.id === feedstockId);
      expect(trip?.parts.filter(part => part.fraction > 0)).toMatchObject([{ key: expectedOwner, fraction: 1 }]);
      expect(trip?.feedstock?.firstRun?.id).toBe(expectedRun);
      expect(trip?.feedstock?.tonneKm).toBe(sent.quantity.magnitude);
      const live = (await loadBatchesEmissionAutomaticFacts(ctx, [batchId], {}, tx))[batchId];
      // Without the snapshot replay, the archived intake keeps its first run as owner (#1813).
      expect(live.automaticRecordCounts?.["feedstock-transport"]).toBe(earlierBatch === "none" ? legs.length : 0);
      throw ROLLBACK;
    })).rejects.toBe(ROLLBACK);
  }, "none");
});
