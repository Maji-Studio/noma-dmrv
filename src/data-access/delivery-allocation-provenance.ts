import { db, type DbTransaction } from "@/db";
import { applicationOutputAllocations, applications, biocharProducts, biocharProductSourceAllocations, creditBatchApplications, deliveryLines, deliveries, outputStockAllocations, outputStockRunAllocations, productionRuns, storageLocations } from "@/db/schema";
import type { OrgContext } from "@/lib/auth/server";
import { KG_PER_TONNE, tonnesToKg } from "@/lib/calculations/unit-conversions";
import { SafeError } from "@/lib/errors";
import { and, eq, inArray, isNotNull, ne, sql, sum } from "drizzle-orm";
import { allocateApplicationShares, GRAMS_PER_KG, massGrams, splitGrams, type DeliveryRunShare } from "./delivery-allocation-math";
import { requireOrgScope } from "./utils";

/** Net signed effects, aggregated BEFORE joining runs so wet mass is never multiplied. */
export function deliveryProductAllocations(ctx: OrgContext, executor: typeof db | DbTransaction = db) {
  requireOrgScope(ctx);
  return executor.select({
    deliveryId: deliveryLines.deliveryId,
    deliveryLineId: outputStockAllocations.deliveryLineId,
    biocharProductId: outputStockAllocations.biocharProductId,
    dryMassKg: sql<number>`sum(${outputStockAllocations.dryMassKg})`.mapWith(Number).as("dry_mass_kg"),
    wetMassKg: sql<number>`sum(${outputStockAllocations.wetMassKg})`.mapWith(Number).as("wet_mass_kg"),
  }).from(outputStockAllocations)
    .innerJoin(deliveryLines, and(eq(deliveryLines.id, outputStockAllocations.deliveryLineId), eq(deliveryLines.organizationId, ctx.organizationId), eq(deliveryLines.storageLocationId, outputStockAllocations.sourceStorageLocationId)))
    .innerJoin(deliveries, and(eq(deliveries.id, deliveryLines.deliveryId), eq(deliveries.organizationId, ctx.organizationId)))
    .innerJoin(storageLocations, and(eq(storageLocations.id, outputStockAllocations.sourceStorageLocationId), eq(storageLocations.organizationId, ctx.organizationId), eq(storageLocations.facilityId, deliveries.facilityId)))
    .innerJoin(biocharProducts, and(eq(biocharProducts.id, outputStockAllocations.biocharProductId), eq(biocharProducts.organizationId, ctx.organizationId), eq(biocharProducts.facilityId, deliveries.facilityId)))
    .where(eq(outputStockAllocations.organizationId, ctx.organizationId))
    .groupBy(deliveryLines.deliveryId, outputStockAllocations.deliveryLineId, outputStockAllocations.biocharProductId)
    .having(sql`sum(${outputStockAllocations.dryMassKg}) > 0 or sum(${outputStockAllocations.wetMassKg}) > 0`)
    .as("delivery_product_allocations");
}

export async function getDeliveryLineAllocationProvenance(ctx: OrgContext, deliveryLineIds: string[], executor: typeof db | DbTransaction = db): Promise<DeliveryRunShare[]> {
  requireOrgScope(ctx);
  if (!deliveryLineIds.length) return [];
  if (executor === db) return db.transaction(tx => getDeliveryLineAllocationProvenance(ctx, deliveryLineIds, tx), { isolationLevel: "repeatable read", accessMode: "read only" });
  const layers = deliveryProductAllocations(ctx, executor);
  const layerRows = await executor.select({ deliveryLineId: layers.deliveryLineId, biocharProductId: layers.biocharProductId, dryMassKg: layers.dryMassKg, wetMassKg: layers.wetMassKg })
    .from(layers)
    .innerJoin(deliveries, and(eq(deliveries.id, layers.deliveryId), eq(deliveries.organizationId, ctx.organizationId)))
    .innerJoin(biocharProducts, and(eq(biocharProducts.id, layers.biocharProductId), eq(biocharProducts.organizationId, ctx.organizationId), eq(biocharProducts.facilityId, deliveries.facilityId)))
    .where(inArray(layers.deliveryLineId, deliveryLineIds));
  const runs = await executor.select({ deliveryLineId: outputStockAllocations.deliveryLineId, biocharProductId: outputStockAllocations.biocharProductId,
    productionRunId: outputStockRunAllocations.productionRunId,
    dryMassKg: sql<number>`sum(${outputStockRunAllocations.dryMassKg})`.mapWith(Number),
  }).from(outputStockAllocations)
    .innerJoin(outputStockRunAllocations, and(eq(outputStockRunAllocations.allocationId, outputStockAllocations.id), eq(outputStockRunAllocations.organizationId, ctx.organizationId)))
    .innerJoin(deliveryLines, and(eq(deliveryLines.id, outputStockAllocations.deliveryLineId), eq(deliveryLines.organizationId, ctx.organizationId), eq(deliveryLines.storageLocationId, outputStockAllocations.sourceStorageLocationId)))
    .innerJoin(deliveries, and(eq(deliveries.id, deliveryLines.deliveryId), eq(deliveries.organizationId, ctx.organizationId)))
    .innerJoin(productionRuns, and(eq(productionRuns.id, outputStockRunAllocations.productionRunId), eq(productionRuns.organizationId, ctx.organizationId), eq(productionRuns.facilityId, deliveries.facilityId)))
    .where(and(eq(outputStockAllocations.organizationId, ctx.organizationId), inArray(outputStockAllocations.deliveryLineId, deliveryLineIds)))
    .groupBy(outputStockAllocations.deliveryLineId, outputStockAllocations.biocharProductId, outputStockRunAllocations.productionRunId)
    .having(sql`sum(${outputStockRunAllocations.dryMassKg}) >= 0`);
  const zeroDryProducts = layerRows.filter(l => massGrams(l.dryMassKg) === 0).map(l => l.biocharProductId!);
  // Exact physical residual can carry wet mass after its last dry gram was
  // already attributed. Preserve those source identities using frozen weights.
  const zeroDrySources = zeroDryProducts.length ? await executor.select().from(biocharProductSourceAllocations)
    .where(and(eq(biocharProductSourceAllocations.organizationId, ctx.organizationId), inArray(biocharProductSourceAllocations.biocharProductId, zeroDryProducts))) : [];
  const totals = await executor.select({ id: deliveryLines.id, wetMassKg: deliveryLines.deliveredWetMassKg, dryMassKg: deliveryLines.massDryKg }).from(deliveryLines)
    .where(and(eq(deliveryLines.organizationId, ctx.organizationId), inArray(deliveryLines.id, deliveryLineIds)));
  if (totals.length !== new Set(deliveryLineIds).size) throw new SafeError("Delivery not found in this organization.");
  for (const delivery of totals) {
    const shares = layerRows.filter(layer => layer.deliveryLineId === delivery.id);
    if (!shares.length || delivery.wetMassKg == null || delivery.dryMassKg == null ||
      shares.reduce((sum, layer) => sum + massGrams(layer.wetMassKg), 0) !== massGrams(delivery.wetMassKg) ||
      shares.reduce((sum, layer) => sum + massGrams(layer.dryMassKg), 0) !== massGrams(delivery.dryMassKg)) {
      throw new SafeError("Saved delivery allocations do not match the shipment totals.");
    }
  }
  return layerRows.sort((a, b) => `${a.deliveryLineId}:${a.biocharProductId}`.localeCompare(`${b.deliveryLineId}:${b.biocharProductId}`)).flatMap(layer => {
    const sources = runs.filter(r => r.deliveryLineId === layer.deliveryLineId && r.biocharProductId === layer.biocharProductId).sort((a, b) => a.productionRunId.localeCompare(b.productionRunId));
    if (sources.reduce((sum, r) => sum + massGrams(r.dryMassKg), 0) !== massGrams(layer.dryMassKg)) throw new SafeError("Saved delivery source allocations do not balance.");
    if (!sources.length || sources.some(r => r.dryMassKg < 0)) throw new SafeError("Saved delivery source provenance is missing.");
    const wetWeights = massGrams(layer.dryMassKg) > 0 ? sources.map(r => massGrams(r.dryMassKg)) : sources.map(r => {
      const frozen = zeroDrySources.find(s => s.biocharProductId === layer.biocharProductId && s.productionRunId === r.productionRunId);
      if (!frozen) throw new SafeError("Frozen source weights are missing for residual wet mass.");
      return massGrams(Number(frozen.allocatedDryMassKg));
    });
    const wet = splitGrams(massGrams(layer.wetMassKg), wetWeights);
    return sources.map((r, i) => ({ deliveryLineId: layer.deliveryLineId!, biocharProductId: layer.biocharProductId!, productionRunId: r.productionRunId, dryMassKg: r.dryMassKg, wetMassKg: wet[i] / GRAMS_PER_KG }));
  });
}

/** Trip readers get the parent ID alongside each frozen line share. */
export async function getDeliveryAllocationProvenance(ctx: OrgContext, deliveryIds: string[], executor: typeof db | DbTransaction = db): Promise<(DeliveryRunShare & { deliveryId: string })[]> {
  requireOrgScope(ctx);
  if (!deliveryIds.length) return [];
  if (executor === db) return db.transaction(tx => getDeliveryAllocationProvenance(ctx, deliveryIds, tx), { isolationLevel: "repeatable read", accessMode: "read only" });
  const lines = await executor.select({ id: deliveryLines.id, deliveryId: deliveryLines.deliveryId }).from(deliveryLines)
    .where(and(eq(deliveryLines.organizationId, ctx.organizationId), inArray(deliveryLines.deliveryId, deliveryIds)));
  if (new Set(lines.map(line => line.deliveryId)).size !== new Set(deliveryIds).size) throw new SafeError("Delivery not found in this organization.");
  const trips = new Map(lines.map(line => [line.id, line.deliveryId]));
  const shares = await getDeliveryLineAllocationProvenance(ctx, lines.map(line => line.id), executor);
  return shares.map(share => ({ ...share, deliveryId: trips.get(share.deliveryLineId)! }));
}

/** Caller holds the delivery row lock and has checked source/target certification. */
export async function saveApplicationOutputAllocations(ctx: OrgContext, tx: DbTransaction, application: typeof applications.$inferSelect): Promise<void> {
  requireOrgScope(ctx);
  const [persisted] = await tx.select().from(applications).where(and(eq(applications.id, application.id), eq(applications.organizationId, ctx.organizationId))).for("update");
  if (!persisted) throw new SafeError("Application not found in this organization.");
  application = persisted;
  await tx.select({ id: deliveryLines.id }).from(deliveryLines).where(and(eq(deliveryLines.id, application.deliveryLineId), eq(deliveryLines.organizationId, ctx.organizationId))).for("update");
  const [owned] = await tx.select({ id: creditBatchApplications.id }).from(creditBatchApplications).where(and(eq(creditBatchApplications.applicationId, application.id), eq(creditBatchApplications.organizationId, ctx.organizationId), isNotNull(creditBatchApplications.removalId)));
  if (owned) throw new SafeError("Cannot change application shares owned by a Removal.");
  const shares = await planApplicationShares(ctx, tx, {
    deliveryLineId: application.deliveryLineId, applicationId: application.id,
    wetKg: application.biocharAppliedTons * KG_PER_TONNE, dryKg: (application.biocharAppliedDryTons ?? 0) * KG_PER_TONNE,
  });
  await tx.delete(applicationOutputAllocations).where(and(eq(applicationOutputAllocations.organizationId, ctx.organizationId), eq(applicationOutputAllocations.applicationId, application.id)));
  await tx.insert(applicationOutputAllocations).values(shares.map(s => ({ ...s, wetMassKg: String(s.wetMassKg), dryMassKg: String(s.dryMassKg), organizationId: ctx.organizationId, applicationId: application.id })));
}

/** Wet and dry biochar the delivery's applications already took, leaving out `excludeId` (the one being saved). */
export async function appliedOnDeliveryLine(ctx: OrgContext, executor: typeof db | DbTransaction, deliveryLineId: string, excludeId?: string | null): Promise<{ wetKg: number; dryKg: number }> {
  requireOrgScope(ctx);
  const [{ wet, dry }] = await executor.select({ wet: sum(applications.biocharAppliedTons), dry: sum(applications.biocharAppliedDryTons) }).from(applications)
    .where(and(eq(applications.organizationId, ctx.organizationId), eq(applications.deliveryLineId, deliveryLineId), excludeId ? ne(applications.id, excludeId) : undefined));
  return { wetKg: tonnesToKg(Number(wet ?? 0)), dryKg: tonnesToKg(Number(dry ?? 0)) };
}

/**
 * The run shares an application of `wetKg` and `dryKg` takes from its
 * delivery: proportional shares of the saved truck allocation, less what the
 * delivery's other applications already took. The save writes exactly these;
 * the form's credit batch preview reads them, so the two cannot disagree.
 * `applicationId` names the application being saved, left out of "other".
 */
export async function planApplicationShares(ctx: OrgContext, executor: typeof db | DbTransaction, input: {
  deliveryLineId: string; applicationId: string | null; wetKg: number; dryKg: number;
}): Promise<DeliveryRunShare[]> {
  requireOrgScope(ctx);
  const others = (idColumn: typeof applicationOutputAllocations.applicationId | typeof applications.id) =>
    input.applicationId ? ne(idColumn, input.applicationId) : undefined;
  const saved = await getDeliveryLineAllocationProvenance(ctx, [input.deliveryLineId], executor);
  if (!saved.length) throw new SafeError("Delivery has no saved source allocations. Save its stock allocation before recording an application.");
  const used = await executor.select().from(applicationOutputAllocations).where(and(eq(applicationOutputAllocations.organizationId, ctx.organizationId), eq(applicationOutputAllocations.deliveryLineId, input.deliveryLineId), others(applicationOutputAllocations.applicationId)));
  const otherApplications = await executor.select({ id: applications.id, wetTons: applications.biocharAppliedTons, dryTons: applications.biocharAppliedDryTons }).from(applications).where(and(eq(applications.deliveryLineId, input.deliveryLineId), eq(applications.organizationId, ctx.organizationId), others(applications.id)));
  for (const prior of otherApplications) {
    const allocations = used.filter(share => share.applicationId === prior.id);
    if (!allocations.length || prior.dryTons == null ||
      allocations.reduce((n, share) => n + massGrams(Number(share.wetMassKg)), 0) !== massGrams(prior.wetTons * KG_PER_TONNE) ||
      allocations.reduce((n, share) => n + massGrams(Number(share.dryMassKg)), 0) !== massGrams(prior.dryTons * KG_PER_TONNE)) {
      throw new SafeError("An existing application has missing or unbalanced saved source allocations.");
    }
  }
  return allocateApplicationShares(saved, used.map(s => ({ ...s, wetMassKg: Number(s.wetMassKg), dryMassKg: Number(s.dryMassKg) })), input.wetKg, input.dryKg);
}

export interface ApplicationAllocationShare extends DeliveryRunShare {
  applicationId: string;
  productCode: string;
  productionRunCode: string;
}

export async function getApplicationAllocationShares(ctx: OrgContext, applicationIds: string[], executor: typeof db | DbTransaction = db): Promise<ApplicationAllocationShare[]> {
  requireOrgScope(ctx);
  if (!applicationIds.length) return [];
  const rows = await executor.select({
    applicationId: applicationOutputAllocations.applicationId,
    deliveryLineId: applicationOutputAllocations.deliveryLineId,
    biocharProductId: applicationOutputAllocations.biocharProductId,
    productionRunId: applicationOutputAllocations.productionRunId,
    wetMassKg: applicationOutputAllocations.wetMassKg,
    dryMassKg: applicationOutputAllocations.dryMassKg,
    productCode: biocharProducts.code,
    productionRunCode: productionRuns.code,
  }).from(applicationOutputAllocations)
    .innerJoin(biocharProducts, and(eq(biocharProducts.id, applicationOutputAllocations.biocharProductId), eq(biocharProducts.organizationId, ctx.organizationId)))
    .innerJoin(productionRuns, and(eq(productionRuns.id, applicationOutputAllocations.productionRunId), eq(productionRuns.organizationId, ctx.organizationId)))
    .where(and(eq(applicationOutputAllocations.organizationId, ctx.organizationId), inArray(applicationOutputAllocations.applicationId, applicationIds)));
  return rows.map(row => ({ ...row, wetMassKg: Number(row.wetMassKg), dryMassKg: Number(row.dryMassKg) }));
}
