import { expect, it, vi } from "vitest";
import { makeTestOrgContext } from "../../tests/helpers/test-org";
import { getDeliveryAllocationProvenance } from "./delivery-allocation-provenance";
import { loadDeliveryBatchMemberships } from "./batch-delivery-carriers";

vi.mock("./delivery-allocation-provenance", () => ({ getDeliveryAllocationProvenance: vi.fn() }));

it("keeps only batches with positive wet or dry mass on each delivery", async () => {
  const shares = [
    { productionRunId: "zero", wetMassKg: 0, dryMassKg: 0 },
    { productionRunId: "wet", wetMassKg: 1, dryMassKg: 0 },
    { productionRunId: "dry", wetMassKg: 0, dryMassKg: 1 },
  ];
  vi.mocked(getDeliveryAllocationProvenance).mockResolvedValue(shares.map(share => ({
    ...share, deliveryLineId: "line", deliveryId: "trip", biocharProductId: "product",
  })));
  const query = { from: () => query, where: async () => shares.map(({ productionRunId }) => ({
    runId: productionRunId, batchId: productionRunId + "-batch",
  })) };
  const reader = { select: () => query } as unknown as Parameters<typeof loadDeliveryBatchMemberships>[2];
  const loaded = await loadDeliveryBatchMemberships(makeTestOrgContext(), ["trip"], reader);
  expect(loaded.get("trip")).toEqual(new Set(["wet-batch", "dry-batch"]));
});
