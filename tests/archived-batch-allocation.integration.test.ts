import { beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import {
  certificationSubmissions, creditBatches, creditBatchProductionRuns, facilities, feedstocks,
  productionRunFeedstockDraws, productionRunFeedstocks, productionRuns, transportLegs,
} from "@/db/schema";
import { getEmissionAllocation } from "@/data-access/emission-allocation";
import { loadBatchesEmissionAutomaticFacts } from "@/data-access/batch-emission-automatic-figures";
import { NOT_YET, type EmissionAllocation } from "@/types/emission-allocation";
import { withLineageFixture } from "./helpers/certification-lineage-fixture";
import { insertRemovalFixture } from "./helpers/removal-fixture";
import { ensureTestOrg, makeTestOrgContext, TEST_ORG_ID } from "./helpers/test-org";

const DISTANCE_KM = 10;
const DRAW_KG = 600;
const DRAW_DRY_KG = 540;
const LATER_DRAW_KG = 400;
const LATER_DRAW_DRY_KG = 360;
const SHARED_DRAW_WET_KG = 500;
const SHARED_DRAW_DRY_KG = 450;
const SHARED_TRIP_TONNE_KM = 10;
const ROLLBACK = new Error("rollback archived allocation fixture");
const ctx = makeTestOrgContext();

beforeAll(() => ensureTestOrg());

function feedstockTonneKm(allocation: EmissionAllocation, creditBatchId: string) {
  return allocation.records.filter(record => record.group === "feedstockTransport").reduce((total, record) => {
    const fraction = record.parts.filter(part => part.key === creditBatchId).reduce((sum, part) => sum + part.fraction, 0);
    const quantity = record.quantities.find(row => row.unit === "t·km");
    return fraction ? total + fraction * (quantity?.value ?? 0) : total;
  }, 0);
}

describe("archived facility keeps its batch's feedstock transport (real database)", () => {
  it("preserves the owning batch's t·km and the later batch's counted-on link after the facility archive", async () => {
    await withLineageFixture(async fixture => {
      await expect(db.transaction(async tx => {
        const org = { organizationId: TEST_ORG_ID };
        const earlierDate = "2026-06-13";
        const laterDate = "2026-06-14";
        const earlierEnd = new Date(`${earlierDate}T12:00:00Z`);
        const laterEnd = new Date(`${laterDate}T12:00:00Z`);
        await tx.update(creditBatches).set({ endDate: earlierDate })
          .where(and(eq(creditBatches.organizationId, TEST_ORG_ID), eq(creditBatches.id, fixture.batchId)));
        const [laterBatch] = await tx.insert(creditBatches).values({ ...org, facilityId: fixture.facilityId,
          code: `CB-LATER-${fixture.batchId}`, feedstockTypeId: fixture.feedstockTypeId, productionProcessId: fixture.productionProcessId,
          certifier: "isometric", startDate: laterDate, endDate: laterDate,
        }).returning({ id: creditBatches.id });
        const [earlierRun] = await tx.update(productionRuns).set({ status: "complete", outputPostedAt: earlierEnd, endTime: earlierEnd,
          feedstockWetMassKg: DRAW_KG, feedstockMassDryKg: DRAW_DRY_KG })
          .where(and(eq(productionRuns.organizationId, TEST_ORG_ID), eq(productionRuns.id, fixture.productionRunId))).returning();
        const [laterRun] = await tx.insert(productionRuns).values({ ...earlierRun, id: undefined, stockPostingSequence: undefined,
          code: `PR-LATER-${fixture.productionRunId}`, startTime: new Date(`${laterDate}T08:00:00Z`), endTime: laterEnd, outputPostedAt: laterEnd,
          feedstockWetMassKg: LATER_DRAW_KG, feedstockMassDryKg: LATER_DRAW_DRY_KG,
        }).returning({ id: productionRuns.id });
        await tx.insert(creditBatchProductionRuns).values({ ...org, creditBatchId: laterBatch.id, productionRunId: laterRun.id });
        await tx.update(productionRunFeedstocks).set({ wetMassUsedKg: DRAW_KG })
          .where(and(eq(productionRunFeedstocks.organizationId, TEST_ORG_ID), eq(productionRunFeedstocks.productionRunId, fixture.productionRunId)));
        await tx.update(productionRunFeedstockDraws).set({ wetMassKg: DRAW_KG })
          .where(and(eq(productionRunFeedstockDraws.organizationId, TEST_ORG_ID), eq(productionRunFeedstockDraws.productionRunId, fixture.productionRunId)));
        await tx.insert(productionRunFeedstocks).values({ ...org, productionRunId: laterRun.id,
          feedstockId: fixture.feedstockId, wetMassUsedKg: LATER_DRAW_KG });
        await tx.insert(productionRunFeedstockDraws).values({ ...org, productionRunId: laterRun.id,
          storageLocationId: fixture.feedstockBinId, wetMassKg: LATER_DRAW_KG });
        await tx.insert(transportLegs).values({ ...org, entityType: "feedstock", entityId: fixture.feedstockId,
          distanceKm: DISTANCE_KM, loadMassKg: DRAW_KG + LATER_DRAW_KG, transportMethodType: "road" });

        const read = async () => {
          const allocation = await getEmissionAllocation(ctx, { creditBatchId: fixture.batchId }, tx);
          const facts = await loadBatchesEmissionAutomaticFacts(ctx, [fixture.batchId, laterBatch.id], { useArchivedSubmission: true }, tx);
          const laterFacts = facts[laterBatch.id];
          return {
            allocation: feedstockTonneKm(allocation, fixture.batchId),
            lines: facts[fixture.batchId].automaticFigures["feedstock-transport"],
            laterLines: laterFacts.automaticFigures["feedstock-transport"],
            countedOn: laterFacts.feedstockTripsCountedOn?.map(({ feedstockId, creditBatchId }) => ({ feedstockId, creditBatchId })),
          };
        };
        const before = await read();
        expect(before).toEqual({
          allocation: SHARED_TRIP_TONNE_KM,
          lines: { magnitude: String(SHARED_TRIP_TONNE_KM), unit: "km * tonne" },
          laterLines: { magnitude: "0", unit: "km * tonne" },
          countedOn: [{ feedstockId: fixture.feedstockId, creditBatchId: fixture.batchId }],
        });

        // The same archived_at stamp archiveFacility cascades to every facility-scoped row.
        const archivedAt = new Date();
        const site = (table: typeof productionRuns | typeof creditBatches | typeof feedstocks) =>
          and(eq(table.organizationId, TEST_ORG_ID), eq(table.facilityId, fixture.facilityId));
        await tx.update(facilities).set({ archivedAt }).where(and(eq(facilities.organizationId, TEST_ORG_ID), eq(facilities.id, fixture.facilityId)));
        await tx.update(productionRuns).set({ archivedAt }).where(site(productionRuns));
        await tx.update(creditBatches).set({ archivedAt }).where(site(creditBatches));
        await tx.update(feedstocks).set({ archivedAt }).where(site(feedstocks));

        expect(await read()).toEqual(before);
        throw ROLLBACK;
      })).rejects.toBe(ROLLBACK);
    }, "none");
  });

  it("allocates a shared trip to the later batch whose Removal sent it", async () => {
    await withLineageFixture(async fixture => {
      await expect(db.transaction(async tx => {
        const org = { organizationId: TEST_ORG_ID };
        const site = { ...org, facilityId: fixture.facilityId };
        const earlierDate = "2026-06-13";
        const laterDate = "2026-06-14";
        const earlierEnd = new Date(`${earlierDate}T12:00:00Z`);
        const laterEnd = new Date(`${laterDate}T12:00:00Z`);
        const submittedAt = new Date("2026-07-01");
        const archivedAt = new Date("2026-07-02");
        const [laterRemoval] = await insertRemovalFixture(tx, site);
        await tx.update(creditBatches).set({ archivedAt, endDate: earlierDate, productionEmissionsClaimedByRemovalId: fixture.removalId })
          .where(and(eq(creditBatches.organizationId, TEST_ORG_ID), eq(creditBatches.id, fixture.batchId)));
        const [laterBatch] = await tx.insert(creditBatches).values({ ...site, code: `CB-LATER-${fixture.batchId}`,
          feedstockTypeId: fixture.feedstockTypeId, productionProcessId: fixture.productionProcessId, certifier: "isometric",
          startDate: laterDate, endDate: laterDate, archivedAt, productionEmissionsClaimedByRemovalId: laterRemoval.id,
        }).returning({ id: creditBatches.id });
        const [earlierRun] = await tx.update(productionRuns).set({ archivedAt, status: "complete", endTime: earlierEnd, outputPostedAt: earlierEnd,
          feedstockWetMassKg: SHARED_DRAW_WET_KG, feedstockMassDryKg: SHARED_DRAW_DRY_KG })
          .where(and(eq(productionRuns.organizationId, TEST_ORG_ID), eq(productionRuns.id, fixture.productionRunId))).returning();
        const [laterRun] = await tx.insert(productionRuns).values({ ...earlierRun, id: undefined, stockPostingSequence: undefined,
          code: `PR-LATER-${fixture.productionRunId}`, startTime: new Date(`${laterDate}T08:00:00Z`), endTime: laterEnd, outputPostedAt: laterEnd,
        }).returning({ id: productionRuns.id });
        await tx.insert(creditBatchProductionRuns).values({ ...org, creditBatchId: laterBatch.id, productionRunId: laterRun.id });
        await tx.update(productionRunFeedstocks).set({ wetMassUsedKg: SHARED_DRAW_WET_KG })
          .where(and(eq(productionRunFeedstocks.organizationId, TEST_ORG_ID), eq(productionRunFeedstocks.productionRunId, earlierRun.id)));
        await tx.update(productionRunFeedstockDraws).set({ wetMassKg: SHARED_DRAW_WET_KG })
          .where(and(eq(productionRunFeedstockDraws.organizationId, TEST_ORG_ID), eq(productionRunFeedstockDraws.productionRunId, earlierRun.id)));
        await tx.insert(productionRunFeedstocks).values({ ...org, productionRunId: laterRun.id,
          feedstockId: fixture.feedstockId, wetMassUsedKg: SHARED_DRAW_WET_KG });
        await tx.insert(productionRunFeedstockDraws).values({ ...org, productionRunId: laterRun.id,
          storageLocationId: fixture.feedstockBinId, wetMassKg: SHARED_DRAW_WET_KG });
        await tx.insert(transportLegs).values({ ...org, entityType: "feedstock", entityId: fixture.feedstockId,
          distanceKm: DISTANCE_KM, loadMassKg: SHARED_DRAW_WET_KG + SHARED_DRAW_WET_KG, transportMethodType: "road" });
        const submission = { ...org, provider: "isometric", submissionType: "removal", localEntityType: "removal",
          status: "submitted", submittedAt } as const;
        await tx.insert(certificationSubmissions).values([
          { ...submission, localEntityId: fixture.removalId, externalId: `archive-trip-${fixture.removalId}`,
            payloadSnapshot: { transportFeedstockIds: [] } },
          { ...submission, localEntityId: laterRemoval.id, externalId: `archive-trip-${laterRemoval.id}`,
            payloadSnapshot: { transportFeedstockIds: [fixture.feedstockId] } },
        ]);
        await tx.update(facilities).set({ archivedAt }).where(and(eq(facilities.organizationId, TEST_ORG_ID), eq(facilities.id, fixture.facilityId)));
        await tx.update(feedstocks).set({ archivedAt }).where(and(eq(feedstocks.organizationId, TEST_ORG_ID), eq(feedstocks.id, fixture.feedstockId)));

        const allocation = await getEmissionAllocation(ctx, { creditBatchId: fixture.batchId }, tx);
        const trip = allocation.records.find(record => record.group === "feedstockTransport" && record.id === fixture.feedstockId);
        expect(trip?.parts.filter(part => part.fraction > 0)).toMatchObject([{ key: laterBatch.id, fraction: 1 }]);
        expect(trip?.feedstock?.firstRun?.id).toBe(laterRun.id);
        const tonneKm = feedstockTonneKm(allocation, laterBatch.id);
        expect(tonneKm).toBe(SHARED_TRIP_TONNE_KM);
        const facts = (await loadBatchesEmissionAutomaticFacts(ctx, [laterBatch.id], { useArchivedSubmission: true }, tx))[laterBatch.id];
        expect(facts.automaticFigures["feedstock-transport"]).toEqual({ magnitude: String(tonneKm), unit: "km * tonne" });
        throw ROLLBACK;
      })).rejects.toBe(ROLLBACK);
    }, "none");
  });

  it("omits the counted-on link when the archived owner's Removal omitted the shared trip", async () => {
    await withLineageFixture(async fixture => {
      await expect(db.transaction(async tx => {
        const org = { organizationId: TEST_ORG_ID };
        const site = { ...org, facilityId: fixture.facilityId };
        const earlierDate = "2026-06-13";
        const laterDate = "2026-06-14";
        const earlierEnd = new Date(`${earlierDate}T12:00:00Z`);
        const laterEnd = new Date(`${laterDate}T12:00:00Z`);
        const submittedAt = new Date("2026-07-01");
        const archivedAt = new Date("2026-07-02");
        await tx.update(creditBatches).set({ archivedAt, endDate: earlierDate, productionEmissionsClaimedByRemovalId: fixture.removalId })
          .where(and(eq(creditBatches.organizationId, TEST_ORG_ID), eq(creditBatches.id, fixture.batchId)));
        const [laterBatch] = await tx.insert(creditBatches).values({ ...site, code: `CB-LATER-${fixture.batchId}`,
          feedstockTypeId: fixture.feedstockTypeId, productionProcessId: fixture.productionProcessId, certifier: "isometric",
          startDate: laterDate, endDate: laterDate, archivedAt,
        }).returning({ id: creditBatches.id });
        const [earlierRun] = await tx.update(productionRuns).set({ archivedAt, status: "complete", endTime: earlierEnd, outputPostedAt: earlierEnd,
          feedstockWetMassKg: SHARED_DRAW_WET_KG, feedstockMassDryKg: SHARED_DRAW_DRY_KG })
          .where(and(eq(productionRuns.organizationId, TEST_ORG_ID), eq(productionRuns.id, fixture.productionRunId))).returning();
        const [laterRun] = await tx.insert(productionRuns).values({ ...earlierRun, id: undefined, stockPostingSequence: undefined,
          code: `PR-LATER-${fixture.productionRunId}`, startTime: new Date(`${laterDate}T08:00:00Z`), endTime: laterEnd, outputPostedAt: laterEnd,
        }).returning({ id: productionRuns.id });
        await tx.insert(creditBatchProductionRuns).values({ ...org, creditBatchId: laterBatch.id, productionRunId: laterRun.id });
        await tx.update(productionRunFeedstocks).set({ wetMassUsedKg: SHARED_DRAW_WET_KG })
          .where(and(eq(productionRunFeedstocks.organizationId, TEST_ORG_ID), eq(productionRunFeedstocks.productionRunId, earlierRun.id)));
        await tx.update(productionRunFeedstockDraws).set({ wetMassKg: SHARED_DRAW_WET_KG })
          .where(and(eq(productionRunFeedstockDraws.organizationId, TEST_ORG_ID), eq(productionRunFeedstockDraws.productionRunId, earlierRun.id)));
        await tx.insert(productionRunFeedstocks).values({ ...org, productionRunId: laterRun.id,
          feedstockId: fixture.feedstockId, wetMassUsedKg: SHARED_DRAW_WET_KG });
        await tx.insert(productionRunFeedstockDraws).values({ ...org, productionRunId: laterRun.id,
          storageLocationId: fixture.feedstockBinId, wetMassKg: SHARED_DRAW_WET_KG });
        await tx.insert(transportLegs).values({ ...org, entityType: "feedstock", entityId: fixture.feedstockId,
          distanceKm: DISTANCE_KM, loadMassKg: SHARED_DRAW_WET_KG + SHARED_DRAW_WET_KG, transportMethodType: "road" });
        await tx.insert(certificationSubmissions).values({
          ...org, provider: "isometric", submissionType: "removal", localEntityType: "removal", localEntityId: fixture.removalId,
          externalId: `archive-trip-${fixture.removalId}`, status: "submitted", submittedAt, payloadSnapshot: { transportFeedstockIds: [] },
        });
        await tx.update(facilities).set({ archivedAt }).where(and(eq(facilities.organizationId, TEST_ORG_ID), eq(facilities.id, fixture.facilityId)));
        await tx.update(feedstocks).set({ archivedAt }).where(and(eq(feedstocks.organizationId, TEST_ORG_ID), eq(feedstocks.id, fixture.feedstockId)));

        const options = { useArchivedSubmission: true };
        const laterFacts = await loadBatchesEmissionAutomaticFacts(ctx, [laterBatch.id], options, tx);
        expect(laterFacts[laterBatch.id].feedstockTripsCountedOn).toEqual([]);
        const earlierFacts = await loadBatchesEmissionAutomaticFacts(ctx, [fixture.batchId], options, tx);
        expect(earlierFacts[fixture.batchId].automaticFigures["feedstock-transport"]).toEqual({ magnitude: "0", unit: "km * tonne" });
        const allocation = await getEmissionAllocation(ctx, { creditBatchId: fixture.batchId }, tx);
        const trip = allocation.records.find(record => record.group === "feedstockTransport" && record.id === fixture.feedstockId);
        expect(trip?.parts.filter(part => part.fraction > 0)).toMatchObject([{ key: NOT_YET, fraction: 1 }]);
        throw ROLLBACK;
      })).rejects.toBe(ROLLBACK);
    }, "none");
  });
});
