import { normalizeVehicleTypes } from "@/lib/certification/delivery-vehicle-types";
import { REMOVAL_TEMPLATE_BLOCKERS } from "@/lib/certification/removal-template-blockers";
import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { db, type DbTransaction } from "@/db";
import { removalTemplateObservations as observations, type RemovalTemplateObservation } from "@/db/schema/removal-template-observations";
import type { CertifierProvider } from "@/schemas/credit-batches";
import { requireOrgRole, type OrgContext } from "@/lib/auth/server";
import { canonicalJson } from "@/lib/canonical-json";
import { SafeError } from "@/lib/errors";
import {
  fullFingerprint, isEnrichmentComplete, normalizeTemplateDefinition, lineSourcesForObservation,
  semanticFingerprint, validateLineSources, lineNeedsReview,
  type GhgEntryTemplate, type LineContract, type TemplateEnrichment,
} from "@/lib/isometric/template-observations";
import { assertRowVersion, nextVersion, staleRowVersion } from "./row-version";
import { requireOrgScope, type Executor } from "./utils";
import { withTemplateOrder } from "@/lib/isometric/template-observations/template-order";

const OBSERVATION_ORDER_TICK_MS = 1;

/** Shared by observations and reviews, including the first observation of a template. */
export async function acquireTemplateObservationLock(ctx: OrgContext, tx: DbTransaction, provider: RemovalTemplateObservation["provider"], templateId: string) {
  requireOrgScope(ctx);
  const key = JSON.stringify(["removal-template-observation", ctx.organizationId, provider, templateId]);
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
}

export async function getLatestTemplateObservation(ctx: OrgContext, provider: CertifierProvider, externalTemplateId: string, executor: Executor = db): Promise<RemovalTemplateObservation | null> {
  requireOrgScope(ctx);
  const [row] = await executor.select().from(observations).where(and(
    eq(observations.organizationId, ctx.organizationId), eq(observations.provider, provider),
    eq(observations.externalTemplateId, externalTemplateId),
  )).orderBy(desc(observations.lastObservedAt), desc(observations.id)).limit(1);
  return row ?? null;
}

/** Display names for sent components subsequently removed from the template. */
export async function getLatestObservedComponentNames(ctx: OrgContext, provider: CertifierProvider, templateId: string, ids: string[]) {
  requireOrgScope(ctx);
  const wanted = new Set(ids);
  const names = new Map<string, string>();
  const rows = await db.select({ definition: observations.definition }).from(observations).where(and(
    eq(observations.organizationId, ctx.organizationId), eq(observations.provider, provider),
    eq(observations.externalTemplateId, templateId),
  )).orderBy(desc(observations.lastObservedAt), desc(observations.id));
  for (const { definition } of rows) {
    for (const group of definition.groups) for (const component of group.components) {
      if (wanted.delete(component.id)) names.set(component.id, component.displayName);
    }
    if (!wanted.size) break;
  }
  return names;
}

/** Latest stored observation once per distinct template, without a query loop. */
export async function getLatestTemplateObservations(
  ctx: OrgContext, provider: CertifierProvider, externalTemplateIds: string[],
  executor: Pick<typeof db, "selectDistinctOn"> = db,
): Promise<RemovalTemplateObservation[]> {
  requireOrgScope(ctx);
  if (!externalTemplateIds.length) return [];
  return executor.selectDistinctOn([observations.externalTemplateId]).from(observations).where(and(
    eq(observations.organizationId, ctx.organizationId), eq(observations.provider, provider),
    inArray(observations.externalTemplateId, [...new Set(externalTemplateIds)]),
  )).orderBy(observations.externalTemplateId, desc(observations.lastObservedAt), desc(observations.id));
}

export async function getTemplateObservationsByIds(
  ctx: OrgContext, ids: string[], executor: Executor = db,
): Promise<RemovalTemplateObservation[]> {
  requireOrgScope(ctx);
  if (!ids.length) return [];
  return executor.select().from(observations).where(and(
    eq(observations.organizationId, ctx.organizationId), inArray(observations.id, [...new Set(ids)]),
  ));
}

export async function getTemplateObservationById(ctx: OrgContext, id: string, executor: Executor = db): Promise<RemovalTemplateObservation | null> {
  requireOrgScope(ctx);
  const [row] = await executor.select().from(observations).where(and(
    eq(observations.organizationId, ctx.organizationId), eq(observations.id, id),
  )).limit(1);
  return row ?? null;
}

export async function getPreviousTemplateObservation(ctx: OrgContext, provider: CertifierProvider, externalTemplateId: string, id: string): Promise<RemovalTemplateObservation | null> {
  requireOrgScope(ctx);
  const [row] = await db.select().from(observations).where(and(
    eq(observations.organizationId, ctx.organizationId), eq(observations.provider, provider),
    eq(observations.externalTemplateId, externalTemplateId), ne(observations.id, id),
  )).orderBy(desc(observations.lastObservedAt), desc(observations.id)).limit(1);
  return row ?? null;
}

export async function observeTemplate(ctx: OrgContext, input: {
  provider: CertifierProvider; externalProjectId: string; template: GhgEntryTemplate; enrichment: TemplateEnrichment;
  /** True when `enrichment` was copied from a stored observation rather than read from the registry. */
  enrichmentReused?: boolean;
}) {
  requireOrgScope(ctx);
  const definition = normalizeTemplateDefinition(input.template);
  const semantic = semanticFingerprint(definition, input.enrichment);
  const full = fullFingerprint(definition, input.enrichment);
  return db.transaction(async (tx) => {
    await acquireTemplateObservationLock(ctx, tx, input.provider, input.template.id);
    const templateScope = and(
      eq(observations.organizationId, ctx.organizationId), eq(observations.provider, input.provider),
      eq(observations.externalTemplateId, input.template.id),
    );
    const [latest] = await tx.select().from(observations).where(templateScope)
      .orderBy(desc(observations.lastObservedAt), desc(observations.id)).limit(1);
    const [existing] = await tx.select().from(observations).where(and(templateScope,
      eq(observations.semanticFingerprint, semantic), eq(observations.fullFingerprint, full),
    )).limit(1);
    const lineSources = withTemplateOrder(input.template,
      lineSourcesForObservation({ definition, enrichment: input.enrichment, latest }));
    const sourcesChanged = existing && canonicalJson(existing.lineSources) !== canonicalJson(lineSources);
    const now = new Date(Math.max(Date.now(), (latest?.lastObservedAt.getTime() ?? 0) + OBSERVATION_ORDER_TICK_MS));
    const [row] = await tx.insert(observations).values({
      organizationId: ctx.organizationId, provider: input.provider, externalProjectId: input.externalProjectId,
      externalTemplateId: input.template.id, semanticFingerprint: semantic, fullFingerprint: full,
      definition, enrichment: input.enrichment, lineSources, lastObservedAt: now, enrichedAt: now,
    }).onConflictDoUpdate({
      target: [observations.organizationId, observations.provider, observations.externalTemplateId,
        observations.semanticFingerprint, observations.fullFingerprint],
      set: {
        lastObservedAt: now,
        ...(input.enrichmentReused ? {} : { enrichedAt: now }),
        ...(sourcesChanged ? { lineSources, version: nextVersion(observations.version), updatedAt: now } : {}),
      },
    }).returning();
    return row;
  });
}

export interface ReviewLineContractsInput {
  observationId: string;
  expectedVersion: number;
  assignments: Record<string, Pick<LineContract, "scope" | "automaticSource" | "entryPolicy" | "vehicleTypes" | "vehicleMappingEntry">>;
}

export async function reviewLineContracts(ctx: OrgContext, input: ReviewLineContractsInput) {
  requireOrgScope(ctx);
  requireOrgRole(ctx, "admin");
  return db.transaction((tx) => reviewLineContractsInTransaction(ctx, tx, input));
}

export async function reviewLineContractsInTransaction(ctx: OrgContext, tx: DbTransaction, input: ReviewLineContractsInput, vehicleDecisionIds: ReadonlySet<string> = new Set()) {
  requireOrgScope(ctx);
  requireOrgRole(ctx, "admin");
  // Read immutable lock coordinates before taking any row lock. Observers take
  // the advisory lock first too, so review and upsert use the same lock order.
  const [target] = await tx.select({ provider: observations.provider, externalTemplateId: observations.externalTemplateId }).from(observations).where(and(
    eq(observations.organizationId, ctx.organizationId), eq(observations.id, input.observationId),
  )).limit(1);
  if (!target) throw new SafeError("Removal template observation not found.");
  await acquireTemplateObservationLock(ctx, tx, target.provider, target.externalTemplateId);
  const [row] = await tx.select().from(observations).where(and(
    eq(observations.organizationId, ctx.organizationId), eq(observations.id, input.observationId),
  )).for("update");
  if (!row) throw new SafeError("Removal template observation not found.");
  assertRowVersion({ entity: "removal_template_observation", id: row.id, expectedVersion: input.expectedVersion, actualVersion: row.version });
  // Compilation reads the latest observation; a review of a superseded one would never apply.
  const [latest] = await tx.select({ id: observations.id }).from(observations).where(and(
    eq(observations.organizationId, ctx.organizationId), eq(observations.provider, row.provider),
    eq(observations.externalTemplateId, row.externalTemplateId),
  )).orderBy(desc(observations.lastObservedAt), desc(observations.id)).limit(1);
  if (latest?.id !== row.id) throw staleRowVersion("removal_template_observation", row.id);
  if (!isEnrichmentComplete(row.definition, row.enrichment)) throw new SafeError(REMOVAL_TEMPLATE_BLOCKERS.templateNotFullyRead);
  const componentIds = new Set(row.definition.groups.flatMap((group) => group.components.map((component) => component.id)));
  const currentProblems = validateLineSources(row.definition, row.lineSources);
  const lineSources = { ...row.lineSources };
  for (const [id, assignment] of Object.entries(input.assignments)) {
    if (!componentIds.has(id)) throw new SafeError("Template component not found.");
    if (!vehicleDecisionIds.has(id) && !lineNeedsReview(id, row.lineSources[id], currentProblems)) {
      throw new SafeError("This template component is already decided. Only components to decide take a decision.");
    }
    if (assignment.scope !== "operating" && (assignment.automaticSource || assignment.entryPolicy !== "none")) {
      throw new SafeError("Only operating components can take automatic datapoints or entries.");
    }
    const previous = lineSources[id];
    lineSources[id] = {
      ...assignment,
      ...(assignment.vehicleTypes && { vehicleTypes: normalizeVehicleTypes(assignment.vehicleTypes) }),
      ...(previous?.filePolicy && { filePolicy: previous.filePolicy }),
      origin: "reviewed",
      templateOrder: previous?.templateOrder,
    };
  }
  const problems = validateLineSources(row.definition, lineSources).filter((problem) => problem.code !== "unassigned");
  if (problems.length) throw new SafeError("Choose valid, distinct sources and entry policies for the Removal template components.");
  const [reviewed] = await tx.update(observations).set({
    lineSources, reviewedAt: new Date(), reviewedByUserId: ctx.userId,
    version: nextVersion(observations.version), updatedAt: new Date(),
  }).where(and(eq(observations.organizationId, ctx.organizationId), eq(observations.id, row.id))).returning();
  return reviewed;
}
