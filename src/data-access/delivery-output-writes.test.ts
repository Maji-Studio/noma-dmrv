import { deliveryLines } from "@/db/schema";
import type { DbTransaction } from "@/db";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DomainError } from "@/lib/domain-errors";
import { SafeError } from "@/lib/errors";

const mocks = vi.hoisted(() => ({ set: vi.fn(), posting: vi.fn(), post: vi.fn(), select: vi.fn(), sync: vi.fn(), transaction: vi.fn(), replay: vi.fn(), lineage: vi.fn(), lockArtifacts: vi.fn(), holders: vi.fn(), projection: vi.fn(), assertLineages: vi.fn() }));
// Every I/O seam is mocked; this suite never opens a database connection.
vi.mock("@/db", () => ({ db: { transaction: mocks.transaction } }));
vi.mock("./output-stock-post", () => ({ withOutputStockPostingInTransaction: mocks.posting, findPostedOutputRequest: mocks.replay, OUTPUT_REQUEST_CONFLICT_MESSAGE: "This request key was already used with different values.", OUTPUT_STOCK_FUTURE_TIME_MESSAGE: "Date and time cannot be in the future." }));
vi.mock("./utils", () => ({ requireOrgScope: vi.fn(), assertSameOrg: vi.fn() }));
vi.mock("./certification-lineage-guards", () => ({ certifiedLineageMutationRefusal: mocks.lineage, lockCertifiedLineageArtifacts: mocks.lockArtifacts, assertLockedLineagesAllowMutation: mocks.assertLineages }));
vi.mock("./bin-movement-requests", async importOriginal => ({ ...await importOriginal<typeof import("./bin-movement-requests")>(), lockMovementRequest: vi.fn() }));
vi.mock("./delivery-order-balance", () => ({ lockDeliveryOrderAndAssertBalance: vi.fn() }));
vi.mock("./output-stock-operations", () => ({ prepareOutputStock: vi.fn(async () => ({ bin: { id: ID }, preview: { basisFingerprint: "basis" } })) }));
vi.mock("./lock-bin-stocks", () => ({ lockBinStocks: vi.fn() }));
vi.mock("./output-stock", () => ({ getOutputStockAllocationProjection: mocks.projection }));
vi.mock("./delivery-distance-snapshot", () => ({ deliveryDistanceSnapshot: vi.fn().mockResolvedValue({ recordedDistanceKm: null, recordedDistanceSource: null }) }));
vi.mock("./transport-legs", () => ({ lockBiocharTransportRouteTopology: vi.fn(), syncBiocharProductTransportLegs: mocks.sync }));

vi.mock("./record-lock-dependents", () => ({ readDeliveryApplicationHolders: mocks.holders }));
vi.mock("./facility-reference-guards", () => ({ lockActiveFacilityReference: vi.fn() }));

import { createDeliveryInTransaction, updateDeliveryInTransaction } from "./delivery-output-writes";

const ID = "00000000-0000-4000-8000-000000000001";
const PRODUCT_VERSION = 2;
const ctx = { organizationId: "org", userId: "operator", orgRole: "admin" as const, isPlatformAdmin: false };
const input = { code: "DL-001", facilityId: ID, deliveryDate: new Date("2026-09-14T12:00:00.000Z"), basisFingerprint: "basis", idempotencyKey: "request", customerLocationId: ID, lines: [{ orderId: ID, storageLocationId: ID, deliveredWetMassKg: 100, moisturePercent: 10 }] };
const delivery = { vehicleId: ID, id: ID, code: input.code, facilityId: ID, version: 1, deliveryDate: input.deliveryDate, customerLocationId: ID };
const savedLine = { id: "line", orderId: ID, storageLocationId: ID, massDryKg: 90, deliveredWetMassKg: 100, moistureContentPercent: 10 };
const savedProducts = [{ id: "product", version: PRODUCT_VERSION }];

beforeEach(() => {
  vi.resetAllMocks();
  mocks.lockArtifacts.mockResolvedValue(new Set(["locked"]));
  mocks.holders.mockResolvedValue([]);
  mocks.projection.mockResolvedValue([]);
  mocks.post.mockResolvedValue({ preview: { removedDryKg: 90, allocations: [{ layerId: "product" }] }, moisturePercent: 10, savedProducts, movement: { id: "movement" } });
});

function transaction(rows: object[][]) {
  mocks.select.mockImplementation(() => {
    const result = rows.shift();
    const query = {
      innerJoin: () => query, orderBy: () => query, from: () => query, where: () => query, for: async () => result,
      then: (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve),
    };
    return query;
  });
  mocks.set.mockImplementation(() => ({ where: () => ({ returning: async () => [delivery] }) }));
  const tx = {
    transaction: async (fn: (tx: unknown) => unknown) => fn(tx),
    select: mocks.select,
    insert: (table: unknown) => ({ values: () => ({ returning: async () => table === deliveryLines ? [savedLine] : [delivery] }) }),
    update: () => ({ set: mocks.set }),
  };
  mocks.transaction.mockImplementation(fn => fn(tx));
  return tx;
}

it("types the update lineage guard's safe refusal at deliveryId without losing its message", async () => {
  const message = "Delivery DL-001 is locked by a certification submission.";
  const keys = new Set(["original-artifact"]);
  mocks.lockArtifacts.mockResolvedValue(keys);
  mocks.lineage.mockRejectedValue(new SafeError(message));
  const tx = transaction([[{ id: ID }], [delivery], [savedLine], [delivery]]);
  const update = updateDeliveryInTransaction(ctx, tx as unknown as DbTransaction, ID, { vehicleId: ID, expectedVersion: 1, code: "DL-EDIT" });
  await expect(update).rejects.toBeInstanceOf(DomainError);
  await expect(update).rejects.toMatchObject({ code: "certification_locked", message, issues: ["deliveryId", "code"].map(field => ({ path: [field], code: "certification_locked", message })) });
  expect(mocks.lineage).toHaveBeenCalledWith(ctx, tx, keys, { target: { entityType: "delivery", entityId: ID }, mutation: "update" });
  expect(mocks.select).toHaveBeenCalledTimes(4);
  expect(mocks.sync).not.toHaveBeenCalled();
});

it("refuses a held line's mass change with the same message as a date change", async () => {
  const line = { ...savedLine, id: ID, position: 0 };
  const secondId = "00000000-0000-4000-8000-000000000002";
  const otherLine = { ...line, id: secondId, orderId: secondId, position: 1 };
  mocks.holders.mockResolvedValue([{ deliveryId: ID, lineId: otherLine.id, id: "application", label: "AP-001" }]);
  const changes = { expectedVersion: delivery.version };
  const update = (patch: Parameters<typeof updateDeliveryInTransaction>[3]) => {
    const trip = { ...delivery, status: "delivered" };
    const tx = transaction([[trip], [line, otherLine], [], [trip]]);
    return updateDeliveryInTransaction(ctx, tx as unknown as DbTransaction, ID, patch);
  };
  const date = update({ ...changes, deliveryDate: new Date("2026-09-13") });
  await expect(date).rejects.toMatchObject({ code: "certification_locked", issues: [{ path: ["deliveryDate"] }] });
  const message = await date.catch(error => error.message);
  const lines = [
    { ...input.lines[0], id: line.id },
    { ...input.lines[0], id: otherLine.id, orderId: otherLine.id, deliveredWetMassKg: 90 },
  ];
  await expect(update({ ...changes, lines })).rejects.toMatchObject({
    code: "certification_locked", message, issues: [{ path: ["lines", 1, "deliveredWetMassKg"] }],
  });
  expect(mocks.set).not.toHaveBeenCalled();
});

it("names both edited orders when their bin also supplies an applied order", async () => {
  const lines = [ID, "00000000-0000-4000-8000-000000000002", "00000000-0000-4000-8000-000000000003"]
    .map((id, position) => ({ ...savedLine, id, orderId: id, position }));
  mocks.projection.mockResolvedValue(lines.map(line => ({
    allocation: { deliveryLineId: line.id, movementId: line.id },
    movement: { id: line.id, outputKind: "delivery", postingSequence: 1 },
  })));
  const applied = { id: lines[1].id, orderCode: "OR-032", binCode: "B-04", applicationCode: "AP-001" };
  const tx = transaction([[delivery], lines, [], [delivery], [], [applied], [{ code: "OR-031" }, { code: "OR-033" }]]);
  await expect(updateDeliveryInTransaction(ctx, tx as unknown as DbTransaction, ID, {
    expectedVersion: delivery.version,
    lines: lines.map(line => ({ ...input.lines[0], id: line.id, orderId: line.orderId,
      deliveredWetMassKg: line.id === applied.id ? line.deliveredWetMassKg : 90 })),
  })).rejects.toMatchObject({
    message: "Changing OR-031 and OR-033 re-draws bin B-04 in order. This bin also supplies OR-032. AP-001 uses OR-032. Delete it first or leave OR-031 and OR-033 unchanged.",
    code: "certification_locked", issues: [{ path: ["lines", 1], meta: { reason: "in_use" } }],
  });
});

it.each([undefined, null, {}])("does not flag unchanged code when the movement snapshot is %j", async inputSnapshot => {
  const message = "Delivery DL-001 is locked by a certification submission.";
  mocks.lineage.mockRejectedValue(new SafeError(message));
  mocks.projection.mockResolvedValue([{ allocation: { deliveryLineId: savedLine.id }, movement: { id: "movement", outputKind: "delivery", correctsMovementId: null, postingSequence: 1, inputSnapshot } }]);
  const tx = transaction([[{ id: ID }], [delivery], [savedLine], [delivery]]);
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
    const tx = transaction([[{ id: ID }], [row], [savedLine], [row], ...(row.transportReservedBySubmissionId ? [[reservation]] : []), [savedLine]]);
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
    const tx = transaction([[{ id: ID, facilityId: ID }], [{ id: ID, timezone: "UTC" }], [{ id: "product" }], [{ id: ID }], [{ id: ID, facilityId: ID, formulationId: "recipe", customerLocationId: ID }], [{ id: ID, facilityId: ID, type: "product_bin", formulationId: "recipe" }], [{ id: ID }], [], [savedLine]]);
    mocks.posting.mockImplementation((_ctx, _tx, posting) => posting.write(tx, mocks.post));
    expect((await createDeliveryInTransaction(ctx, tx as unknown as DbTransaction, { vehicleId: ID, code: input.code, idempotencyKey: input.idempotencyKey, basisFingerprint: input.basisFingerprint, deliveredAt: input.deliveryDate, customerLocationId: ID, lines: [{ orderId: ID, storageLocationId: ID, deliveredWetMassKg: input.lines[0].deliveredWetMassKg, moisturePercent: input.lines[0].moisturePercent }] })).delivery).toEqual({ ...delivery, lines: [savedLine], savedProducts });
    expect(mocks.post).toHaveBeenCalledWith({ deliveryId: delivery.id, deliveryLineId: savedLine.id, createdDelivery: delivery, lockedLineageKeys: new Set(["locked"]), recordedBasisFingerprint: "basis" });
    const posting = mocks.posting.mock.calls[0][2];
    expect(posting.input.reason).toBe("Delivery DL-001");
    expect(posting.payload).not.toHaveProperty("code");
    expect(posting.payload).not.toHaveProperty("reason");
    expect(mocks.select).toHaveBeenCalledTimes(9);
    expect(mocks.lockArtifacts).toHaveBeenCalledWith(ctx, tx, [{ entityType: "order", entityId: ID }, { entityType: "biocharProduct", entityId: "product" }]);
    expect(mocks.sync).toHaveBeenCalledWith(ctx, tx, [savedProducts[0].id]);
  });

  it("points a certified order refusal at the order field on the affected line", async () => {
    const order = { id: ID, facilityId: ID, formulationId: "recipe", customerLocationId: ID };
    const secondOrder = { ...order, id: "00000000-0000-4000-8000-000000000002" };
    const bin = { id: ID, facilityId: ID, type: "product_bin", formulationId: "recipe" };
    const tx = transaction([[order], [{ id: ID, timezone: "UTC" }], [{ id: "product" }], [{ id: ID }], [order, secondOrder], [bin]]);
    mocks.assertLineages.mockImplementation((_ctx, _tx, _keys, checks: { target: { entityId: string } }[]) => {
      if (checks.some(({ target }) => target.entityId === secondOrder.id)) throw new DomainError("certification_locked", "Order is locked.");
    });
    await expect(createDeliveryInTransaction(ctx, tx as unknown as DbTransaction, {
      code: input.code, idempotencyKey: input.idempotencyKey, vehicleId: ID, deliveredAt: input.deliveryDate,
      customerLocationId: ID, lines: [...input.lines, { ...input.lines[0], orderId: secondOrder.id }],
    })).rejects.toMatchObject({ code: "certification_locked", issues: [{ path: ["lines", 1, "orderId"] }] });
    expect(mocks.posting).not.toHaveBeenCalled();
  });

  it("identifies the line and source field when the posting engine refuses source selection", async () => {
    const order = { id: ID, facilityId: ID, formulationId: "recipe", customerLocationId: ID };
    const bin = { id: ID, facilityId: ID, type: "product_bin", formulationId: "recipe" };
    const tx = transaction([[order], [{ id: ID, timezone: "UTC" }], [{ id: "product" }], [{ id: ID }], [order], [bin], [{ id: ID }], [{ id: ID, storageLocationId: ID, placedAt: input.deliveryDate }]]);
    const message = "Only a split bin takes a sub-bin order.";
    mocks.posting.mockRejectedValue(new DomainError("validation_failed", message, {
      issues: [{ path: ["sources"], code: "validation_failed", message }],
    }));
    await expect(createDeliveryInTransaction(ctx, tx as unknown as DbTransaction, {
      code: input.code, idempotencyKey: input.idempotencyKey, vehicleId: ID, deliveredAt: input.deliveryDate,
      customerLocationId: ID, lines: [{ ...input.lines[0], sources: [{ layerId: ID, moisturePercent: 10 }] }],
    })).rejects.toMatchObject({ issues: [{ path: ["lines", 0, "sources"], message }] });
  });

  it("refuses a replay whose lines differ from the original request without posting again", async () => {
    // The request lookup compares the whole payload, so a changed line list is a key conflict.
    mocks.replay.mockRejectedValue(new DomainError("conflict", "This request key was already used with different values."));
    const tx = transaction([]);
    await expect(createDeliveryInTransaction(ctx, tx as unknown as DbTransaction, {
      vehicleId: ID, idempotencyKey: input.idempotencyKey, deliveredAt: input.deliveryDate, customerLocationId: ID,
      lines: [...input.lines, { ...input.lines[0], orderId: "00000000-0000-4000-8000-000000000002" }],
    })).rejects.toMatchObject({ code: "conflict", message: "This request key was already used with different values." });
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it("refuses replay when the line snapshot lacks its delivery header", async () => {
    mocks.replay.mockResolvedValue({ inputSnapshot: { deliveryId: delivery.id, deliveryLineId: savedLine.id } });
    const tx = transaction([]) as unknown as DbTransaction;
    await expect(createDeliveryInTransaction(ctx, tx, { vehicleId: ID, customerLocationId: ID, deliveredAt: input.deliveryDate,
      idempotencyKey: input.idempotencyKey, lines: input.lines })).rejects.toMatchObject({ code: "not_found" });
    expect(mocks.select).not.toHaveBeenCalled();
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it("returns no saved product rows on replay and does not post stock again", async () => {
    const tx = transaction([[]]);
    const header = { ...delivery, createdAt: input.deliveryDate, updatedAt: input.deliveryDate };
    const original = { ...savedLine, position: 0, version: 1, organizationId: ctx.organizationId, deliveryId: delivery.id,
      customerLocationId: ID, createdAt: input.deliveryDate, updatedAt: input.deliveryDate };
    mocks.replay.mockResolvedValue({ id: "movement", storageLocationId: ID, createdAt: input.deliveryDate,
      inputSnapshot: { createdDelivery: header, deliveryId: delivery.id, deliveryLineId: original.id, wetMassKg: 100, moisturePercent: 10,
        preview: { allocations: [], removedDryKg: 90 } } });
    expect((await createDeliveryInTransaction(ctx, tx as unknown as DbTransaction, { vehicleId: ID, code: input.code, idempotencyKey: input.idempotencyKey, basisFingerprint: input.basisFingerprint, deliveredAt: input.deliveryDate, customerLocationId: ID, lines: [{ orderId: ID, storageLocationId: ID, deliveredWetMassKg: input.lines[0].deliveredWetMassKg, moisturePercent: input.lines[0].moisturePercent }] })).delivery).toEqual({ ...header, lines: [original], savedProducts: [] });
    expect(mocks.select).toHaveBeenCalledTimes(1);
    expect(mocks.post).not.toHaveBeenCalled();
  });
});
