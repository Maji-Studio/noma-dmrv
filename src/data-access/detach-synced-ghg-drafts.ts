import { and, eq, inArray, isNotNull, isNull, ne, notExists, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { DbTransaction } from "@/db";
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
import { REGISTRY_DISCOVERY_SOURCE } from "@/lib/certification/submission-source";
import {
  GHG_STATEMENT_ENTITY_TYPE,
  GHG_STATEMENT_SUBMISSION_TYPE,
  GHG_STATEMENT_SYNC_OPERATION,
  ISOMETRIC_PROVIDER,
} from "@/lib/isometric/utils/constants";
import { recordActivity } from "./activity-events";
import { requireOrgScope } from "./utils";

const GHG_STATEMENT_DRAFT_STATUS = "DRAFT";

/** Called under the facility durability lock, inside the mapping transaction.
 * The ordinary mapping guard runs afterwards. Any remaining blocker rolls back
 * the detach along with the project change. Never changes the remote statement.
 */
export async function detachSyncedGhgDrafts(
  ctx: OrgContext, tx: DbTransaction, facilityId: string, externalProjectId: string,
): Promise<void> {
  requireOrgScope(ctx);
  const org = ctx.organizationId;
  // Report preparation locks the statement before inserting a report. Acquire
  // that lock first so the following read includes any newly committed report.
  const local = await tx.select({ id: statements.id }).from(statements).where(and(
    eq(statements.organizationId, org), eq(statements.facilityId, facilityId),
    eq(statements.provider, ISOMETRIC_PROVIDER),
  )).for("update");
  if (!local.length) return;

  const history = alias(ledger, "other_version");
  const mirrors = await tx.select({ id: ledger.id, statementId: ledger.localEntityId })
    .from(ledger)
    .innerJoin(statements, and(
      eq(statements.organizationId, org), eq(statements.id, ledger.localEntityId),
      sql`${statements.metadata}->>${CERTIFIER_GHG_STATEMENT_REMOTE_EXTERNAL_ID_METADATA_KEY} = ${ledger.externalId}`,
    ))
    .where(and(
      eq(ledger.organizationId, org), eq(ledger.provider, ISOMETRIC_PROVIDER),
      eq(ledger.localEntityType, GHG_STATEMENT_ENTITY_TYPE), eq(ledger.submissionType, GHG_STATEMENT_SUBMISSION_TYPE),
      inArray(ledger.localEntityId, local.map(row => row.id)),
      eq(ledger.status, "submitted"), isNotNull(ledger.externalId), isNull(ledger.lockedAt),
      sql`${ledger.payloadSnapshot} #>> '{semantic,source}' = ${REGISTRY_DISCOVERY_SOURCE}`,
      sql`${ledger.payloadSnapshot} #>> '{semantic,projectId}' = ${externalProjectId}`,
      sql`${ledger.payloadSnapshot} #>> '{semantic,externalId}' = ${ledger.externalId}`,
      sql`${ledger.metadata}->>${SUBMISSION_METADATA_KEYS.remoteStatus} = ${GHG_STATEMENT_DRAFT_STATUS}`,
      sql`${ledger.metadata}->>${SUBMISSION_METADATA_KEYS.submittedToVerifierAt} is null`,
      sql`(${ledger.metadata}->>${SUBMISSION_METADATA_KEYS.externalMutation} is null
        or ${ledger.metadata}->>${SUBMISSION_METADATA_KEYS.externalMutation} = ${SUBMISSION_EXTERNAL_MUTATIONS.none})`,
      notExists(tx.select({ id: history.id }).from(history).where(and(
        eq(history.organizationId, org), eq(history.provider, ledger.provider),
        eq(history.localEntityType, ledger.localEntityType), eq(history.localEntityId, ledger.localEntityId),
        ne(history.id, ledger.id),
      ))),
      notExists(tx.select({ id: removals.id }).from(removals).where(and(
        eq(removals.organizationId, org), eq(removals.ghgStatementId, ledger.localEntityId),
      ))),
      notExists(tx.select({ id: reports.id }).from(reports).where(and(
        eq(reports.organizationId, org), eq(reports.ghgStatementId, ledger.localEntityId),
      ))),
      // External report URLs also create a document before the verifier request.
      notExists(tx.select({ id: documents.id }).from(documents).where(and(
        eq(documents.organizationId, org), eq(documents.entityType, GHG_STATEMENT_ENTITY_TYPE),
        eq(documents.entityId, ledger.id),
      ))),
      notExists(tx.select({ id: events.id }).from(events).where(and(
        eq(events.organizationId, org), eq(events.provider, ledger.provider),
        eq(events.entityType, GHG_STATEMENT_ENTITY_TYPE), eq(events.entityId, sql<string>`${ledger.localEntityId}::text`),
        ne(events.operation, GHG_STATEMENT_SYNC_OPERATION),
      ))),
    )).for("update");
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
