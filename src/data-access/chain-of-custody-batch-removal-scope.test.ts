import { beforeEach, expect, it, vi } from "vitest";
import { facilities } from "@/db/schema";
import { getCreditBatchChainFn } from "@/fn/chain-of-custody";
import type { OrgContext } from "@/lib/auth/server";
import { getCreditBatchesByRemovalId } from "./certifier-removals";
import { loadCreditBatchRollups } from "./credit-batch-accounting";
import { loadRemovalRecords } from "./removal-records";
import { makeTestOrgContext } from "../../tests/helpers/test-org";

const mocks = vi.hoisted(() => ({ select: vi.fn() }));
vi.mock("@/db", () => ({ db: { select: mocks.select } }));
vi.mock("@/fn/with-action", () => ({
  withAction: async (fn: (context: OrgContext) => Promise<unknown>) => ({
    success: true,
    data: await fn(ctx),
  }),
}));
vi.mock("./certifier-removals", () => ({ getCreditBatchesByRemovalId: vi.fn() }));
vi.mock("./chain-of-custody-trail", () => ({ getApplicationTrailEvidence: vi.fn() }));
vi.mock("./credit-batch-accounting", () => ({ loadCreditBatchRollups: vi.fn() }));

const ctx = makeTestOrgContext();
const facility = { id: "f1", code: "F1", name: "Test facility", timezone: "Africa/Dar_es_Salaam" };
const batch = {
  id: "00000000-0000-4000-8000-000000000001",
  code: "CB-1",
  startDate: "2026-01-01",
  endDate: "2026-03-31",
  facilityId: facility.id,
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.select.mockReturnValue({
    from: (table: unknown) => ({
      where: () => ({ limit: async () => [table === facilities ? facility : batch] }),
    }),
  });
  vi.mocked(getCreditBatchesByRemovalId).mockResolvedValue([batch] as never);
  vi.mocked(loadCreditBatchRollups).mockResolvedValue({
    [batch.id]: { lineageFacts: { runs: [], applications: [], applicationIds: [], productionRunIds: [], appliedWeightTons: 0 } },
  } as never);
});

it("reads Removal records using the Removal's batch slice without storage bins", async () => {
  await expect(loadRemovalRecords(ctx, "rem-a")).resolves.toMatchObject([{ creditBatchId: batch.id }]);
  expect(loadCreditBatchRollups).toHaveBeenCalledExactlyOnceWith(ctx, [batch.id], {
    includeRunForwards: true,
    includeStorageBins: false,
    removalId: "rem-a",
  });
});

it("requests storage bins for the Traceability batch action", async () => {
  await expect(getCreditBatchChainFn(batch.id)).resolves.toMatchObject({
    success: true,
    data: { batch: { id: batch.id } },
  });
  expect(loadCreditBatchRollups).toHaveBeenCalledExactlyOnceWith(ctx, [batch.id], {
    includeRunForwards: true,
    includeStorageBins: true,
    removalId: undefined,
  });
});
