import { afterEach, describe, expect, it, vi } from "vitest";
import type { DbTransaction } from "@/db";
import type { OrgContext } from "@/lib/auth/server";
import { createProductionRunInTransaction, updateProductionRunInTransaction } from "./mutations";

vi.mock("@/db", () => ({ db: {} }));
const ctx = { organizationId: "org", userId: "user", orgRole: "admin", isPlatformAdmin: false } satisfies OrgContext;
const BIN_ID = "11111111-1111-4111-8111-111111111111";
const START = new Date("2026-01-01T10:00:00Z");
const END = new Date("2026-01-01T11:00:00Z");
const NOW = new Date("2026-01-02T00:00:00Z");
const DRAW_KG = 100;
const OUTPUT_KG = 20;

function preflightTransaction(responses: unknown[][]) {
  const insert = vi.fn();
  const update = vi.fn();
  const tx = { insert, update, select: () => {
    const rows = responses.shift();
    return { from: () => ({ where: async () => rows }) };
  } } as unknown as DbTransaction;
  return { tx, insert, update };
}

it.each(["running", undefined] as const)("refuses a closed %s create before writing with an endTime pointer", async (status) => {
  const state = preflightTransaction([[{ id: "facility", archivedAt: null }], [{ id: "reactor", facilityId: "facility" }]]);
  await expect(createProductionRunInTransaction(ctx, state.tx, {
    code: "PR-26-001", facilityId: "facility", reactorId: "reactor", status, startTime: START, endTime: END,
  }, { now: NOW })).rejects.toMatchObject({ code: "validation_failed", issues: [
    { path: ["endTime"], message: "Choose Complete or clear the end time for a Running run." },
  ] });
  expect(state.insert).not.toHaveBeenCalled();
});

it("requires moisture on API-shaped terminal creation before writing", async () => {
  const state = preflightTransaction([[{ id: "facility", archivedAt: null }], [{ id: "reactor", facilityId: "facility" }]]);
  await expect(createProductionRunInTransaction(ctx, state.tx, {
    code: "PR-26-001", facilityId: "facility", reactorId: "reactor", status: "complete", startTime: START, endTime: END,
    feedstockDraws: [{ storageLocationId: BIN_ID, wetMassKg: DRAW_KG }],
    biocharOutputKg: OUTPUT_KG, biocharMoisturePercent: 0, biocharStorageLocationId: BIN_ID,
  }, { now: NOW })).rejects.toMatchObject({ code: "validation_failed", issues: [
    { path: ["feedstockMoisturePercent"], message: "Enter feedstock moisture." },
  ] });
  expect(state.insert).not.toHaveBeenCalled();
});

describe("merged terminal update prerequisites", () => {
  it.each(["complete", "failed"] as const)("refuses a metadata-only save on a %s run without an output bin", async (status) => {
    const state = preflightTransaction([[{ id: "run", facilityId: "facility", reactorId: "reactor", status,
      startTime: START, endTime: END, feedstockWetMassKg: DRAW_KG, feedstockMoisturePercent: 20,
      biocharOutputKg: OUTPUT_KG, biocharStorageLocationId: null, biocharMoisturePercent: 5 }], [{ storageLocationId: BIN_ID }]]);
    await expect(updateProductionRunInTransaction(ctx, state.tx, "run", {
      expectedVersion: 1, electricityKwh: 0,
    }, { now: NOW })).rejects.toMatchObject({ code: "validation_failed", issues: [{ path: ["biocharStorageLocationId"] }] });
    expect(state.update).not.toHaveBeenCalled();
  });

  it.each(["complete", "failed"] as const)("rejects missing draws and moisture on %s", async (status) => {
    const state = preflightTransaction([[{ id: "run", facilityId: "facility", reactorId: "reactor", status: "running",
      startTime: START, endTime: null, feedstockWetMassKg: null, feedstockMoisturePercent: null }], []]);
    await expect(updateProductionRunInTransaction(ctx, state.tx, "run", {
      expectedVersion: 1, status, endTime: END, biocharOutputKg: OUTPUT_KG,
    }, { now: NOW })).rejects.toMatchObject({ code: "validation_failed", issues: [
      { path: ["feedstockDraws"], message: "Add at least one feedstock source." },
      { path: ["feedstockMoisturePercent"], message: "Enter feedstock moisture." },
    ] });
    expect(state.update).not.toHaveBeenCalled();
  });

  it.each(["complete", "failed"] as const)("cannot clear the moisture of an existing %s run", async (status) => {
    const state = preflightTransaction([[{ id: "run", facilityId: "facility", reactorId: "reactor", status,
      startTime: START, endTime: END, feedstockWetMassKg: DRAW_KG, feedstockMoisturePercent: 20, biocharStorageLocationId: BIN_ID, biocharMoisturePercent: 0, biocharOutputKg: OUTPUT_KG }],
    [{ storageLocationId: BIN_ID }]]);
    await expect(updateProductionRunInTransaction(ctx, state.tx, "run", {
      expectedVersion: 1, feedstockMoisturePercent: null,
    }, { now: NOW })).rejects.toMatchObject({ code: "validation_failed", issues: [
      { path: ["feedstockMoisturePercent"], message: "Enter feedstock moisture." },
    ] });
    expect(state.update).not.toHaveBeenCalled();
  });
});

it("reports the missing source field even when terminal output exceeds an empty draw sum", async () => {
  const state = preflightTransaction([[{ id: "facility", archivedAt: null }], [{ id: "reactor", facilityId: "facility" }]]);
  await expect(createProductionRunInTransaction(ctx, state.tx, {
    code: "PR-26-001", facilityId: "facility", reactorId: "reactor", status: "complete", startTime: START, endTime: END,
    feedstockDraws: [], feedstockMoisturePercent: 20, biocharOutputKg: OUTPUT_KG, biocharMoisturePercent: 0, biocharStorageLocationId: BIN_ID,
  }, { now: NOW })).rejects.toMatchObject({ code: "validation_failed", issues: [
    { path: ["feedstockDraws"], message: "Add at least one feedstock source." },
  ] });
  expect(state.insert).not.toHaveBeenCalled();
});

it.each(["cancelled"] as const)("refuses API-shaped %s creation before writing with a status pointer", async (status) => {
  const state = preflightTransaction([[{ id: "facility", archivedAt: null }], [{ id: "reactor", facilityId: "facility" }]]);
  await expect(createProductionRunInTransaction(ctx, state.tx, {
    code: "PR-26-001", facilityId: "facility", reactorId: "reactor", status, startTime: START, endTime: END, cancellationReason: "Recorded in error",
    feedstockDraws: [{ storageLocationId: BIN_ID, wetMassKg: DRAW_KG }], feedstockMoisturePercent: 20,
  }, { now: NOW })).rejects.toMatchObject({ code: "validation_failed", issues: [{ path: ["status"] }] });
  expect(state.insert).not.toHaveBeenCalled();
});

it.each(["complete", "failed"] as const)("refuses output edits on %s without feedstock", async (status) => {
  const state = preflightTransaction([[{ id: "run", facilityId: "facility", reactorId: "reactor", status,
    startTime: START, endTime: END, feedstockWetMassKg: null, feedstockMoisturePercent: null }], []]);
  await expect(updateProductionRunInTransaction(ctx, state.tx, "run", {
    expectedVersion: 1, biocharOutputKg: OUTPUT_KG,
  }, { now: NOW })).rejects.toMatchObject({ code: "validation_failed", issues: [
    { path: ["feedstockDraws"] }, { path: ["feedstockMoisturePercent"] },
  ] });
  expect(state.update).not.toHaveBeenCalled();
});


it.each(["biocharStorageLocationId", "biocharMoisturePercent"] as const)("refuses complete creation without %s before writing", async (field) => {
  const state = preflightTransaction([[{ id: "facility", archivedAt: null }], [{ id: "reactor", facilityId: "facility" }]]);
  await expect(createProductionRunInTransaction(ctx, state.tx, {
    code: "PR-26-001", facilityId: "facility", reactorId: "reactor", status: "complete", startTime: START, endTime: END,
    feedstockDraws: [{ storageLocationId: BIN_ID, wetMassKg: DRAW_KG }], feedstockMoisturePercent: 20,
    biocharOutputKg: OUTPUT_KG, biocharMoisturePercent: 0, biocharStorageLocationId: BIN_ID, [field]: null,
  }, { now: NOW })).rejects.toMatchObject({ code: "validation_failed", issues: [{ path: [field] }] });
  expect(state.insert).not.toHaveBeenCalled();
});

const OUTPUT_PRIORITY_CASES = [
  { endTime: END, biocharOutputKg: null, message: "A complete run needs an output wet mass above zero." },
  { endTime: null, biocharOutputKg: OUTPUT_KG, message: "A complete run needs an end time" },
] as const;

it.each(OUTPUT_PRIORITY_CASES)("preserves create outcome priority: $message", async ({ endTime, biocharOutputKg, message }) => {
  const state = preflightTransaction([[{ id: "facility", archivedAt: null }], [{ id: "reactor", facilityId: "facility" }]]);
  await expect(createProductionRunInTransaction(ctx, state.tx, {
    code: "PR-26-001", facilityId: "facility", reactorId: "reactor", status: "complete", startTime: START, endTime,
    feedstockDraws: [{ storageLocationId: BIN_ID, wetMassKg: DRAW_KG }], feedstockMoisturePercent: 20,
    biocharOutputKg, biocharStorageLocationId: null, biocharMoisturePercent: null,
  }, { now: NOW })).rejects.toThrow(message);
  expect(state.insert).not.toHaveBeenCalled();
});

it.each(OUTPUT_PRIORITY_CASES)("preserves merged update outcome priority: $message", async ({ endTime, biocharOutputKg, message }) => {
  const state = preflightTransaction([[{
    id: "run", facilityId: "facility", reactorId: "reactor", status: "running", startTime: START, endTime: null,
    feedstockWetMassKg: DRAW_KG, feedstockMoisturePercent: 20,
    biocharOutputKg: null, biocharStorageLocationId: null, biocharMoisturePercent: null,
  }], [{ storageLocationId: BIN_ID }]]);
  await expect(updateProductionRunInTransaction(ctx, state.tx, "run", {
    expectedVersion: 1, status: "complete", endTime, biocharOutputKg,
  }, { now: NOW })).rejects.toThrow(message);
  expect(state.update).not.toHaveBeenCalled();
});

afterEach(() => vi.unstubAllEnvs());

it("refuses multi-bin create before any insert while off", async () => {
  vi.stubEnv("MULTI_BIN_RUNS_ENABLED", "false");
  const state = preflightTransaction([[{ id: "facility", archivedAt: null }], [{ id: "reactor", facilityId: "facility" }]]);
  await expect(createProductionRunInTransaction(ctx, state.tx, {
    code: "PR-26-001", facilityId: "facility", reactorId: "reactor", startTime: START, endTime: null,
    feedstockDraws: [{ storageLocationId: BIN_ID, wetMassKg: 1 }, { storageLocationId: "22222222-2222-4222-8222-222222222222", wetMassKg: 1 }],
  }, { now: NOW })).rejects.toMatchObject({ code: "validation_failed", issues: [{ path: ["feedstockDraws"] }] });
  expect(state.insert).not.toHaveBeenCalled();
});

it("refuses a multi-bin update that adds a bin before any write while off", async () => {
  vi.stubEnv("MULTI_BIN_RUNS_ENABLED", "false");
  const state = preflightTransaction([[{ id: "run", facilityId: "facility", startTime: START, endTime: null, status: "running" }], [{ storageLocationId: BIN_ID }]]);
  await expect(updateProductionRunInTransaction(ctx, state.tx, "run", {
    expectedVersion: 1,
    feedstockDraws: [{ storageLocationId: BIN_ID, wetMassKg: 1 }, { storageLocationId: "22222222-2222-4222-8222-222222222222", wetMassKg: 1 }],
  }, { now: NOW })).rejects.toMatchObject({ code: "validation_failed", issues: [{ path: ["feedstockDraws"] }] });
  expect(state.update).not.toHaveBeenCalled();
});

describe("failed create prerequisites", () => {
  const failedBase = {
    code: "PR-26-002", facilityId: "facility", reactorId: "reactor", status: "failed" as const,
    startTime: START, endTime: END, feedstockMoisturePercent: 20,
    feedstockDraws: [{ storageLocationId: BIN_ID, wetMassKg: DRAW_KG }],
  };
  const lookups = () => [[{ id: "facility", archivedAt: null }], [{ id: "reactor", facilityId: "facility" }]];

  it("refuses a failed create without an end time before writing", async () => {
    const state = preflightTransaction(lookups());
    await expect(createProductionRunInTransaction(ctx, state.tx, { ...failedBase, endTime: null }, { now: NOW }))
      .rejects.toThrow("A failed run needs an end time");
    expect(state.insert).not.toHaveBeenCalled();
  });

  it("refuses a failed create without feedstock or moisture before writing", async () => {
    const state = preflightTransaction(lookups());
    await expect(createProductionRunInTransaction(ctx, state.tx, { ...failedBase, feedstockDraws: [], feedstockMoisturePercent: null }, { now: NOW }))
      .rejects.toMatchObject({ code: "validation_failed", issues: [
        { path: ["feedstockDraws"], message: "Add at least one feedstock source." },
        { path: ["feedstockMoisturePercent"], message: "Enter feedstock moisture." },
      ] });
    expect(state.insert).not.toHaveBeenCalled();
  });

  it("refuses cancelled on create", async () => {
    const state = preflightTransaction(lookups());
    await expect(createProductionRunInTransaction(ctx, state.tx, { ...failedBase, status: "cancelled" }, { now: NOW }))
      .rejects.toThrow("A new production run can only start as Running, Complete or Failed.");
    expect(state.insert).not.toHaveBeenCalled();
  });
});

it.each(["complete", "failed"] as const)("refuses %s creation without each output prerequisite", async status => {
  for (const field of ["biocharOutputKg", "biocharStorageLocationId", "biocharMoisturePercent"] as const) {
    const state = preflightTransaction([[{ id: "facility", archivedAt: null }], [{ id: "reactor", facilityId: "facility" }]]);
    await expect(createProductionRunInTransaction(ctx, state.tx, {
      code: "PR-26-003", facilityId: "facility", reactorId: "reactor", status, startTime: START, endTime: END,
      feedstockMoisturePercent: 20, feedstockDraws: [{ storageLocationId: BIN_ID, wetMassKg: DRAW_KG }],
      biocharOutputKg: OUTPUT_KG, biocharMoisturePercent: 0, biocharStorageLocationId: BIN_ID, [field]: null,
    }, { now: NOW })).rejects.toMatchObject({ code: "validation_failed", issues: [{ path: [field] }] });
    expect(state.insert).not.toHaveBeenCalled();
  }
});
