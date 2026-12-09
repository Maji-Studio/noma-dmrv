import { beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import {
  creditBatches, facilities, feedstocks, productionRunFeedstockDraws, productionRunFeedstocks, productionRuns, transportLegs,
} from "@/db/schema";
import { getEmissionAllocation } from "@/data-access/emission-allocation";
import { loadBatchesEmissionAutomaticFacts } from "@/data-access/batch-emission-automatic-figures";
import type { EmissionAllocation } from "@/types/emission-allocation";
import { withLineageFixture } from "./helpers/certification-lineage-fixture";
import { ensureTestOrg, makeTestOrgContext, TEST_ORG_ID } from "./helpers/test-org";

const DISTANCE_KM = 10;
const DRAW_KG = 600;
const EXPECTED_TONNE_KM = 6;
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
  it("shows the same t·km on the batch's Allocation and Emissions lines before and after the facility archive", async () => {
    await withLineageFixture(async fixture => {
      await expect(db.transaction(async tx => {
        const org = { organizationId: TEST_ORG_ID };
        const end = new Date("2026-06-13T12:00:00Z");
        await tx.update(productionRuns).set({ status: "complete", outputPostedAt: end, endTime: end })
          .where(and(eq(productionRuns.organizationId, TEST_ORG_ID), eq(productionRuns.id, fixture.productionRunId)));
        await tx.update(productionRunFeedstocks).set({ wetMassUsedKg: DRAW_KG })
          .where(and(eq(productionRunFeedstocks.organizationId, TEST_ORG_ID), eq(productionRunFeedstocks.productionRunId, fixture.productionRunId)));
        await tx.update(productionRunFeedstockDraws).set({ wetMassKg: DRAW_KG })
          .where(and(eq(productionRunFeedstockDraws.organizationId, TEST_ORG_ID), eq(productionRunFeedstockDraws.productionRunId, fixture.productionRunId)));
        await tx.insert(transportLegs).values({ ...org, entityType: "feedstock", entityId: fixture.feedstockId,
          distanceKm: DISTANCE_KM, loadMassKg: DRAW_KG, transportMethodType: "road" });

        const read = async () => ({
          allocation: feedstockTonneKm(await getEmissionAllocation(ctx, { creditBatchId: fixture.batchId }, tx), fixture.batchId),
          lines: Number((await loadBatchesEmissionAutomaticFacts(ctx, [fixture.batchId], { useArchivedSubmission: true }, tx))[fixture.batchId]
            .automaticFigures["feedstock-transport"]?.magnitude ?? 0),
        });
        const before = await read();
        expect(before).toEqual({ allocation: EXPECTED_TONNE_KM, lines: EXPECTED_TONNE_KM });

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
});
