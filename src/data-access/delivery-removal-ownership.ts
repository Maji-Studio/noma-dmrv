import { SafeError } from "@/lib/errors";
import { draftResendsStoredSnapshot } from "@/lib/certification/removal-source-freeze";
import { listEmissionEntryDraftContenders } from "./emission-entry-contenders";
import { hasDeliveryVehicleOwner } from "@/lib/certification/delivery-vehicle-types";
import { hasFreshRemovalDeletionLease } from "@/lib/certification/removal-deletion-lease";
import { readTransportDeliveryIds } from "@/lib/certification/removal-snapshot-readers";
import { canRemovalSendProduction, hasPossibleExternalMutation } from "@/lib/certification/production-reservation-policy";
import { inputCountsDeliveryTransport } from "@/lib/certification/delivery-transport-input";
import { ownValue } from "@/lib/isometric/semantic-binding-catalog";
import { resolveBatchPin } from "@/lib/certification/resolve-batch-pin";
import { getLatestTemplateObservations } from "./removal-template-observations";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { db, type DbTransaction } from "@/db";
import { certificationSubmissions, certifierRemovals, creditBatchApplications, creditBatches, deliveries, orders, customerLocations, vehicles, facilities as facilityTable } from "@/db/schema";
import { ISOMETRIC_PROVIDER, REMOVAL_ENTITY_TYPE, REMOVAL_SUBMISSION_TYPE } from "@/lib/isometric/utils/constants";
import { loadAppliedDeliveryMemberships } from "./emission-allocation-removals";
import { transportEvidenceDocumentCount } from "./transport-evidence-projections";
import { requireOrgScope, type Executor } from "./utils";
import type { OrgContext } from "@/lib/auth/server";
import { deliveryOwnership, deliveryClaim, type DeliveryClaim, type HeldDeliveryTrip } from "@/lib/certification/delivery-transport-ownership";

export async function loadDeliveryRemovalOwnership(ctx: OrgContext, facilities: string | string[], executor: typeof db | DbTransaction) {
  requireOrgScope(ctx);
  const facilityIds = typeof facilities === "string" ? [facilities] : facilities;
  const [removalRows, batches] = await Promise.all([
    executor.select({ id: certifierRemovals.id, code: certifierRemovals.code, metadata: certifierRemovals.metadata, facilityId: certifierRemovals.facilityId }).from(certifierRemovals)
      .where(and(eq(certifierRemovals.organizationId, ctx.organizationId), inArray(certifierRemovals.facilityId, facilityIds)))
      .orderBy(asc(certifierRemovals.code), asc(certifierRemovals.id)),
    executor.select({ id: creditBatches.id, code: creditBatches.code, startDate: creditBatches.startDate, removalTemplateId: creditBatches.removalTemplateId })
      .from(creditBatches).where(and(eq(creditBatches.organizationId, ctx.organizationId), inArray(creditBatches.facilityId, facilityIds))),
  ]);
  const removalIds = removalRows.map(row => row.id);
  const batchById = new Map(batches.map(batch => [batch.id, batch]));
  const [memberships, submissions, deliveryMemberships, templates] = await Promise.all([
    removalIds.length ? executor.select({ removalId: creditBatchApplications.removalId, creditBatchId: creditBatchApplications.creditBatchId })
      .from(creditBatchApplications).where(and(eq(creditBatchApplications.organizationId, ctx.organizationId), inArray(creditBatchApplications.removalId, removalIds))) : [],
    removalIds.length ? executor.selectDistinctOn([certificationSubmissions.localEntityId], {
      removalId: certificationSubmissions.localEntityId, status: certificationSubmissions.status,
      externalId: certificationSubmissions.externalId, metadata: certificationSubmissions.metadata,
      transportDeliveryIds: sql<unknown>`${certificationSubmissions.payloadSnapshot}->'semantic'->'transportDeliveryIds'`,
    })
      .from(certificationSubmissions).where(and(eq(certificationSubmissions.organizationId, ctx.organizationId), eq(certificationSubmissions.provider, ISOMETRIC_PROVIDER),
        eq(certificationSubmissions.submissionType, REMOVAL_SUBMISSION_TYPE), eq(certificationSubmissions.localEntityType, REMOVAL_ENTITY_TYPE),
        inArray(certificationSubmissions.localEntityId, removalIds))).orderBy(certificationSubmissions.localEntityId, desc(certificationSubmissions.version)) : [],
    loadAppliedDeliveryMemberships(ctx, batches.map(batch => batch.id), executor),
    getLatestTemplateObservations(ctx, ISOMETRIC_PROVIDER, [...new Set(batches.flatMap(batch => batch.removalTemplateId ?? []))], executor),
  ]);
  const now = Date.now();
  // A returned statement permits a new version built from current records.
  const sentRemovalIds = new Set(submissions.filter(row => row.status === "submitted" || row.status === "accepted").map(row => row.removalId));
  const sentBatchIds = [...new Set(memberships.filter(row => row.removalId && sentRemovalIds.has(row.removalId)).map(row => row.creditBatchId))];
  const correctionIds = new Set((sentBatchIds.length ? await listEmissionEntryDraftContenders(ctx, sentBatchIds, executor) : [])
    .filter(row => row.contenderKind === "correction").map(row => row.removalId));
  const frozenByRemoval = new Map<string, Set<string> | null>();
  for (const attempt of submissions) {
    // Rejected and superseded attempts rebuild from live inputs, including a confirmed-missing resend.
    const resumesDraft = draftResendsStoredSnapshot(attempt)
      && (attempt.externalId || hasPossibleExternalMutation(attempt));
    const readsSettled = sentRemovalIds.has(attempt.removalId) && attempt.externalId && !correctionIds.has(attempt.removalId);
    if (!resumesDraft && !readsSettled) continue;
    const ids = readTransportDeliveryIds({ semantic: { transportDeliveryIds: attempt.transportDeliveryIds ?? undefined } });
    // A legacy attempt without the ID list can still have a settled claim or reservation.
    // It cannot become a prospective owner of another delivery.
    frozenByRemoval.set(attempt.removalId, ids ? new Set(ids) : null);
  }
  const removals = removalRows.map(removal => {
      const latest = submissions.find(row => row.removalId === removal.id);
      return { id: removal.id, code: removal.code, status: latest?.status ?? "draft",
        canSendProduction: !hasFreshRemovalDeletionLease(removal.metadata, now) && (canRemovalSendProduction(latest) || (sentRemovalIds.has(removal.id) && correctionIds.has(removal.id))),
        creditBatchIds: [...new Set(memberships.filter(row => row.removalId === removal.id).map(row => row.creditBatchId))].sort() };
    });
  const transportTemplates = new Map(templates.map(({ externalTemplateId, definition, lineSources }) => [externalTemplateId,
    definition.groups.flatMap(group => group.components.filter(component => component.inputs.some(input =>
      inputCountsDeliveryTransport(input.type, group.key, component.blueprintKey, input.key, ownValue(lineSources, component.id))))
      .map(component => ownValue(lineSources, component.id)?.vehicleTypes))]));
  const eligibleDrafts = new Map(removals.flatMap(removal => {
    if (!removal.canSendProduction) return [];
    const template = resolveBatchPin(removal.creditBatchIds.map(id => batchById.get(id)!));
    return "pin" in template ? [[removal.id, transportTemplates.get(template.pin) ?? []] as const] : [];
  }));
  const removalById = new Map(removals.map(removal => [removal.id, removal]));
  const membersByDelivery = new Map<string, string[]>();
  // Membership rows are distinct (delivery, Removal) pairs.
  for (const { deliveryId, removalId } of deliveryMemberships) {
    if (!deliveryId || !removalId) continue;
    const members = membersByDelivery.get(deliveryId);
    if (members) members.push(removalId);
    else membersByDelivery.set(deliveryId, [removalId]);
  }
  const facilityByRemoval = new Map(removalRows.map(row => [row.id, row.facilityId]));
  function ownerFor(delivery: DeliveryClaim & { id: string; code: string; facilityId: string; vehicleType: string | null }, removalId?: string | null) {
    const members = (membersByDelivery.get(delivery.id) ?? []).filter(id => facilityByRemoval.get(id) === delivery.facilityId);
    const eligibleDraftIds = new Set(members.filter(id => hasDeliveryVehicleOwner(eligibleDrafts.get(id) ?? [], delivery.vehicleType)));
    const decision = deliveryOwnership(delivery, members, eligibleDraftIds, removalId, { deliveryId: delivery.id, byRemoval: frozenByRemoval });
    const owner = decision.ownerId && facilityByRemoval.get(decision.ownerId) === delivery.facilityId ? removalById.get(decision.ownerId) : undefined;
    const heldElsewhere: HeldDeliveryTrip | undefined = decision.holderReason && owner
      ? { deliveryId: delivery.id, deliveryCode: delivery.code, removalId: owner.id, removalCode: owner.code, reason: decision.holderReason } : undefined;
    return { ...decision, owner, heldElsewhere };
  }
  return { removals, ownerFor, batchById, deliveryMemberships };
}

export async function loadDeliveryClaims(ctx: OrgContext, ids: string[], reader: Executor) {
  requireOrgScope(ctx);
  if (!ids.length) return [];
  const rows = await reader.select({ delivery: deliveries, facility: { name: facilityTable.name, gpsLatitude: facilityTable.gpsLatitude, gpsLongitude: facilityTable.gpsLongitude },
    timezone: facilityTable.timezone, location: customerLocations,
    transportEvidenceDocumentCount: transportEvidenceDocumentCount(ctx.organizationId, "delivery", "deliveryId"),
    vehicleType: vehicles.vehicleType, reservation: {
    provider: certificationSubmissions.provider,
    submissionType: certificationSubmissions.submissionType,
    localEntityType: certificationSubmissions.localEntityType,
    localEntityId: certificationSubmissions.localEntityId,
    status: certificationSubmissions.status,
    lockedAt: certificationSubmissions.lockedAt,
    metadata: certificationSubmissions.metadata,
  } }).from(deliveries)
    .innerJoin(facilityTable, and(eq(facilityTable.id, deliveries.facilityId), eq(facilityTable.organizationId, ctx.organizationId)))
    .leftJoin(orders, and(eq(orders.id, deliveries.orderId), eq(orders.organizationId, ctx.organizationId)))
    .leftJoin(customerLocations, and(eq(customerLocations.id, orders.customerLocationId), eq(customerLocations.organizationId, ctx.organizationId)))
    .leftJoin(vehicles, and(eq(vehicles.id, deliveries.vehicleId), eq(vehicles.organizationId, ctx.organizationId)))
    .leftJoin(certificationSubmissions, and(eq(certificationSubmissions.organizationId, ctx.organizationId),
      eq(certificationSubmissions.id, deliveries.transportReservedBySubmissionId)))
    .where(and(eq(deliveries.organizationId, ctx.organizationId), inArray(deliveries.id, ids))).orderBy(asc(deliveries.id));
  if (rows.length !== new Set(ids).size) throw new SafeError("A Removal delivery could not be loaded.");
  const now = Date.now();
  return rows.map(({ delivery: row, reservation, ...facts }) => ({ row, ...facts, ...deliveryClaim(row, reservation, now) }));
}
