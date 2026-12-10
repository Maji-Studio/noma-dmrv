import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db, type DbTransaction } from "@/db";
import { creditBatchApplications, creditBatches } from "@/db/schema";
import { certifierRemovals } from "@/db/schema/certification";
import type { OrgContext } from "@/lib/auth/server";
import { requireOrgScope } from "./utils";

export interface CreditBatchCertificationLink {
  id: string;
  facilityId: string;
  certifiedAt: Date | null;
  removalTemplateId: string | null;
  removalId: string | null;
  removalCode: string | null;
  productionEmissionsClaimedByRemovalId: string | null;
  productionEmissionsClaimReservedBySubmissionId: string | null;
  ghgStatementId: string | null;
  removalStartedOn: string | null;
  removalCompletedOn: string | null;
  removalCreatedAt: Date | null;
}

export async function listCreditBatchCertificationLinks(
  ctx: OrgContext,
  batchIds: string[],
  executor: typeof db | DbTransaction = db,
): Promise<CreditBatchCertificationLink[]> {
  requireOrgScope(ctx);
  if (batchIds.length === 0) return [];

  const rows = await executor
    .selectDistinct({
      id: creditBatches.id,
      facilityId: creditBatches.facilityId,
      certifiedAt: creditBatches.certifiedAt,
      removalTemplateId: creditBatches.removalTemplateId,
      removalId: creditBatchApplications.removalId,
      removalCode: certifierRemovals.code,
      productionEmissionsClaimedByRemovalId: creditBatches.productionEmissionsClaimedByRemovalId,
      productionEmissionsClaimReservedBySubmissionId: creditBatches.productionEmissionsClaimReservedBySubmissionId,
      ghgStatementId: certifierRemovals.ghgStatementId,
      removalStartedOn: certifierRemovals.startedOn,
      removalCompletedOn: certifierRemovals.completedOn,
      removalCreatedAt: certifierRemovals.createdAt,
      removalSortId: certifierRemovals.id,
    })
    .from(creditBatches)
    .leftJoin(
      creditBatchApplications,
      and(
        eq(creditBatchApplications.creditBatchId, creditBatches.id),
        eq(creditBatchApplications.organizationId, ctx.organizationId),
      ),
    )
    .leftJoin(
      certifierRemovals,
      and(
        eq(creditBatchApplications.removalId, certifierRemovals.id),
        eq(certifierRemovals.organizationId, ctx.organizationId),
      ),
    )
    .where(
      and(
        inArray(creditBatches.id, batchIds),
        eq(creditBatches.organizationId, ctx.organizationId),
      ),
    )
    .orderBy(
      sql`${certifierRemovals.createdAt} desc nulls last`,
      desc(certifierRemovals.id),
    );
  return rows.map((row) => ({
    id: row.id,
    facilityId: row.facilityId,
    certifiedAt: row.certifiedAt,
    removalTemplateId: row.removalTemplateId,
    removalId: row.removalId,
    removalCode: row.removalCode,
    productionEmissionsClaimedByRemovalId: row.productionEmissionsClaimedByRemovalId,
    productionEmissionsClaimReservedBySubmissionId: row.productionEmissionsClaimReservedBySubmissionId,
    ghgStatementId: row.ghgStatementId,
    removalStartedOn: row.removalStartedOn,
    removalCompletedOn: row.removalCompletedOn,
    removalCreatedAt: row.removalCreatedAt,
  }));
}
