import { recordPartyLocationActivity } from "./party-activity";
import {
  CLI_OPERATION_DEADLINE_MS,
  OPERATION_DEADLINE_MS,
  OPERATION_MAX_ATTEMPTS,
  OPERATION_RETRY_MAX_DELAY_MS,
} from "@/config/operations";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { cliOrgContextStore } from "@/lib/auth/cli-org-context-store";
import type { OrgContext } from "@/lib/auth/server";
import { DomainError } from "@/lib/domain-errors";
import { withAction } from "@/fn/with-action";
import { toActionFailure } from "@/fn/action-errors";
import { runOperation, runOperationInProcess, type Operation, type OperationScope, type RunOptions } from "./runner";

const { owned, record, claim, warn, balances, activity } = vi.hoisted(() => ({ owned: vi.fn(), record: vi.fn(), claim: vi.fn(), warn: vi.fn(), balances: vi.fn(), activity: vi.fn() }));
vi.mock("@/data-access/stock-effects", () => ({ readStockBalances: balances }));
vi.mock("@/data-access/activity-events", () => ({ recordActivity: activity }));
vi.mock("@/data-access/owned-transaction", () => ({ runOwnedTransaction: owned }));
vi.mock("@/data-access/api-idempotency-records", () => ({ recordIdempotencyOutcome: record, claimIdempotencyKey: claim, assertIdempotencyKeyUnused: vi.fn() }));
vi.mock("@/lib/log", () => ({ logger: { warn, error: vi.fn() }, sanitizeErrorMessage: () => "sanitized" }));
vi.mock("@/lib/auth/server", () => ({ requireOrgContext: async () => ctx }));
const ctx = { userId: "user-id", organizationId: "org-id", orgRole: "admin", isPlatformAdmin: false } satisfies OrgContext;
const tx = {} as OperationScope["tx"];
const saved = new Date("2026-10-06T00:00:00Z");
const operation: Operation<z.ZodObject<{ amount: z.ZodNumber }>, { date: Date; amount: number }> = {
  id: "test_native", input: z.object({ amount: z.number().positive() }), supportsDryRun: true,
  execute: async (_scope, input) => ({ date: saved, amount: input.amount }),
};
beforeEach(() => {
  vi.clearAllMocks();
  claim.mockReset();
  record.mockReset();
  owned.mockImplementation(async (_ctx, _deadline, callback) => {
    try { return { kind: "committed", data: await callback(tx) }; }
    catch (error) { return { kind: "callback_threw", error }; }
  });
});
describe("shared operation runner", () => {
  it("audits location effects with their parent and suppresses all effects on previews and replays", async () => {
    const effect = { outcome: "created" as const, entityType: "supplier", entityIds: ["supplier-id"], versionBefore: null, versionAfter: 1, changedFields: ["name"] };
    const op = { ...operation, describe: () => effect, execute: async (scope: OperationScope, input: { amount: number }) => {
      scope.activity.link({ facilityId: "facility-id" });
      scope.activity.scope("location-id", [{ creditBatchId: "batch-id" }]);
      const capture = recordPartyLocationActivity(scope, "supplier");
      const inserted = { id: "location-id", version: 1, country: "TZ", isDefault: true };
      capture(inserted.id, null, inserted);
      capture(inserted.id, inserted, { ...inserted, version: 2, isDefault: false });
      return operation.execute(scope, input);
    } };
    const audit = { transport: "mcp" as const, credentialId: "credential-id", requestId: "request-id", oauthClientId: "oauth-client-id" };
    await runOperation(op, ctx, { amount: 1 }, { audit });
    expect(activity).toHaveBeenCalledTimes(3);
    for (const [, , event] of activity.mock.calls) {
      expect(event).toMatchObject({ credentialId: audit.credentialId, requestId: audit.requestId, oauthClientId: audit.oauthClientId, source: "mcp", facilityId: "facility-id", operationId: operation.id });
    }
    expect(activity.mock.calls.filter(([, , event]) => event.entityType === "supplier_location").map(([, , event]) => event)).toMatchObject([
      { action: "created", creditBatchId: "batch-id", versionBefore: null, versionAfter: 1, changedFields: ["country", "isDefault"], changes: { country: { from: null, to: "TZ" }, isDefault: { from: null, to: true } } },
      { action: "updated", creditBatchId: "batch-id", versionBefore: 1, versionAfter: 2, changedFields: ["isDefault"], changes: { isDefault: { from: true, to: false } } },
    ]);
    activity.mockClear();
    await runOperation(op, ctx, { amount: 1 }, { audit, dryRun: true });
    claim.mockResolvedValueOnce({ kind: "replay", outcome: {}, effect });
    await runOperation(op, ctx, { amount: 1 }, { audit, idempotency: { credentialId: audit.credentialId, key: "party" } });
    await runOperation({ ...op, execute: async (scope, input) => {
      const output = await op.execute(scope, input);
      scope.activity.skip();
      return output;
    } }, ctx, { amount: 1 }, { audit });
    expect(activity).not.toHaveBeenCalled();
  });

  it.each([false, true])("includes queued effects in the audited row count, empty scopes: %s", async empty => {
    const op = { ...operation, describe: () => ({ outcome: "created" as const, entityType: "supplier", entityIds: [], versionBefore: null, versionAfter: 1, changedFields: [] }), execute: async (scope: OperationScope, input: { amount: number }) => {
      recordPartyLocationActivity(scope, "supplier")("location-id", null, { id: "location-id", version: 1 });
      if (empty) scope.activity.scope("location-id", []);
      return operation.execute(scope, input);
    } };
    const result = runOperation(op, ctx, { amount: 1 }, { audit: { transport: "rest", credentialId: "credential", requestId: "request" } });
    if (empty) await expect(result).rejects.toThrow("Audited operation recorded no activity");
    else await expect(result).resolves.toMatchObject({ dryRun: false });
    expect(activity).toHaveBeenCalledTimes(empty ? 0 : 1);
  });

  it("forwards status transitions to Activity and records nothing on dry run or replay", async () => {
    const effect = { outcome: "status_changed" as const, entityType: "formulation", entityIds: ["recipe-id"], versionBefore: 1, versionAfter: 2, changedFields: [], fromStatus: "active", toStatus: "archived" };
    const op = { ...operation, describe: () => effect };
    await runOperation(op, ctx, { amount: 1 });
    expect(activity).toHaveBeenCalledExactlyOnceWith(ctx, tx, expect.objectContaining({
      action: "status_changed", fromStatus: "active", toStatus: "archived", changedFields: [],
    }));
    activity.mockClear();
    await runOperation(op, ctx, { amount: 1 }, { dryRun: true });
    claim.mockResolvedValueOnce({ kind: "replay", outcome: {}, effect });
    await expect(runOperation(op, ctx, { amount: 1 }, { idempotency: { credentialId: "credential", key: "archive" } }))
      .resolves.toMatchObject({ replayed: true, effect });
    expect(activity).not.toHaveBeenCalled();
  });

  it.each(["form", "rest", "mcp", "script"] as const)("passes %s source to nested writers and uses it for runner activity", async source => {
    const execute = vi.fn(operation.execute);
    const op = { ...operation, execute, describe: () => ({ outcome: "updated", entityType: "labSample", entityIds: ["sample-id"], versionBefore: 1, versionAfter: 2 }) } satisfies Operation<typeof operation.input, { date: Date; amount: number }>;
    if (source === "form") await runOperationInProcess(op, ctx, { amount: 1 });
    else if (source === "script") await runOperation(op, ctx, { amount: 1 }, { activitySource: source });
    else await runOperation(op, ctx, { amount: 1 }, { audit: { transport: source, requestId: "request-id", credentialId: "credential-id" } });
    expect(execute.mock.calls[0][0].source).toBe(source);
    expect(activity.mock.calls[0][2].source).toBe(source);
  });

  const description = { outcome: "created" as const, entityType: "productionRun", entityIds: ["run-a", "run-b"], versionBefore: null, versionAfter: 1 };
  const effect = { ...description, changedFields: ["amount"] };
  const described = { ...operation, describe: () => ({ ...description }), execute: async (scope: OperationScope, input: { amount: number }) => {
    for (const id of effect.entityIds) scope.activity.capture(id, null, { amount: input.amount });
    return operation.execute(scope, input);
  } };
  const auditOptions = { transport: "rest" as const, credentialId: "credential", requestId: "request" };

  it.each(["form", "rest", "mcp", "script"] as const)("records one policy-filtered activity per entity on %s using the runner transaction", async (source) => {
    if (source === "form") await runOperationInProcess(described, ctx, { amount: 1 });
    else if (source === "script") await runOperation(described, ctx, { amount: 1 }, { activitySource: source });
    else await runOperation(described, ctx, { amount: 1 }, { audit: { ...auditOptions, transport: source } });
    expect(activity).toHaveBeenCalledTimes(effect.entityIds.length);
    for (const [index, entityId] of effect.entityIds.entries()) {
      expect(activity).toHaveBeenNthCalledWith(index + 1, ctx, tx, {
        operationId: operation.id, versionBefore: null, versionAfter: 1, oauthClientId: null,
        action: "created", entityType: "production_run", entityId, productionRunId: entityId,
        facilityId: undefined, creditBatchId: undefined, changedFields: ["amount"], changes: {}, source,
        credentialId: (source === "form" || source === "script") ? undefined : auditOptions.credentialId,
        requestId: (source === "form" || source === "script") ? undefined : auditOptions.requestId,
      });
    }
  });

  it.each(["empty entities", "empty scopes"] as const)("rejects audited effects with %s before commit", async (mode) => {
    const hook = vi.fn();
    const op = {
      ...described,
      describe: () => ({ ...description, entityIds: mode === "empty entities" ? [] : effect.entityIds }),
      execute: async (scope: OperationScope, input: { amount: number }) => {
        scope.afterCommit(hook);
        if (mode === "empty scopes") for (const id of effect.entityIds) scope.activity.scope(id, []);
        return operation.execute(scope, input);
      },
    };
    await expect(runOperation(op, ctx, { amount: 1 }, { audit: auditOptions }))
      .rejects.toThrow("Audited operation recorded no activity");
    expect(activity).not.toHaveBeenCalled();
    expect(hook).not.toHaveBeenCalled();
    await runOperation(op, ctx, { amount: 1 });
    expect(hook).toHaveBeenCalledOnce();
  });

  it("preserves the OAuth client on every MCP activity row", async () => {
    const oauthClientId = "oauth-client";
    await runOperation(described, ctx, { amount: 1 }, { audit: { ...auditOptions, transport: "mcp", oauthClientId } });
    expect(activity).toHaveBeenCalledTimes(effect.entityIds.length);
    for (const [, , event] of activity.mock.calls) {
      expect(event).toMatchObject({ oauthClientId, source: "mcp", operationId: operation.id });
    }
  });

  it("takes links from the core execution and keeps them out of responses and stored outcomes", async () => {
    claim.mockResolvedValueOnce({ kind: "claimed", recordId: "linked" });
    const linked = { ...described, execute: async (scope: OperationScope, input: { amount: number }) => {
      scope.activity.link({ facilityId: "facility" });
      scope.activity.link({ creditBatchId: "batch" }, "run-a");
      return described.execute(scope, input);
    } };
    const result = await runOperation(linked, ctx, { amount: 1 }, {
      audit: auditOptions, idempotency: { credentialId: "credential", key: "linked" },
    });
    expect(activity.mock.calls[0][2]).toMatchObject({ facilityId: "facility", productionRunId: "run-a", creditBatchId: "batch" });
    expect(activity.mock.calls[1][2]).toMatchObject({ facilityId: "facility", productionRunId: "run-b", creditBatchId: undefined });
    expect(result.data).toEqual({ date: saved.toISOString(), amount: 1 });
    expect(record).toHaveBeenCalledWith(ctx, tx, "linked", result.data, effect);
  });

  it("suppresses activity and the stored effect on a core replay", async () => {
    claim.mockResolvedValueOnce({ kind: "claimed", recordId: "re-return" });
    const replay = { ...described, execute: async (scope: OperationScope, input: { amount: number }) => {
      scope.activity.skip();
      return operation.execute(scope, input);
    } };
    const result = await runOperation(replay, ctx, { amount: 1 }, {
      audit: auditOptions, idempotency: { credentialId: "credential", key: "re-return" },
    });
    expect(result).not.toHaveProperty("effect");
    expect(record).toHaveBeenCalledWith(ctx, tx, "re-return", result.data, undefined);
    expect(activity).not.toHaveBeenCalled();
  });

  it("keeps the audited transport as the activity source when an override is supplied", async () => {
    await runOperation(described, ctx, { amount: 1 }, { audit: auditOptions, activitySource: "script" });
    expect(activity).toHaveBeenCalledTimes(effect.entityIds.length);
    expect(activity.mock.calls.every(([, , event]) => event.source === "rest")).toBe(true);
  });

  it("records no activity for a null effect, including the stored outcome", async () => {
    claim.mockResolvedValueOnce({ kind: "claimed", recordId: "no-op" });
    const result = await runOperation({ ...described, describe: () => null }, ctx, { amount: 1 }, {
      audit: auditOptions, idempotency: { credentialId: "credential", key: "no-op" },
    });
    expect(result).not.toHaveProperty("effect");
    expect(record).toHaveBeenCalledWith(ctx, tx, "no-op", result.data, undefined);
    expect(activity).not.toHaveBeenCalled();
  });

  it("skips activity for dry runs and idempotent replays", async () => {
    await runOperation(described, ctx, { amount: 1 }, { dryRun: true, audit: auditOptions });
    claim.mockResolvedValueOnce({ kind: "replay", outcome: {}, effect });
    const execute = vi.fn(described.execute);
    await runOperation({ ...described, execute }, ctx, { amount: 1 }, {
      audit: auditOptions, idempotency: { credentialId: "credential", key: "replay" },
    });
    expect(execute).not.toHaveBeenCalled();
    expect(activity).not.toHaveBeenCalled();
  });

  it("snapshots through the writer transaction only on dry runs", async () => {
    const bin = { storageLocationId: "bin", storageLocationCode: "B-1", stockKind: "feedstock_bin", balance: { wetKg: 100, dryKg: 70 } };
    const savepoint = {} as OperationScope["tx"];
    const stockOperation = { ...operation, execute: async (scope: OperationScope, input: { amount: number }) => {
      await scope.snapshotStock?.(savepoint, ["bin"]);
      return operation.execute(scope, input);
    } };
    balances.mockResolvedValueOnce([bin]).mockResolvedValueOnce([{ ...bin, balance: { wetKg: 50, dryKg: 35 } }]);
    const result = await runOperation(stockOperation, ctx, { amount: 1 }, { dryRun: true });
    expect(balances).toHaveBeenNthCalledWith(1, ctx, savepoint, ["bin"]);
    expect(balances).toHaveBeenNthCalledWith(2, ctx, tx, ["bin"]);
    expect(result.stockEffects).toMatchObject([{ delta: { wetKg: -50, dryKg: -35 } }]);
    balances.mockClear();
    expect(await runOperation(stockOperation, ctx, { amount: 1 })).not.toHaveProperty("stockEffects");
    await runOperationInProcess(stockOperation, ctx, { amount: 1 });
    expect(balances).not.toHaveBeenCalled();
  });

  it("gives in-process unknown outcomes operator copy while keeping the API retry contract", async () => {
    const apiError = new DomainError(
      "outcome_unknown",
      "The connection failed while saving, so it is not known whether the change was saved. Retry with the same idempotency key.",
      { retryable: true, cause: new Error("Lost commit acknowledgement") },
    );
    owned.mockRejectedValue(apiError);
    let inProcessError: unknown;
    try {
      await runOperationInProcess(operation, ctx, { amount: 1 });
      expect.unreachable("Expected an unknown outcome");
    } catch (error) {
      inProcessError = error;
    }
    expect(inProcessError).toBeInstanceOf(DomainError);
    expect(inProcessError).toMatchObject({ cause: apiError, retryable: false });
    expect(toActionFailure(inProcessError, {
      fallbackMessage: "The action could not be completed.",
      log: { message: "operation failed" },
    })).toEqual({
      success: false,
      code: "outcome_unknown",
      error: "The app could not confirm that it saved this change. Check the list before trying again.",
    });
    await expect(runOperation(operation, ctx, { amount: 1 }, {
      idempotency: { credentialId: "credential-id", key: "key" },
    })).rejects.toBe(apiError);
    expect(apiError.retryable).toBe(true);
    expect(apiError.message).toContain("Retry with the same idempotency key.");
  });

  it("claims an app intent and returns the same native Dates on first save and replay", async () => {
    const intentKey = "11111111-1111-4111-8111-111111111111";
    claim.mockResolvedValueOnce({ kind: "owner", recordId: "app-record" });
    const execute = vi.fn(operation.execute);
    const first = await runOperationInProcess({ ...operation, execute }, ctx, { amount: 1 }, { intentKey });
    expect(claim).toHaveBeenCalledWith(ctx, tx, expect.objectContaining({ credentialId: "app-form:user-id", key: intentKey }));
    const stored = JSON.parse(JSON.stringify(record.mock.calls[0][3]));
    expect(stored).toEqual({ date: { $date: saved.toISOString() }, amount: 1 });
    claim.mockResolvedValueOnce({ kind: "replay", outcome: stored });
    const replay = await runOperationInProcess({ ...operation, execute }, ctx, { amount: 1 }, { intentKey });
    expect(first).toEqual({ date: saved, amount: 1 });
    expect(replay).toEqual(first);
    expect(replay.date).toBeInstanceOf(Date);
    expect(execute).toHaveBeenCalledOnce();
  });

  it("replays a keyed retry once after a lost acknowledgement", async () => {
    // Fake only the store and transaction boundary; the real runner owns replay.
    const outcomes = new Map<string, unknown>();
    claim.mockImplementation(async (_ctx, _tx, request) => {
      const recordId = `${request.credentialId}:${request.key}:${request.operationId}`;
      return outcomes.has(recordId)
        ? { kind: "replay", outcome: outcomes.get(recordId) }
        : { kind: "owner", recordId };
    });
    record.mockImplementation(async (_ctx, _tx, recordId, outcome) => {
      outcomes.set(recordId, JSON.parse(JSON.stringify(outcome)));
    });
    const execute = vi.fn(operation.execute);
    const op = { ...operation, execute };
    const options = { intentKey: "11111111-1111-4111-8111-111111111111" };
    owned.mockImplementationOnce(async (_ctx, _deadline, callback) => {
      await callback(tx);
      throw new DomainError("outcome_unknown", "Lost commit acknowledgement", { retryable: true });
    });
    await expect(runOperationInProcess(op, ctx, { amount: 1 }, options)).rejects.toMatchObject({ code: "outcome_unknown" });
    expect(await runOperationInProcess(op, ctx, { amount: 1 }, options)).toEqual({ date: saved, amount: 1 });
    expect(await runOperationInProcess(op, ctx, { amount: 1 }, options)).toEqual({ date: saved, amount: 1 });
    expect(execute).toHaveBeenCalledOnce();
    expect(record).toHaveBeenCalledOnce();
    expect(outcomes.size).toBe(1);
  });

  it.each([
    ["idempotency_key_reused", "The app already saved this record with other values. Close the form and check the list."],
    ["idempotency_in_progress", "The app is still saving this record. Wait a moment, then check the list."],
    ["outcome_unknown", "The app could not confirm the save. Try again: the app will not save this record twice."],
    ["replay_unavailable", "The app already saved this record. Close the form and check the list."],
  ] as const)("preserves the cause and exposes app copy for keyed %s", async (code, message) => {
    const cause = new DomainError(code, "Transport copy", { retryable: true });
    owned.mockRejectedValueOnce(cause);
    const error = await runOperationInProcess(operation, ctx, { amount: 1 }, { intentKey: "draft" }).catch(error => error);
    expect(error).toMatchObject({ code, message, cause });
    expect(toActionFailure(error, { fallbackMessage: "Fallback", log: { message: "failed" } }))
      .toEqual({ success: false, code, error: message });
    owned.mockRejectedValueOnce(cause);
    expect(await withAction(ctx => runOperationInProcess(operation, ctx, { amount: 1 }, { intentKey: "draft" })))
      .toEqual({ success: false, code, error: message });
  });

  it("leaves keyless errors and claims unchanged", async () => {
    const error = new DomainError("replay_unavailable", "Original copy");
    owned.mockRejectedValueOnce(error);
    await expect(runOperationInProcess(operation, ctx, { amount: 1 })).rejects.toBe(error);
    expect(claim).not.toHaveBeenCalled();
  });

  it("revives nested Dates while leaving date strings and null values alone", async () => {
    const output = { entries: [{ when: saved, text: saved.toISOString(), missing: null }] };
    const op = { ...operation, describe: undefined, execute: async () => output };
    claim.mockResolvedValueOnce({ kind: "owner", recordId: "nested" });
    const options = { intentKey: "nested-draft" };
    const first = await runOperationInProcess(op, ctx, { amount: 1 }, options);
    claim.mockResolvedValueOnce({ kind: "replay", outcome: JSON.parse(JSON.stringify(record.mock.calls[0][3])) });
    expect(await runOperationInProcess(op, ctx, { amount: 1 }, options)).toEqual(output);
    expect(first).toEqual(output);
  });

  it("keeps native Dates for in-process results and JSON Dates for API responses and replays", async () => {
    expect((await runOperationInProcess(operation, ctx, { amount: 1 })).date).toBe(saved);
    claim.mockResolvedValueOnce({ kind: "claimed", recordId: "record-id" });
    const options = { idempotency: { credentialId: "credential-id", key: "key" } };
    const first = await runOperation(operation, ctx, { amount: 1 }, options);
    expect(first.data.date).toBe(saved.toISOString());
    expect(record).toHaveBeenCalledWith(ctx, tx, "record-id", first.data, undefined);
    claim.mockResolvedValueOnce({ kind: "replay", outcome: first.data });
    expect((await runOperation(operation, ctx, { amount: 1 }, options)).data).toEqual(first.data);
  });

  it.each([undefined, "11111111-1111-4111-8111-111111111111"])("refuses dry run and idempotency at runtime with intent %s", async (intentKey) => {
    for (const options of [{ dryRun: true }, { dryRun: false }, { idempotency: { credentialId: "id", key: "key" } }] satisfies RunOptions[]) {
      // @ts-expect-error The type contract also refuses these options.
      await expect(runOperationInProcess(operation, ctx, { amount: 1 }, { ...options, intentKey })).rejects.toMatchObject({ code: "validation_failed" });
    }
    expect(owned).not.toHaveBeenCalled();
  });

  it("shares decode, deadlines, transaction identity, hooks and rollback behavior", async () => {
    const events: string[] = [];
    const execute = vi.fn(async (scope) => {
      expect(scope.tx).toBe(tx);
      expect(scope.ctx).toBe(ctx);
      scope.afterCommit(() => { events.push("hook"); });
      return saved;
    });
    const op = { ...operation, describe: undefined, execute };
    const deadlineMs = 1000;
    const started = Date.now();
    await runOperationInProcess(op, ctx, { amount: 1 }, { deadlineMs });
    expect(owned.mock.calls[0][1]).toBeGreaterThanOrEqual(started + deadlineMs);
    expect(events).toEqual(["hook"]);
    await runOperation(op, ctx, { amount: 1 }, { dryRun: true });
    expect(events).toEqual(["hook"]);
    await expect(runOperationInProcess(op, ctx, { amount: -1 })).rejects.toMatchObject({ code: "validation_failed", issues: [{ path: ["amount"] }] });
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it("uses the CLI default deadline inside the CLI org context", async () => {
    const start = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(start);
    await cliOrgContextStore.run(ctx, () => runOperationInProcess(operation, ctx, { amount: 1 }));
    expect(owned.mock.calls[0][1]).toBe(start + CLI_OPERATION_DEADLINE_MS);
  });

  it("uses the request default deadline outside the CLI org context", async () => {
    const start = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(start);
    await runOperationInProcess(operation, ctx, { amount: 1 });
    expect(owned.mock.calls[0][1]).toBe(start + OPERATION_DEADLINE_MS);
  });

  it("honors an explicit deadline inside the CLI org context", async () => {
    const start = Date.now();
    const deadlineMs = 1_000;
    vi.spyOn(Date, "now").mockReturnValue(start);
    await cliOrgContextStore.run(ctx, () => runOperationInProcess(operation, ctx, { amount: 1 }, { deadlineMs }));
    expect(owned.mock.calls[0][1]).toBe(start + deadlineMs);
  });

  it("keeps undefined native for void actions", async () => {
    expect(await runOperationInProcess({ ...operation, describe: undefined, execute: async () => undefined }, ctx, { amount: 1 })).toBeUndefined();
  });
});

describe("transaction retries", () => {
  it.each(["40P01", "40001", "55P03"])("restarts the claim and execution after %s and keeps only committed hooks", async (code) => {
    const hook = vi.fn();
    const transactions: OperationScope["tx"][] = [];
    owned.mockImplementation(async (_ctx, _deadline, callback) => {
      const fresh = {} as OperationScope["tx"];
      transactions.push(fresh);
      try { return { kind: "committed", data: await callback(fresh) }; }
      catch (error) { return { kind: "callback_threw", error }; }
    });
    claim.mockResolvedValue({ kind: "claimed", recordId: "record" });
    const execute = vi.fn(async (scope: OperationScope, input: { amount: number }) => {
      scope.afterCommit(hook);
      if (transactions.length === 1) throw new Error("wrapped", { cause: { code } });
      return operation.execute(scope, input);
    });
    const result = await runOperation({ ...operation, execute }, ctx, { amount: 1 }, {
      idempotency: { credentialId: "credential", key: "retry" },
    });
    expect(result).toMatchObject({ data: { amount: 1 }, replayed: false });
    expect(transactions).toHaveLength(2);
    expect(transactions[0]).not.toBe(transactions[1]);
    expect(claim).toHaveBeenCalledTimes(2);
    expect(record).toHaveBeenCalledTimes(1);
    expect(hook).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith({ operationId: operation.id, attempt: 2, sqlstate: code }, "operation transaction retry");
  });

  it.each(["40P01", "40001", "55P03"].flatMap((code) => [false, true].map((dryRun) => ({ code, dryRun }))))("bounds $code retries and returns a retryable refusal (dry run: $dryRun)", async ({ code, dryRun }) => {
    owned.mockResolvedValue({ kind: "callback_threw", error: { code } });
    await expect(runOperation(operation, ctx, { amount: 1 }, { dryRun }))
      .rejects.toMatchObject({ code: "concurrent_write_retry", retryable: true });
    expect(owned).toHaveBeenCalledTimes(OPERATION_MAX_ATTEMPTS);
    expect(warn).toHaveBeenCalledTimes(OPERATION_MAX_ATTEMPTS - 1);
  });

  it("does not retry a claim-lock 55P03 mapped to idempotency_in_progress", async () => {
    const failure = new DomainError("idempotency_in_progress", "Still running.", {
      retryable: true, cause: new Error("wrapped", { cause: { code: "55P03" } }),
    });
    claim.mockRejectedValueOnce(failure);
    const execute = vi.fn(operation.execute);
    await expect(runOperation({ ...operation, execute }, ctx, { amount: 1 }, {
      idempotency: { credentialId: "credential", key: "claim-timeout" },
    })).rejects.toBe(failure);
    expect(claim).toHaveBeenCalledOnce();
    expect(owned).toHaveBeenCalledOnce();
    expect(execute).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it.each(["55P03", "57014"])("maps operation %s past the deadline to deadline_exceeded", async (code) => {
    const budget = OPERATION_RETRY_MAX_DELAY_MS * 2;
    const start = Date.now();
    const now = vi.spyOn(Date, "now").mockReturnValue(start);
    const execute = vi.fn(async () => {
      now.mockReturnValue(start + budget + 1);
      throw new Error("wrapped", { cause: { code } });
    });
    await expect(runOperation({ ...operation, execute }, ctx, { amount: 1 }, { deadlineMs: budget }))
      .rejects.toMatchObject({ code: "deadline_exceeded", retryable: true });
    expect(owned).toHaveBeenCalledOnce();
    expect(execute).toHaveBeenCalledOnce();
    expect(warn).not.toHaveBeenCalled();
  });

  it("retries a dry run, returns its preview and never runs hooks", async () => {
    const hook = vi.fn();
    let attempts = 0;
    const execute = async (scope: OperationScope, input: { amount: number }) => {
      scope.afterCommit(hook);
      if (++attempts === 1) throw { code: "40001" };
      return operation.execute(scope, input);
    };
    await expect(runOperation({ ...operation, execute }, ctx, { amount: 1 }, { dryRun: true }))
      .resolves.toMatchObject({ data: { amount: 1 }, dryRun: true });
    expect(owned).toHaveBeenCalledTimes(2);
    expect(hook).not.toHaveBeenCalled();
  });

  it.each(["40P01", "40001", "55P03"])("does not retry commit-sent failures with %s in their cause", async (code) => {
    owned.mockRejectedValue(new DomainError("outcome_unknown", "Unknown.", { retryable: true, cause: { code } }));
    await expect(runOperation(operation, ctx, { amount: 1 })).rejects.toMatchObject({ code: "outcome_unknown" });
    expect(owned).toHaveBeenCalledOnce();
    expect(warn).not.toHaveBeenCalled();
  });

  it.each(["23505", "40P01", "40001"])("rethrows proven rollback at COMMIT without retrying %s", async (code) => {
    const failure = Object.assign(new Error("COMMIT refused"), { code });
    owned.mockRejectedValue(failure);
    await expect(runOperation(operation, ctx, { amount: 1 })).rejects.toBe(failure);
    expect(owned).toHaveBeenCalledOnce();
    expect(warn).not.toHaveBeenCalled();
  });

  it.each(["expired", "backoff", "overslept"])("does not start another attempt when the budget is %s", async (scenario) => {
    const budget = OPERATION_RETRY_MAX_DELAY_MS * 2;
    const start = Date.now();
    const now = vi.spyOn(Date, "now").mockReturnValue(start);
    owned.mockImplementation(async () => {
      now.mockReturnValue(scenario === "expired" ? start + budget : scenario === "backoff" ? start + budget - 1 : start);
      if (scenario === "overslept") {
        // The first budget read permits the backoff, but its timer wakes too late.
        now.mockReturnValue(start + budget).mockReturnValueOnce(start).mockReturnValueOnce(start);
      }
      return { kind: "callback_threw", error: { code: "40P01" } };
    });
    await expect(runOperation(operation, ctx, { amount: 1 }, { deadlineMs: budget }))
      .rejects.toMatchObject({ code: "deadline_exceeded", retryable: true });
    expect(owned).toHaveBeenCalledOnce();
    expect(warn).not.toHaveBeenCalled();
  });
});

it("records per-entity values, returns value-free union names and retains empty saves", async () => {
  const op = { ...operation,
    describe: () => ({ outcome: "updated" as const, entityType: "feedstock", entityIds: ["a", "b"], versionBefore: 1, versionAfter: 2 }),
    execute: async (scope: OperationScope, input: { amount: number }) => {
      scope.activity.capture("a", { massWetKg: "1", notes: "private old" }, { massWetKg: "2", notes: "private new" });
      scope.activity.capture("b", { massWetKg: "3.00" }, { massWetKg: "3" });
      return operation.execute(scope, input);
    },
  };
  const result = await runOperation(op, ctx, { amount: 1 });
  expect(result.effect?.changedFields).toEqual(["massWetKg", "notes"]);
  expect(result.effect).not.toHaveProperty("changes");
  expect(activity).toHaveBeenCalledTimes(2);
  expect(activity.mock.calls[0][2]).toMatchObject({ changedFields: ["massWetKg", "notes"], changes: { massWetKg: { from: "1", to: "2" } } });
  expect(activity.mock.calls[1][2]).toMatchObject({ changedFields: [], changes: {} });
  expect(JSON.stringify(activity.mock.calls)).not.toContain("private");
});
