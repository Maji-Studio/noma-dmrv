import { insertRemovalFixture } from "./helpers/removal-fixture";
/**
 * ADR 0023 — a registry GHG statement's local identity is scoped per
 * (organization, facility), not globally.
 *
 * `certifier_projects` deliberately lets several noma facilities share one
 * Isometric project (migration 0016), but statement identity used to be
 * globally unique per provider, so the first facility to import a registry
 * statement permanently owned it — and a registry id could collide across
 * tenants. These tests pin the new boundary:
 *
 *  1. Two facilities in the SAME organization each hold their own local row
 *     (and their own ledger row) for the SAME registry statement id.
 *  2. A facility in a DIFFERENT organization is fully isolated: it holds its
 *     own row for that id and cannot see the other tenant's.
 *  3. End-to-end through the sync path — the facility a shared project is
 *     re-pointed to can import a statement the previous facility still holds.
 *
 * Requires a real Postgres (`.env.test`), like
 * tests/registry-boundary-ghg-statement.test.ts.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/data-access/certifier-credentials", async (importOriginal) =>
  (await import("./fixtures/fake-registry")).fakeCredentialsModule(importOriginal),
);

import { eq, inArray, sql } from "drizzle-orm";

vi.mock("@/lib/isometric/client", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/isometric/client")>();
  const { createFakeClientModule } = await import("./fixtures/fake-registry");
  return createFakeClientModule(actual);
});
vi.mock("@/lib/auth/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth/server")>();
  return {
    getUser: vi.fn(),
    requireOrgContext: vi.fn(),
    requireOrgRole: actual.requireOrgRole,
  };
});

import {
  createGhgStatementForRegistryDiscovery,
  getGhgStatementSubmissionForFacility,
  listGhgStatementsForFacility,
} from "@/data-access/certifier-ghg-statements";
import { appendSyncEvent, getCertifierProjectByFacility, upsertCertifierProject } from "@/data-access/certification";
import { db } from "@/db";
import {
  certificationSubmissions,
  certifierGhgStatements,
  certifierProjects,
  certifierRemovals,
  certifierSyncEvents,
  GHG_STATEMENT_LEDGER_SUBMISSION_TYPE,
} from "@/db/schema/certification";
import { facilities } from "@/db/schema/facilities";
import { documents } from "@/db/schema/documentation";
import { activityEvents, organizations } from "@/db/schema";
import { reconcileGhgStatementsForFacility } from "@/fn/certification/ghg-statement-reconciliation";
import { reconcileGhgStatementsFromRegistry } from "@/fn/certification/ghg-statement-sync";
import * as authServer from "@/lib/auth/server";
import type { OrgContext } from "@/lib/auth/server";
import {
  SUBMISSION_EXTERNAL_MUTATIONS,
  SUBMISSION_METADATA_KEYS,
} from "@/lib/certification/submission-metadata";
import { GHG_STATEMENT_SUBMISSION_TYPE } from "@/lib/isometric/utils/constants";
import {
  installFakeRegistry,
  type FakeIsometricRegistry,
} from "./fixtures/fake-registry";
import { TEST_SITE_POSITION, ensureTestOrg, makeTestOrgContext, TEST_ORG_ID } from "./helpers/test-org";

const OTHER_ORG_ID = "org_test_ghg_identity_other";
const REPORTING_PERIOD_END = "2026-03-31";
const COLLIDING_REPORTING_PERIOD_END = "2026-04-30";
const IN_WINDOW_COMPLETED_ON = "2026-03-15";
const VERIFIER_SUBMITTED_AT = "2026-04-01T00:00:00.000Z";
const CONCURRENCY_BARRIER_TIMEOUT_MS = 10_000;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_SERVICE_UNAVAILABLE = 503;

const createdFacilityIds: string[] = [];

function makeOtherOrgContext(): OrgContext {
  return {
    userId: "user_test_ghg_identity_other",
    organizationId: OTHER_ORG_ID,
    orgRole: "admin",
    isPlatformAdmin: false,
  };
}

async function createFacility(
  organizationId: string,
  label: string,
): Promise<string> {
  const runId = crypto.randomUUID().slice(0, 8);
  const [facility] = await db
    .insert(facilities)
    .values({ ...TEST_SITE_POSITION, timezone: "UTC",
      organizationId,
      name: `GGS Identity ${label} ${runId}`,
      code: `FAC-GI-${runId}`,
    })
    .returning({ id: facilities.id });
  createdFacilityIds.push(facility.id);
  return facility.id;
}

beforeAll(async () => {
  await ensureTestOrg();
  await db
    .insert(organizations)
    .values({
      id: OTHER_ORG_ID,
      name: "GHG Identity Other Tenant",
      slug: "ghg-identity-other-tenant",
    })
    .onConflictDoNothing();
});

afterAll(async () => {
  if (createdFacilityIds.length === 0) return;
  const removals = await db
    .select({ id: certifierRemovals.id })
    .from(certifierRemovals)
    .where(inArray(certifierRemovals.facilityId, createdFacilityIds));
  const removalIds = removals.map((removal) => removal.id);
  if (removalIds.length > 0) {
    await db
      .delete(certificationSubmissions)
      .where(inArray(certificationSubmissions.localEntityId, removalIds));
    await db
      .delete(certifierRemovals)
      .where(inArray(certifierRemovals.id, removalIds));
  }
  const statements = await db
    .select({ id: certifierGhgStatements.id })
    .from(certifierGhgStatements)
    .where(inArray(certifierGhgStatements.facilityId, createdFacilityIds));
  const statementIds = statements.map((statement) => statement.id);
  if (statementIds.length > 0) {
    await db
      .delete(certificationSubmissions)
      .where(inArray(certificationSubmissions.localEntityId, statementIds));
    await db
      .delete(certifierSyncEvents)
      .where(inArray(certifierSyncEvents.entityId, statementIds));
    await db
      .delete(certifierGhgStatements)
      .where(inArray(certifierGhgStatements.id, statementIds));
  }
  await db
    .delete(certifierProjects)
    .where(inArray(certifierProjects.facilityId, createdFacilityIds));
  await db.delete(activityEvents).where(inArray(activityEvents.facilityId, createdFacilityIds));
  await db.delete(facilities).where(inArray(facilities.id, createdFacilityIds));
  await db.delete(organizations).where(eq(organizations.id, OTHER_ORG_ID));
});

let registry: FakeIsometricRegistry;

beforeEach(() => {
  registry = installFakeRegistry();
});

describe("GHG statement ledger submission type", () => {
  it("keeps the schema-layer literal in step with the shared constant", () => {
    expect(GHG_STATEMENT_LEDGER_SUBMISSION_TYPE).toBe(
      GHG_STATEMENT_SUBMISSION_TYPE,
    );
  });
});

describe("registry statement identity is scoped per (organization, facility)", () => {
  it("keeps a caller transaction usable after an external-id collision", async () => {
    const orgCtx = makeTestOrgContext();
    const facilityId = await createFacility(TEST_ORG_ID, "Collision");
    const externalId = `ghg_collision_${crypto.randomUUID().slice(0, 8)}`;
    let releaseWinner = () => {};
    let signalWinnerReady = () => {};
    const winnerReady = new Promise<void>((resolve) => {
      signalWinnerReady = resolve;
    });
    const winnerRelease = new Promise<void>((resolve) => {
      releaseWinner = resolve;
    });
    let winnerBackendPid = 0;

    const winnerTransaction = db.transaction(async (tx) => {
      const winner = await createGhgStatementForRegistryDiscovery(
        orgCtx,
        {
          facilityId,
          externalId,
          reportingPeriodEndOn: REPORTING_PERIOD_END,
        },
        tx,
      );
      const backend = await tx.execute<{ pid: number }>(
        sql`select pg_backend_pid() as pid`,
      );
      winnerBackendPid = backend.rows[0]?.pid ?? 0;
      signalWinnerReady();
      await winnerRelease;
      return winner;
    });

    let callerTransaction:
      | Promise<{
          statementId: string;
          probe: number;
        }>
      | undefined;
    try {
      await winnerReady;
      callerTransaction = db.transaction(async (tx) => {
        const statement = await createGhgStatementForRegistryDiscovery(
          orgCtx,
          {
            facilityId,
            externalId,
            reportingPeriodEndOn: COLLIDING_REPORTING_PERIOD_END,
          },
          tx,
        );
        const usable = await tx.execute<{ probe: number }>(
          sql`select 1::int as probe`,
        );
        return {
          statementId: statement.id,
          probe: usable.rows[0]?.probe ?? 0,
        };
      });
      void callerTransaction.catch(() => undefined);

      await expect
        .poll(
          async () => {
            const result = await db.execute<{ waiting: boolean }>(sql`
              select exists (
                select 1
                from pg_stat_activity
                where ${winnerBackendPid} = any(pg_blocking_pids(pid))
              ) as waiting
            `);
            return result.rows[0]?.waiting ?? false;
          },
          { timeout: CONCURRENCY_BARRIER_TIMEOUT_MS },
        )
        .toBe(true);

      releaseWinner();
      const winner = await winnerTransaction;
      await expect(callerTransaction).resolves.toEqual({
        statementId: winner.id,
        probe: 1,
      });
    } finally {
      releaseWinner();
      await winnerTransaction.catch(() => undefined);
      await callerTransaction?.catch(() => undefined);
    }
  });

  it("gives two facilities sharing one project their own row for the same registry statement", async () => {
    const orgCtx = makeTestOrgContext();
    const facilityA = await createFacility(TEST_ORG_ID, "A");
    const facilityB = await createFacility(TEST_ORG_ID, "B");
    const externalProjectId = `prj_ggs_id_${crypto.randomUUID().slice(0, 8)}`;
    // The shared-project shape migration 0016 deliberately allows.
    await db.insert(certifierProjects).values([
      {
        externalFacilityId: `fcl_test_${facilityA}`,
        organizationId: TEST_ORG_ID,
        facilityId: facilityA,
        provider: "isometric" as const,
        externalProjectId,
      },
      {
        externalFacilityId: `fcl_test_${facilityB}`,
        organizationId: TEST_ORG_ID,
        facilityId: facilityB,
        provider: "isometric" as const,
        externalProjectId,
      },
    ]);
    const externalId = `ghg_shared_${crypto.randomUUID().slice(0, 8)}`;

    const rowA = await createGhgStatementForRegistryDiscovery(orgCtx, {
      facilityId: facilityA,
      externalId,
      reportingPeriodEndOn: REPORTING_PERIOD_END,
    });
    const rowB = await createGhgStatementForRegistryDiscovery(orgCtx, {
      facilityId: facilityB,
      externalId,
      reportingPeriodEndOn: REPORTING_PERIOD_END,
    });

    expect(rowA.id).not.toBe(rowB.id);
    expect(rowA.facilityId).toBe(facilityA);
    expect(rowB.facilityId).toBe(facilityB);
    // Both mirror the SAME registry statement, and each keeps the real period
    // (no synthetic date shuffling — they no longer collide).
    expect(rowA.metadata).toMatchObject({ remoteExternalId: externalId });
    expect(rowB.metadata).toMatchObject({ remoteExternalId: externalId });
    expect(rowA.reportingPeriodEndOn).toBe(REPORTING_PERIOD_END);
    expect(rowB.reportingPeriodEndOn).toBe(REPORTING_PERIOD_END);

    // Idempotent per facility: a repeat discovery resolves to the same row.
    const rowAAgain = await createGhgStatementForRegistryDiscovery(orgCtx, {
      facilityId: facilityA,
      externalId,
      reportingPeriodEndOn: REPORTING_PERIOD_END,
    });
    expect(rowAAgain.id).toBe(rowA.id);
  });

  it("isolates a facility in another organization holding the same registry id", async () => {
    const orgCtx = makeTestOrgContext();
    const otherCtx = makeOtherOrgContext();
    const facilityHere = await createFacility(TEST_ORG_ID, "Here");
    const facilityThere = await createFacility(OTHER_ORG_ID, "There");
    const externalId = `ghg_tenant_${crypto.randomUUID().slice(0, 8)}`;

    const here = await createGhgStatementForRegistryDiscovery(orgCtx, {
      facilityId: facilityHere,
      externalId,
      reportingPeriodEndOn: REPORTING_PERIOD_END,
    });
    const there = await createGhgStatementForRegistryDiscovery(otherCtx, {
      facilityId: facilityThere,
      externalId,
      reportingPeriodEndOn: REPORTING_PERIOD_END,
    });

    expect(here.id).not.toBe(there.id);
    expect(here.organizationId).toBe(TEST_ORG_ID);
    expect(there.organizationId).toBe(OTHER_ORG_ID);

    // Neither tenant can read across the boundary.
    expect(
      await listGhgStatementsForFacility(orgCtx, facilityThere),
    ).toHaveLength(0);
    expect(
      await listGhgStatementsForFacility(otherCtx, facilityHere),
    ).toHaveLength(0);
    expect(
      (await listGhgStatementsForFacility(orgCtx, facilityHere)).map(
        (row) => row.id,
      ),
    ).toEqual([here.id]);
  });
});

describe("registry sync after a shared project is re-pointed", () => {
  it("lets the newly linked facility import a statement the previous facility still holds", async () => {
    const orgCtx = makeTestOrgContext();
    const runId = crypto.randomUUID().slice(0, 8);
    const externalProjectId = `prj_ggs_rp_${runId}`;
    const facilityA = await createFacility(TEST_ORG_ID, "Prev");
    const facilityB = await createFacility(TEST_ORG_ID, "Next");
    await db.insert(certifierProjects).values({
      externalFacilityId: `fcl_test_${facilityA}`,
      organizationId: TEST_ORG_ID,
      facilityId: facilityA,
      provider: "isometric",
      externalProjectId,
    });
    vi.mocked(authServer.getUser).mockResolvedValue({
      id: `test-user-ggs-id-${runId}`,
      email: `ggs-id-${runId}@example.com`,
      name: "Identity Tester",
      emailVerified: true,
      role: "admin",
      createdAt: new Date(),
      updatedAt: new Date(),
    } as never);
    vi.mocked(authServer.requireOrgContext).mockResolvedValue(
      makeTestOrgContext(`test-user-ggs-id-${runId}`),
    );

    const remote = registry.seedGhgStatement({
      projectId: externalProjectId,
      endOn: REPORTING_PERIOD_END,
    });

    // Facility A is alone on the project, so it adopts the statement.
    const firstSync = await reconcileGhgStatementsFromRegistry(facilityA);
    expect(firstSync).toMatchObject({
      success: true,
      data: { reconciledCount: 1, skippedCount: 0 },
    });
    const [statementA] = await listGhgStatementsForFacility(orgCtx, facilityA);
    expect(statementA.metadata).toMatchObject({ remoteExternalId: remote.id });

    // The operator re-points the project: A is unlinked, B takes it over. The
    // local row A already holds must not lock B out (the QA finding).
    await db
      .delete(certifierProjects)
      .where(eq(certifierProjects.facilityId, facilityA));
    await db.insert(certifierProjects).values({
      externalFacilityId: `fcl_test_${facilityB}`,
      organizationId: TEST_ORG_ID,
      facilityId: facilityB,
      provider: "isometric",
      externalProjectId,
    });

    const secondSync = await reconcileGhgStatementsFromRegistry(facilityB);
    expect(secondSync).toMatchObject({
      success: true,
      data: { reconciledCount: 1, skippedCount: 0 },
    });

    const [statementB] = await listGhgStatementsForFacility(orgCtx, facilityB);
    expect(statementB).toBeDefined();
    expect(statementB.id).not.toBe(statementA.id);
    expect(statementB.metadata).toMatchObject({ remoteExternalId: remote.id });

    // Each facility owns its own ledger row for the same remote id, and the
    // facility-scoped lookup resolves each to its own.
    const ledgerA = await getGhgStatementSubmissionForFacility(orgCtx, {
      facilityId: facilityA,
      externalId: remote.id,
    });
    const ledgerB = await getGhgStatementSubmissionForFacility(orgCtx, {
      facilityId: facilityB,
      externalId: remote.id,
    });
    expect(ledgerA?.localEntityId).toBe(statementA.id);
    expect(ledgerB?.localEntityId).toBe(statementB.id);
    expect(ledgerA?.id).not.toBe(ledgerB?.id);
    // A's row survived untouched — importing under B is not a re-home.
    expect(
      (await listGhgStatementsForFacility(orgCtx, facilityA)).map(
        (row) => row.id,
      ),
    ).toEqual([statementA.id]);
  });

  it("counts a statement it declines to import instead of dropping it silently", async () => {
    const runId = crypto.randomUUID().slice(0, 8);
    const externalProjectId = `prj_ggs_sk_${runId}`;
    const owner = await createFacility(TEST_ORG_ID, "Owner");
    const neighbour = await createFacility(TEST_ORG_ID, "Neighbour");
    await db.insert(certifierProjects).values([
      {
        externalFacilityId: `fcl_test_${owner}`,
        organizationId: TEST_ORG_ID,
        facilityId: owner,
        provider: "isometric" as const,
        externalProjectId,
      },
      {
        externalFacilityId: `fcl_test_${neighbour}`,
        organizationId: TEST_ORG_ID,
        facilityId: neighbour,
        provider: "isometric" as const,
        externalProjectId,
      },
    ]);
    const [removal] = await insertRemovalFixture(db, {
        organizationId: TEST_ORG_ID,
        facilityId: owner,
        completedOn: IN_WINDOW_COMPLETED_ON,
      });
    const externalRemovalId = `rmv_ggs_sk_${runId}`;
    await db.insert(certificationSubmissions).values({
      organizationId: TEST_ORG_ID,
      provider: "isometric",
      submissionType: "removal",
      localEntityType: "removal",
      localEntityId: removal.id,
      externalId: externalRemovalId,
      version: 1,
      status: "submitted",
    });
    vi.mocked(authServer.getUser).mockResolvedValue({
      id: `test-user-ggs-sk-${runId}`,
      email: `ggs-sk-${runId}@example.com`,
      name: "Identity Tester",
      emailVerified: true,
      role: "admin",
      createdAt: new Date(),
      updatedAt: new Date(),
    } as never);
    vi.mocked(authServer.requireOrgContext).mockResolvedValue(
      makeTestOrgContext(`test-user-ggs-sk-${runId}`),
    );
    registry.seedGhgStatement({
      projectId: externalProjectId,
      endOn: REPORTING_PERIOD_END,
      ghgEntryIds: [externalRemovalId],
    });

    const result = await reconcileGhgStatementsFromRegistry(neighbour);

    expect(result).toMatchObject({
      success: true,
      data: { reconciledCount: 0, warningCount: 1, skippedCount: 1 },
    });
  });
});

describe("switching projects after syncing a draft GHG Statement", () => {
  const ctx = makeTestOrgContext();

  async function syncDraft() {
    const facilityId = await createFacility(TEST_ORG_ID, "Switch");
    const mapping = {
      facilityId,
      provider: "isometric" as const,
      externalFacilityId: `fcl_test_${facilityId}`,
      externalProjectId: `prj_demo_${facilityId}`,
    };
    await upsertCertifierProject(ctx, mapping);
    const remote = registry.seedGhgStatement({
      projectId: mapping.externalProjectId,
      endOn: REPORTING_PERIOD_END,
      ghgEntryIds: ["rmv_only_in_the_registry"],
    });
    const synced = await reconcileGhgStatementsForFacility(ctx, facilityId);
    expect(synced.reconciledCount).toBe(1);
    const [mirror] = await listGhgStatementsForFacility(ctx, facilityId);
    const submission = await getGhgStatementSubmissionForFacility(ctx, { facilityId, externalId: remote.id });
    expect(submission).toMatchObject({ localEntityId: mirror.id, status: "submitted" });
    return { mapping, remote, mirror, ledgerId: submission!.id, rebind: () => upsertCertifierProject(ctx, {
      ...mapping, externalProjectId: `prj_real_${facilityId}`,
    }) };
  }

  it("detaches the imported draft and saves the new mapping without a registry write", async () => {
    const { mapping, mirror, remote, rebind } = await syncDraft();
    const listRequestsBeforeSwitch = registry.requestCount("GET", "/ghg_statements");
    const projectRequestsBeforeSwitch = registry.requestCount("GET", "/projects");
    try {
      await rebind();
      expect(registry.requestCount("GET", "/ghg_statements")).toBe(listRequestsBeforeSwitch);
      expect(registry.requestCount("GET", "/projects")).toBe(projectRequestsBeforeSwitch);
      expect(await getCertifierProjectByFacility(ctx, mapping.facilityId)).toMatchObject({
        externalProjectId: `prj_real_${mapping.facilityId}`, externalFacilityId: mapping.externalFacilityId,
      });
      expect(await listGhgStatementsForFacility(ctx, mapping.facilityId)).toEqual([]);
      expect(await db.select({ id: certificationSubmissions.id }).from(certificationSubmissions)
        .where(eq(certificationSubmissions.localEntityId, mirror.id))).toEqual([]);
      expect(await db.select({ action: activityEvents.action }).from(activityEvents)
        .where(eq(activityEvents.entityId, mirror.id))).toContainEqual({ action: "deleted" });
      expect(registry.ghgStatements).toContainEqual(remote);
      expect(registry.requests.every((request) => request.method === "GET")).toBe(true);
    } finally {
      await db.delete(certifierSyncEvents).where(eq(certifierSyncEvents.entityId, mirror.id));
    }
  });

  it("switches projects after a detail 404 for an absent statement in a visible project", async () => {
    const { mapping, mirror, remote, rebind } = await syncDraft();
    registry.ghgStatements.splice(registry.ghgStatements.indexOf(remote), 1);
    const firstSwitchRequest = registry.requests.length;
    const listRequestsBeforeSwitch = registry.requestCount("GET", "/ghg_statements");
    const projectRequestsBeforeSwitch = registry.requestCount("GET", "/projects");
    try {
      await expect(rebind()).resolves.toMatchObject({ externalProjectId: `prj_real_${mapping.facilityId}` });
      expect(registry.requests.slice(firstSwitchRequest)).toContainEqual(expect.objectContaining({
        method: "GET", path: `/ghg_statements/${remote.id}`,
      }));
      expect(registry.requestCount("GET", "/ghg_statements")).toBe(listRequestsBeforeSwitch + 1);
      expect(registry.requestCount("GET", "/projects")).toBe(projectRequestsBeforeSwitch + 1);
      expect(await listGhgStatementsForFacility(ctx, mapping.facilityId)).toEqual([]);
      expect(await getGhgStatementSubmissionForFacility(ctx, {
        facilityId: mapping.facilityId, externalId: remote.id,
      })).toBeNull();
    } finally {
      await db.delete(certifierSyncEvents).where(eq(certifierSyncEvents.entityId, mirror.id));
    }
  });

  it.each([
    { listing: "the statement listing fails", listStatus: HTTP_SERVICE_UNAVAILABLE, projectVisible: true,
      code: "registry_unavailable", retryable: true },
    { listing: "the statement listing still contains it", listStatus: null, projectVisible: true,
      code: "registry_read_refused", retryable: false },
    { listing: "the old project and its statement are both hidden", listStatus: null, projectVisible: false,
      code: "registry_read_refused", retryable: false },
  ])("refuses a switch after a detail 404 when $listing", async ({ listStatus, projectVisible, code, retryable }) => {
    const { mapping, mirror, remote, rebind } = await syncDraft();
    const lookup = { facilityId: mapping.facilityId, externalId: remote.id };
    const ledgerBefore = await getGhgStatementSubmissionForFacility(ctx, lookup);
    const listRequestsBeforeSwitch = registry.requestCount("GET", "/ghg_statements");
    const projectRequestsBeforeSwitch = registry.requestCount("GET", "/projects");
    if (projectVisible) {
      registry.failNext(`GET /ghg_statements/${remote.id}`, "reject-before-commit", { status: HTTP_NOT_FOUND });
    } else {
      registry.hideProject(mapping.externalProjectId);
    }
    if (listStatus !== null) {
      registry.failNext("GET /ghg_statements", "reject-before-commit", { status: listStatus });
    } else if (projectVisible) {
      registry.overrideListedGhgStatement(remote.id, {
        status: "AWAITING_VERIFICATION", submitted_at: VERIFIER_SUBMITTED_AT,
      });
    }

    await expect(rebind()).rejects.toMatchObject({
      code, retryable, cause: expect.objectContaining({ status: listStatus ?? HTTP_NOT_FOUND }),
    });
    expect(registry.requestCount("GET", "/ghg_statements")).toBe(listRequestsBeforeSwitch + 1);
    expect(registry.requestCount("GET", "/projects")).toBe(projectRequestsBeforeSwitch + 1);
    expect(await getCertifierProjectByFacility(ctx, mapping.facilityId)).toMatchObject(mapping);
    expect(await listGhgStatementsForFacility(ctx, mapping.facilityId)).toEqual([mirror]);
    expect(await getGhgStatementSubmissionForFacility(ctx, lookup)).toEqual(ledgerBefore);
    expect(registry.ghgStatements).toContainEqual(remote);
  });

  it("detaches the imported draft when the ledger records no external mutation", async () => {
    const { mapping, mirror, ledgerId, rebind } = await syncDraft();
    try {
      await db.update(certificationSubmissions).set({
        metadata: sql`${certificationSubmissions.metadata} || jsonb_build_object(
          ${SUBMISSION_METADATA_KEYS.externalMutation}::text,
          ${SUBMISSION_EXTERNAL_MUTATIONS.none}::text
        )`,
      }).where(eq(certificationSubmissions.id, ledgerId));

      await rebind();
      expect(await getCertifierProjectByFacility(ctx, mapping.facilityId)).toMatchObject({
        externalProjectId: `prj_real_${mapping.facilityId}`, externalFacilityId: mapping.externalFacilityId,
      });
      expect(await listGhgStatementsForFacility(ctx, mapping.facilityId)).toEqual([]);
      expect(await db.select({ id: certificationSubmissions.id }).from(certificationSubmissions)
        .where(eq(certificationSubmissions.id, ledgerId))).toEqual([]);
    } finally {
      await db.delete(certifierSyncEvents).where(eq(certifierSyncEvents.entityId, mirror.id));
    }
  });

  it.each([
    { status: "AWAITING_VERIFICATION", submittedAt: null },
    { status: "AWAITING_VERIFICATION", submittedAt: VERIFIER_SUBMITTED_AT },
    { status: "DRAFT", submittedAt: VERIFIER_SUBMITTED_AT },
  ] as const)(
    "keeps verifier evidence from $status with submitted_at $submittedAt across switch attempts",
    async ({ status, submittedAt }) => {
      const { mapping, mirror, remote, ledgerId, rebind } = await syncDraft();
      const lookup = { facilityId: mapping.facilityId, externalId: remote.id };
      const cached = await getGhgStatementSubmissionForFacility(ctx, lookup);
      expect(cached?.metadata).toMatchObject({ remoteStatus: "DRAFT" });
      expect(cached?.metadata).not.toHaveProperty("submittedToVerifierAt");
      registry.overrideListedGhgStatement(remote.id, { status: "DRAFT", submitted_at: null });
      remote.status = status;
      remote.submitted_at = submittedAt;

      await expect(rebind()).rejects.toMatchObject({ code: "certification_locked" });
      const observed = await getGhgStatementSubmissionForFacility(ctx, lookup);
      expect(observed).toMatchObject({
        id: ledgerId,
        localEntityId: mirror.id,
        metadata: {
          remoteStatus: status,
          ...(submittedAt ? { submittedToVerifierAt: submittedAt } : {}),
        },
      });

      remote.status = "DRAFT";
      remote.submitted_at = null;
      await expect(rebind()).rejects.toMatchObject({ code: "certification_locked" });
      expect(await listGhgStatementsForFacility(ctx, mapping.facilityId))
        .toEqual([expect.objectContaining({ id: mirror.id })]);
      expect(await getGhgStatementSubmissionForFacility(ctx, lookup)).toEqual(observed);
      expect(await getCertifierProjectByFacility(ctx, mapping.facilityId)).toMatchObject(mapping);
    },
  );

  it.each([
    {
      status: HTTP_SERVICE_UNAVAILABLE, code: "registry_unavailable", retryable: true,
      message: "Could not confirm the GHG Statement status with Isometric. The project mapping did not change. Try again.",
    },
    {
      status: HTTP_FORBIDDEN, code: "registry_read_refused", retryable: false,
      message: "Could not confirm the GHG Statement status with Isometric. Check the GHG Statement in Isometric or the registry connection.",
    },
  ])("keeps every local statement and ledger row when a registry refresh returns $status", async ({ status, code, retryable, message }) => {
    const { mapping, remote, rebind } = await syncDraft();
    const other = registry.seedGhgStatement({
      projectId: mapping.externalProjectId,
      endOn: COLLIDING_REPORTING_PERIOD_END,
    });
    await reconcileGhgStatementsForFacility(ctx, mapping.facilityId);
    const listLocal = () => listGhgStatementsForFacility(ctx, mapping.facilityId);
    const listLedger = () => Promise.all([remote, other].map(({ id }) =>
      getGhgStatementSubmissionForFacility(ctx, { facilityId: mapping.facilityId, externalId: id }),
    ));
    const before = await listLocal();
    const ledgerBefore = await listLedger();
    expect(before).toHaveLength(2);
    expect(ledgerBefore).toEqual([
      expect.objectContaining({ externalId: remote.id }),
      expect.objectContaining({ externalId: other.id }),
    ]);
    registry.failNext(`GET /ghg_statements/${other.id}`, "reject-before-commit", { status });

    await expect(rebind()).rejects.toMatchObject({
      code, message, retryable, cause: expect.objectContaining({ status }),
    });
    expect(await listLocal()).toEqual(before);
    expect(await listLedger()).toEqual(ledgerBefore);
    expect(await getCertifierProjectByFacility(ctx, mapping.facilityId)).toMatchObject(mapping);
  });

  it.each(["id", "project_id"] as const)(
    "refuses a mismatched registry %s and saves verifier evidence from a valid sibling",
    async (field) => {
      const { mapping, remote, rebind } = await syncDraft();
      const other = registry.seedGhgStatement({
        projectId: mapping.externalProjectId,
        endOn: COLLIDING_REPORTING_PERIOD_END,
      });
      await reconcileGhgStatementsForFacility(ctx, mapping.facilityId);
      remote.status = "AWAITING_VERIFICATION";
      remote.submitted_at = VERIFIER_SUBMITTED_AT;
      const handle = registry.handle.bind(registry);
      vi.spyOn(registry, "handle").mockImplementation(async (...args) => {
        const [method, path] = args;
        const result = await handle(...args);
        return method === "GET" && path === `/ghg_statements/${other.id}`
          ? { ...other, [field]: "unexpected_registry_id" }
          : result;
      });

      await expect(rebind()).rejects.toMatchObject({ code: "registry_read_refused", retryable: false });
      expect(await getGhgStatementSubmissionForFacility(ctx, {
        facilityId: mapping.facilityId, externalId: remote.id,
      })).toMatchObject({
        metadata: { remoteStatus: "AWAITING_VERIFICATION", submittedToVerifierAt: VERIFIER_SUBMITTED_AT },
      });
      expect(await getCertifierProjectByFacility(ctx, mapping.facilityId)).toMatchObject(mapping);
    },
  );

  it("keeps a returned draft after syncing verifier status without a submission timestamp", async () => {
    const { mapping, mirror, remote, ledgerId, rebind } = await syncDraft();
    const lookup = { facilityId: mapping.facilityId, externalId: remote.id };
    remote.status = "AWAITING_VERIFICATION";
    remote.submitted_at = null;
    await reconcileGhgStatementsForFacility(ctx, mapping.facilityId);
    expect((await getGhgStatementSubmissionForFacility(ctx, lookup))?.metadata)
      .toMatchObject({ remoteStatus: "AWAITING_VERIFICATION" });

    remote.status = "DRAFT";
    await reconcileGhgStatementsForFacility(ctx, mapping.facilityId);
    const returned = await getGhgStatementSubmissionForFacility(ctx, lookup);
    expect(returned?.metadata).toMatchObject({ remoteStatus: "DRAFT" });
    expect(returned?.metadata).not.toHaveProperty("submittedToVerifierAt");

    await expect(rebind()).rejects.toMatchObject({ code: "certification_locked" });
    expect(await getGhgStatementSubmissionForFacility(ctx, lookup)).toMatchObject({ id: ledgerId, localEntityId: mirror.id });
    expect(await getCertifierProjectByFacility(ctx, mapping.facilityId)).toMatchObject(mapping);
  });

  it("keeps an imported draft when it has since been submitted to a verifier", async () => {
    const { mapping, mirror, remote, rebind } = await syncDraft();
    // A verifier return changes the remote status back to DRAFT, while Noma
    // retains the earlier submission timestamp across registry refreshes.
    await db.update(certificationSubmissions).set({
      metadata: sql`metadata || jsonb_build_object('submittedToVerifierAt', now())`,
    }).where(eq(certificationSubmissions.localEntityId, mirror.id));

    await expect(rebind()).rejects.toThrow(/Cannot change certifier project/);
    expect(await getGhgStatementSubmissionForFacility(ctx, {
      facilityId: mapping.facilityId, externalId: remote.id,
    })).toMatchObject({ localEntityId: mirror.id });
  });

  it("retains the draft when an external verifier report was attached to its ledger row", async () => {
    const { mapping, remote, mirror, ledgerId, rebind } = await syncDraft();
    const [report] = await db.insert(documents).values({
      organizationId: TEST_ORG_ID,
      entityType: "ghgStatement",
      entityId: ledgerId,
      documentType: "pdf",
      fileName: "statement.pdf",
      fileUrl: "https://example.com/statement.pdf",
      metadata: { kind: "external_ghg_statement_report" },
    }).returning({ id: documents.id });
    try {
      await expect(rebind()).rejects.toThrow(/Cannot change certifier project/);
      expect(await getGhgStatementSubmissionForFacility(ctx, {
        facilityId: mapping.facilityId, externalId: remote.id,
      })).toMatchObject({ id: ledgerId, localEntityId: mirror.id });
    } finally {
      await db.delete(documents).where(eq(documents.id, report.id));
    }
  });

  it("retains the draft when an earlier outbound verifier request failed", async () => {
    const { mapping, remote, mirror, rebind } = await syncDraft();
    await appendSyncEvent(ctx, {
      provider: "isometric", entityType: "ghgStatement", entityId: mirror.id,
      operation: "ghg_statement:submit", status: "failed",
    });

    await expect(rebind()).rejects.toThrow(/Cannot change certifier project/);
    expect(await getGhgStatementSubmissionForFacility(ctx, {
      facilityId: mapping.facilityId, externalId: remote.id,
    })).toMatchObject({ localEntityId: mirror.id });
  });

  it.each(["removal", "ghgStatement"] as const)(
    "retains the mapping and its imported draft alongside a submitted %s",
    async (kind) => {
      const { mapping, remote, mirror, rebind } = await syncDraft();
      const owner = { facilityId: mapping.facilityId, organizationId: TEST_ORG_ID };
      const [submitted] = kind === "removal"
        ? await insertRemovalFixture(db, owner)
        : await db.insert(certifierGhgStatements).values({
          ...owner, reportingPeriodEndOn: COLLIDING_REPORTING_PERIOD_END,
        }).returning();
      await db.insert(certificationSubmissions).values({
        organizationId: TEST_ORG_ID, provider: "isometric", localEntityType: kind,
        localEntityId: submitted.id, submissionType: kind === "removal" ? "removal" : GHG_STATEMENT_SUBMISSION_TYPE,
        status: "submitted", externalId: `external_${submitted.id}`,
        // A genuine operator-created statement can also still be DRAFT in Isometric.
        metadata: kind === "ghgStatement" ? { remoteStatus: "DRAFT" } : null,
      });

      await expect(rebind()).rejects.toThrow(/Cannot change certifier project/);
      expect(await getCertifierProjectByFacility(ctx, mapping.facilityId)).toMatchObject(mapping);
      expect(await getGhgStatementSubmissionForFacility(ctx, {
        facilityId: mapping.facilityId, externalId: remote.id,
      })).toMatchObject({ localEntityId: mirror.id });
    },
  );
});
