import { and, eq, inArray, isNotNull } from "drizzle-orm";
import type { DbTransaction } from "@/db";
import { creditBatches, creditBatchProductionRuns, productionRuns, samples } from "@/db/schema";
import type { OrgContext } from "@/lib/auth/server";
import type { RecordLockHolder } from "@/lib/record-lock";
import type { CertifiedLineageTarget } from "./certification-lineage-guards";
import { failedRunEmissionBatchCondition } from "./failed-run-emission-predicate";
import { requireOrgScope } from "./utils";

/** Hand-set holders have no Removal lineage. Resolve batch, sample and member run targets in sets. */
export async function readCertifiedBatchHolders(
  ctx: OrgContext, tx: Pick<DbTransaction, "select">, targets: readonly CertifiedLineageTarget[],
) {
  requireOrgScope(ctx);
  const holders = new Map<string, RecordLockHolder>();
  const columns = { id: creditBatches.id, label: creditBatches.code };
  const scope = and(eq(creditBatches.organizationId, ctx.organizationId), isNotNull(creditBatches.certifiedAt));
  for (const kind of ["creditBatch", "sample", "productionRun"] as const) {
    const ids = targets.filter(target => target.entityType === kind).map(target => target.entityId);
    if (!ids.length) continue;
    const rows = kind === "creditBatch"
      ? await tx.select({ ...columns, target: creditBatches.id }).from(creditBatches)
        .where(and(scope, inArray(creditBatches.id, ids)))
      : kind === "sample"
      ? await tx.select({ ...columns, target: samples.id }).from(creditBatches)
        .innerJoin(samples, and(eq(samples.organizationId, ctx.organizationId), eq(samples.creditBatchId, creditBatches.id)))
        .where(and(scope, inArray(samples.id, ids)))
      : await tx.select({ ...columns, target: creditBatchProductionRuns.productionRunId }).from(creditBatches)
        .innerJoin(creditBatchProductionRuns, and(eq(creditBatchProductionRuns.organizationId, ctx.organizationId),
          eq(creditBatchProductionRuns.creditBatchId, creditBatches.id)))
        .where(and(scope, inArray(creditBatchProductionRuns.productionRunId, ids)))
        .unionAll(tx.select({ ...columns, target: productionRuns.id }).from(creditBatches)
          .innerJoin(productionRuns, failedRunEmissionBatchCondition(ctx))
          .where(and(eq(productionRuns.organizationId, ctx.organizationId), isNotNull(creditBatches.certifiedAt), inArray(productionRuns.id, ids))));
    for (const row of rows) holders.set(`${kind}:${row.target}`, { kind: "creditBatch", id: row.id, label: row.label });
  }
  return holders;
}
