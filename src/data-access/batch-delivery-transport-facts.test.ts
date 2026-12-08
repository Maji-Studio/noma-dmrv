import { expect, it, vi } from "vitest";
import { makeTestOrgContext } from "../../tests/helpers/test-org";
import { getDeliveryAllocationProvenance } from "./delivery-allocation-provenance";
import { loadBatchDeliveryTransportFacts, loadDeliveryBatchMemberships } from "./batch-delivery-transport-facts";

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

it("refuses an incomplete delivery read before building batch figures", async () => {
  vi.mocked(getDeliveryAllocationProvenance).mockResolvedValue([]);
  const query = { from: () => query, innerJoin: () => query, leftJoin: () => query, where: () => query,
    orderBy: async () => [{ delivery: { id: "visible" } }] };
  const reader = { select: () => query } as unknown as Parameters<typeof loadBatchDeliveryTransportFacts>[2];
  await expect(loadBatchDeliveryTransportFacts(makeTestOrgContext(), ["visible", "visible", "missing"], reader))
    .rejects.toThrow("A Removal delivery could not be loaded.");
});
