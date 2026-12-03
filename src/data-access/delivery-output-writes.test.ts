import type { DbTransaction } from "@/db";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DomainError } from "@/lib/domain-errors";
import { SafeError } from "@/lib/errors";

const mocks = vi.hoisted(() => ({ set: vi.fn(), posting: vi.fn(), post: vi.fn(), select: vi.fn(), sync: vi.fn(), transaction: vi.fn(), replay: vi.fn(), lineage: vi.fn(), projection: vi.fn() }));
// Every I/O seam is mocked; this suite never opens a database connection.
vi.mock("@/db", () => ({ db: { transaction: mocks.transaction } }));
vi.mock("./output-stock-post", () => ({ withOutputStockPostingInTransaction: mocks.posting, findPostedOutputRequest: mocks.replay, OUTPUT_STOCK_FUTURE_TIME_MESSAGE: "Date and time cannot be in the future." }));
vi.mock("./utils", () => ({ requireOrgScope: vi.fn(), assertSameOrg: vi.fn() }));
vi.mock("./certification-lineage-guards", () => ({ certifiedLineageMutationRefusal: mocks.lineage, lockCertifiedLineageArtifacts: vi.fn(), assertLockedLineagesAllowMutation: vi.fn() }));
vi.mock("./bin-movement-requests", () => ({ lockMovementRequest: vi.fn() }));
vi.mock("./delivery-order-balance", () => ({ lockDeliveryOrderAndAssertBalance: vi.fn() }));
vi.mock("./lock-bin-stocks", () => ({ lockBinStock: vi.fn() }));
vi.mock("./output-stock", () => ({ getOutputStockAllocationProjection: mocks.projection }));
vi.mock("./delivery-distance-snapshot", () => ({ deliveryDistanceSnapshot: vi.fn().mockResolvedValue({ recordedDistanceKm: null, recordedDistanceSource: null }) }));
vi.mock("./transport-legs", () => ({ lockBiocharTransportRouteTopology: vi.fn(), syncBiocharProductTransportLegs: mocks.sync }));

vi.mock("./record-lock-dependents", () => ({ readRecordDependents: vi.fn(async () => []) }));
vi.mock("./facility-reference-guards", () => ({ lockActiveFacilityReference: vi.fn() }));

import { createDeliveryInTransaction, updateDeliveryInTransaction } from "./delivery-output-writes";

const ID = "00000000-0000-4000-8000-000000000001";
const PRODUCT_VERSION = 2;
const ctx = { organizationId: "org", userId: "operator", orgRole: "admin" as const, isPlatformAdmin: false };
const input = {
  code: "DL-001", orderId: ID, facilityId: ID, storageLocationId: ID,
  deliveryDate: new Date("2026-09-14T12:00:00.000Z"), deliveredWetMassKg: 100,
  moistureContentPercent: 10, basisFingerprint: "basis", idempotencyKey: "request",
};
const delivery = { vehicleId: ID, id: ID, code: input.code, massDryKg: 90 };
const savedProducts = [{ id: "product", version: PRODUCT_VERSION }];

beforeEach(() => {
  vi.resetAllMocks();
  mocks.projection.mockResolvedValue([]);
  mocks.post.mockResolvedValue({ preview: { removedDryKg: 90, allocations: [{ layerId: "product" }] }, moisturePercent: 10, savedProducts, movement: { id: "movement" } });
});

function transaction(rows: object[][]) {
  mocks.select.mockImplementation(() => {
    const result = rows.shift();
    const query = {
      from: () => query, where: () => query, for: async () => result,
      then: (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve),
    };
    return query;
  });
  mocks.set.mockImplementation(() => ({ where: () => ({ returning: async () => [delivery] }) }));
  const tx = {
    transaction: async (fn: (tx: unknown) => unknown) => fn(tx),
    select: mocks.select,
    insert: () => ({ values: () => ({ returning: async () => [delivery] }) }),
    update: () => ({ set: mocks.set }),
  };
  mocks.transaction.mockImplementation(fn => fn(tx));
  return tx;
}

it("types the update lineage guard's safe refusal at deliveryId without losing its message", async () => {
  const message = "Delivery DL-001 is locked by a certification submission.";
  mocks.lineage.mockRejectedValue(new SafeError(message));
  const tx = transaction([[{ id: ID }], [{ ...delivery, facilityId: ID, storageLocationId: ID }]]);
  const update = updateDeliveryInTransaction(ctx, tx as unknown as DbTransaction, ID, { vehicleId: ID, expectedVersion: 1, code: "DL-EDIT" });
  await expect(update).rejects.toBeInstanceOf(DomainError);
  await expect(update).rejects.toMatchObject({ code: "certification_locked", message, issues: ["deliveryId", "code"].map(field => ({ path: [field], code: "certification_locked", message })) });
  expect(mocks.select).toHaveBeenCalledTimes(2);
  expect(mocks.sync).not.toHaveBeenCalled();
});

it.each([undefined, null, {}])("does not flag unchanged code when the movement snapshot is %j", async inputSnapshot => {
  const message = "Delivery DL-001 is locked by a certification submission.";
  mocks.lineage.mockRejectedValue(new SafeError(message));
  mocks.projection.mockResolvedValue([{ movement: { id: "movement", outputKind: "delivery", correctsMovementId: null, postingSequence: 1, inputSnapshot } }]);
  const tx = transaction([[{ id: ID }], [{ ...delivery, facilityId: ID, storageLocationId: ID }]]);
  const update = updateDeliveryInTransaction(ctx, tx as unknown as DbTransaction, ID, { vehicleId: ID, expectedVersion: 1, code: delivery.code });
  await expect(update).rejects.toBeInstanceOf(DomainError);
  await expect(update).rejects.toMatchObject({ code: "certification_locked", message });
  await expect(update.catch(error => error.issues)).resolves.toEqual([
    { path: ["deliveryId"], code: "certification_locked", message },
  ]);
  expect(mocks.sync).not.toHaveBeenCalled();
});

it.each(["unclaimed", "claimed", "reserved", "expired", "already assigned", "other field"] as const)(
  "checks first vehicle assignment on a sent delivery under the row lock (%s)", async scenario => {
    mocks.lineage.mockResolvedValue(new DomainError("certification_locked", "Delivery was sent."));
    const row = { ...delivery, vehicleId: scenario === "already assigned" ? "other" : null, version: 1,
      transportClaimedByRemovalId: scenario === "claimed" ? "sent" : null,
      transportReservedBySubmissionId: ["reserved", "expired"].includes(scenario) ? "attempt" : null };
    const reservation = { provider: "isometric", localEntityType: "removal", submissionType: "removal",
      status: "draft", lockedAt: scenario === "expired" ? new Date(0) : new Date(), metadata: {} };
    const tx = transaction([[{ id: ID }], [row], [row], [reservation]]);
    const update = updateDeliveryInTransaction(ctx, tx as unknown as DbTransaction, ID, {
      vehicleId: ID, expectedVersion: row.version, code: scenario === "other field" ? "DL-OTHER" : row.code,
    });
    if (scenario === "unclaimed" || scenario === "expired") {
      await expect(update).resolves.toMatchObject({ vehicleId: ID });
      expect(Object.keys(mocks.set.mock.calls[0][0]).sort()).toEqual(["updatedAt", "vehicleId", "version"]);
    } else {
      await expect(update).rejects.toMatchObject({ code: "certification_locked" });
      expect(mocks.set).not.toHaveBeenCalled();
    }
  },
);

describe("delivery creation saved product rows", () => {
  it("returns the stock posting's bumped rows with the saved delivery without extra reads", async () => {
    const tx = transaction([[{ id: ID, facilityId: ID }], [{ id: ID, timezone: "UTC" }], [{ id: ID }], [{ id: ID }], [{ timezone: "UTC" }], [{ id: ID, facilityId: ID, formulationId: "recipe" }], [{ id: ID, facilityId: ID, type: "product_bin", formulationId: "recipe" }], []]);
    mocks.posting.mockImplementation((_ctx, _tx, posting) => posting.write(tx, mocks.post));
    expect((await createDeliveryInTransaction(ctx, tx as unknown as DbTransaction, { vehicleId: ID, code: input.code, orderId: ID, storageLocationId: ID, idempotencyKey: input.idempotencyKey, basisFingerprint: input.basisFingerprint, deliveredWetMassKg: input.deliveredWetMassKg, deliveredAt: input.deliveryDate, moisturePercent: input.moistureContentPercent })).delivery).toEqual({ ...delivery, savedProducts });
    expect(mocks.post).toHaveBeenCalledWith({ deliveryId: delivery.id });
    const posting = mocks.posting.mock.calls[0][2];
    expect(posting.input.reason).toBe("Delivery DL-001");
    expect(posting.payload).not.toHaveProperty("code");
    expect(posting.payload).not.toHaveProperty("reason");
    expect(mocks.select).toHaveBeenCalledTimes(8);
    expect(mocks.sync).toHaveBeenCalledWith(ctx, tx, [savedProducts[0].id]);
  });

  it("returns no saved product rows on replay and does not post stock again", async () => {
    const tx = transaction([[delivery], []]);
    mocks.replay.mockResolvedValue({ id: "movement", inputSnapshot: { deliveryId: delivery.id } });
    expect((await createDeliveryInTransaction(ctx, tx as unknown as DbTransaction, { vehicleId: ID, code: input.code, orderId: ID, storageLocationId: ID, idempotencyKey: input.idempotencyKey, basisFingerprint: input.basisFingerprint, deliveredWetMassKg: input.deliveredWetMassKg, deliveredAt: input.deliveryDate, moisturePercent: input.moistureContentPercent })).delivery).toEqual({ ...delivery, savedProducts: [] });
    expect(mocks.select).toHaveBeenCalledTimes(2);
    expect(mocks.post).not.toHaveBeenCalled();
  });
});
