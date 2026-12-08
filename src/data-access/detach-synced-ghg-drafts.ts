import { and, eq, inArray, isNotNull, isNull, ne, notExists, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db, type DbTransaction } from "@/db";
import {
  CERTIFIER_GHG_STATEMENT_REMOTE_EXTERNAL_ID_METADATA_KEY,
  certificationSubmissions as ledger,
  certifierGhgStatementReports as reports,
  certifierGhgStatements as statements,
  certifierRemovals as removals,
  certifierSyncEvents as events,
} from "@/db/schema/certification";
import { documents } from "@/db/schema/documentation";
import type { OrgContext } from "@/lib/auth/server";
import {
  SUBMISSION_EXTERNAL_MUTATIONS,
  SUBMISSION_METADATA_KEYS,
} from "@/lib/certification/submission-metadata";
import { readGhgDraftsSettled } from "@/lib/certification/read-ghg-drafts-settled";
import { REGISTRY_DISCOVERY_SOURCE } from "@/lib/certification/submission-source";
import { DomainError } from "@/lib/domain-errors";
import { IsometricApiError, isRetryableIsometricReadError } from "@/lib/isometric/client";
import { isMissingIsometricResource, loggableErrorName } from "@/lib/isometric/error-utils";
import { getGhgStatement, listGhgStatementsForProject, type GhgStatement } from "@/lib/isometric/ghg-statements";
import { listProjects } from "@/lib/isometric/projects";
import {
  GHG_STATEMENT_ENTITY_TYPE,
  GHG_STATEMENT_SUBMISSION_TYPE,
  GHG_STATEMENT_SYNC_OPERATION,
  ISOMETRIC_PROVIDER,
} from "@/lib/isometric/utils/constants";
import { logger } from "@/lib/log";
import { recordActivity } from "./activity-events";
import { resolveIsometricClient } from "./certifier-credentials";
import { applyGhgRemoteState } from "./certifier-ghg-remote-state";
import { requireOrgScope } from "./utils";

const GHG_STATEMENT_DRAFT_STATUS = "DRAFT";
// A null remote means the statement was absent from a project visible to the client.
type RefreshedGhgDraft = { externalId: string; remote: GhgStatement | null };
type RefreshedGhgDrafts = ReadonlyMap<string, RefreshedGhgDraft>;

async function findDetachableGhgDrafts(
  ctx: OrgContext, facilityId: string, externalProjectId: string, tx?: DbTransaction,
) {
  requireOrgScope(ctx);
  const org = ctx.organizationId;
  const statementScope = and(
    eq(statements.organizationId, org), eq(statements.facilityId, facilityId),
    eq(statements.provider, ISOMETRIC_PROVIDER),
  );
  // Report preparation locks the statement before inserting a report. Acquire
  // that lock first so the following read includes any newly committed report.
  const lockedStatements = tx
    ? await tx.select({ id: statements.id }).from(statements).where(statementScope).for("update")
    : undefined;
  if (lockedStatements?.length === 0) return [];

  const executor = tx ?? db;
  const history = alias(ledger, "other_version");
  const query = executor.select({
    id: ledger.id, status: ledger.status, statementId: ledger.localEntityId, externalId: sql<string>`${ledger.externalId}`,
  })
    .from(ledger)
    .innerJoin(statements, and(
      statementScope, eq(statements.id, ledger.localEntityId),
      sql`${statements.metadata}->>${CERTIFIER_GHG_STATEMENT_REMOTE_EXTERNAL_ID_METADATA_KEY} = ${ledger.externalId}`,
    ))
    .where(and(
      eq(ledger.organizationId, org), eq(ledger.provider, ISOMETRIC_PROVIDER),
      eq(ledger.localEntityType, GHG_STATEMENT_ENTITY_TYPE), eq(ledger.submissionType, GHG_STATEMENT_SUBMISSION_TYPE),
      lockedStatements && inArray(ledger.localEntityId, lockedStatements.map(row => row.id)),
      eq(ledger.status, "submitted"), isNotNull(ledger.externalId), isNull(ledger.lockedAt),
      sql`${ledger.payloadSnapshot} #>> '{semantic,source}' = ${REGISTRY_DISCOVERY_SOURCE}`,
      sql`${ledger.payloadSnapshot} #>> '{semantic,projectId}' = ${externalProjectId}`,
      sql`${ledger.payloadSnapshot} #>> '{semantic,externalId}' = ${ledger.externalId}`,
      sql`${ledger.metadata}->>${SUBMISSION_METADATA_KEYS.remoteStatus} = ${GHG_STATEMENT_DRAFT_STATUS}`,
      sql`${ledger.metadata}->>${SUBMISSION_METADATA_KEYS.submittedToVerifierAt} is null`,
      sql`${ledger.metadata}->>${SUBMISSION_METADATA_KEYS.seenByVerifier} is null`,
      sql`(${ledger.metadata}->>${SUBMISSION_METADATA_KEYS.externalMutation} is null
        or ${ledger.metadata}->>${SUBMISSION_METADATA_KEYS.externalMutation} = ${SUBMISSION_EXTERNAL_MUTATIONS.none})`,
      notExists(executor.select({ id: history.id }).from(history).where(and(
        eq(history.organizationId, org), eq(history.provider, ledger.provider),
        eq(history.localEntityType, ledger.localEntityType), eq(history.localEntityId, ledger.localEntityId),
        ne(history.id, ledger.id),
      ))),
      notExists(executor.select({ id: removals.id }).from(removals).where(and(
        eq(removals.organizationId, org), eq(removals.ghgStatementId, ledger.localEntityId),
      ))),
      notExists(executor.select({ id: reports.id }).from(reports).where(and(
        eq(reports.organizationId, org), eq(reports.ghgStatementId, ledger.localEntityId),
      ))),
      // External report URLs also create a document before the verifier request.
      notExists(executor.select({ id: documents.id }).from(documents).where(and(
        eq(documents.organizationId, org), eq(documents.entityType, GHG_STATEMENT_ENTITY_TYPE),
        eq(documents.entityId, ledger.id),
      ))),
      notExists(executor.select({ id: events.id }).from(events).where(and(
        eq(events.organizationId, org), eq(events.provider, ledger.provider),
        eq(events.entityType, GHG_STATEMENT_ENTITY_TYPE), eq(events.entityId, sql<string>`${ledger.localEntityId}::text`),
        ne(events.operation, GHG_STATEMENT_SYNC_OPERATION),
      ))),
    ));
  return tx ? query.for("update") : query;
}

function isRetryableRegistryRefreshFailure(error: unknown): boolean {
  return error instanceof IsometricApiError && isRetryableIsometricReadError(error);
}

/** The first failure that is not worth retrying, else the first failure; `reasons` is not empty. */
function pickRefreshFailure(reasons: unknown[]): unknown {
  return reasons.find((reason) => !isRetryableRegistryRefreshFailure(reason)) ?? reasons[0];
}

function registryRefreshFailure(ctx: OrgContext, facilityId: string, error: unknown): DomainError {
  logger.warn({
    organizationId: ctx.organizationId,
    facilityId,
    errorName: loggableErrorName(error),
  }, "GHG Statement mapping refresh failed");
  if (isRetryableRegistryRefreshFailure(error)) {
    return new DomainError(
      "registry_unavailable",
      "Could not confirm the GHG Statement status with Isometric. The project mapping did not change. Try again.",
      { retryable: true, cause: error },
    );
  }
  if (error instanceof IsometricApiError && error.code === "not_configured") {
    return new DomainError("registry_not_configured", error.message, { cause: error });
  }
  return new DomainError(
    "registry_read_refused",
    "Could not confirm the GHG Statement status with Isometric. Check the GHG Statement in Isometric or the registry connection.",
    { cause: error },
  );
}

/** Refresh under the mapping's advisory locks, before taking row locks. */
export async function refreshDetachableGhgDrafts(
  ctx: OrgContext, facilityId: string, externalProjectId: string,
): Promise<RefreshedGhgDrafts> {
  requireOrgScope(ctx);
  const mirrors = await findDetachableGhgDrafts(ctx, facilityId, externalProjectId);
  const refreshed = new Map<string, RefreshedGhgDraft>();
  if (!mirrors.length) return refreshed;

  const client = await resolveIsometricClient(ctx).catch((error: unknown) => {
    throw registryRefreshFailure(ctx, facilityId, error);
  });
  let registryListings: Promise<{ projectVisible: boolean; statementIds: Set<string> }> | undefined;
  const reads = await readGhgDraftsSettled(mirrors, async (mirror) => {
    try {
      const remote = await getGhgStatement(client, mirror.externalId);
      if (remote.id !== mirror.externalId || remote.project_id !== externalProjectId) {
        throw new Error("Isometric returned an unexpected GHG Statement or project ID");
      }
      return [mirror, remote] as const;
    } catch (error) {
      if (!isMissingIsometricResource(error, null, mirror.externalId)) throw error;
      // The statement listing is account-wide, so absence is only meaningful for a visible project.
      // Wait for both listings before the mapping locks can be released.
      registryListings ??= Promise.allSettled([
        listProjects(client),
        listGhgStatementsForProject(client, externalProjectId),
      ]).then(([projects, statements]) => {
        if (projects.status === "fulfilled" && statements.status === "fulfilled") {
          return {
            projectVisible: projects.value.some(({ id }) => id === externalProjectId),
            statementIds: new Set(statements.value.map(({ id }) => id)),
          };
        }
        throw pickRefreshFailure([projects, statements].flatMap((listing) => listing.status === "rejected" ? [listing.reason] : []));
      });
      const { projectVisible, statementIds } = await registryListings;
      if (!projectVisible || statementIds.has(mirror.externalId)) throw error;
      return [mirror, null] as const;
    }
  });
  for (const read of reads) {
    if (read.status !== "fulfilled") continue;
    const [mirror, remote] = read.value;
    if (remote && (remote.status !== GHG_STATEMENT_DRAFT_STATUS || remote.submitted_at !== null)) {
      // Keep verifier evidence even if the mapping change is refused.
      await applyGhgRemoteState(ctx, mirror, remote);
    }
    refreshed.set(mirror.id, { externalId: mirror.externalId, remote });
  }
  const failedReads = reads.flatMap((read) => read.status === "rejected" ? [read.reason] : []);
  if (failedReads.length) throw registryRefreshFailure(ctx, facilityId, pickRefreshFailure(failedReads));
  return refreshed;
}

/** Called inside the mapping transaction, after the registry refresh. The
 * ordinary mapping guard rolls back the detach if a blocker remains. */
export async function detachSyncedGhgDrafts(
  ctx: OrgContext, tx: DbTransaction, facilityId: string, externalProjectId: string,
  refreshed: RefreshedGhgDrafts,
): Promise<void> {
  requireOrgScope(ctx);
  if (refreshed.size === 0) return;
  const org = ctx.organizationId;
  const candidates = await findDetachableGhgDrafts(ctx, facilityId, externalProjectId, tx);
  const mirrors = candidates.filter(({ id, externalId }) => {
    const draft = refreshed.get(id);
    if (draft?.externalId !== externalId) return false;
    const { remote } = draft;
    return remote === null || (remote.id === externalId && remote.project_id === externalProjectId &&
      remote.status === GHG_STATEMENT_DRAFT_STATUS && remote.submitted_at === null);
  });
  if (!mirrors.length) return;
  for (const { statementId } of mirrors) {
    await recordActivity(ctx, tx, {
      facilityId, entityType: "ghg_statement", entityId: statementId,
      action: "deleted", source: "form",
    });
  }
  await tx.delete(ledger).where(and(eq(ledger.organizationId, org), inArray(ledger.id, mirrors.map(row => row.id))));
  await tx.delete(statements).where(and(eq(statements.organizationId, org), inArray(statements.id, mirrors.map(row => row.statementId))));
}
