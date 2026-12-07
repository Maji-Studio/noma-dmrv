import { pinDeliveryTransportTemplate, withTripMember } from "./helpers/delivery-transport-template-fixture";
// The orchestrator fixture registers the registry and context mocks on import.
import { CREDIT_BATCH_ID, fakeExternalIds, makeContext, makeFreshScope, makeTemplate } from "./fixtures/submit-removal-orchestrator";
import { expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { certificationSubmissions, certifierProjects, deliveries, facilities, vehicles } from "@/db/schema";
import * as claims from "@/data-access/certification-submissions";
import { getProductionBatchRegistryInputs } from "@/data-access/certifier-production-batches";
import * as ledger from "@/data-access/certification";
import * as reservations from "@/data-access/production-claim-reservations";
import { markSubmissionSubmitted, retireStaleSubmissionDraft } from "@/data-access/submission-ledger-transitions";
import { updateVehicle } from "@/data-access/vehicles";
import { submitRemoval } from "@/fn/certification/submit-removal";
import * as context from "@/lib/certification/certify-context-core";
import { buildTransportCoverage } from "@/lib/certification/certify-transport-coverage";
import { loadTransportLegsByCategory } from "@/lib/certification/shared";
import { createDatapoint, createGhgEntry } from "@/lib/isometric";
import { withLineageFixture } from "./helpers/certification-lineage-fixture";
import { ensureOutputFixtureActor } from "./helpers/output-contract-fixtures";
import { normalizeTemplateDefinition } from "@/lib/isometric/template-observations";
import { reviewedTemplateSources } from "./helpers/template-line-sources";
import { ensureTestOrg, makeTestOrgContext } from "./helpers/test-org";

const DISTANCE_KM = 10;
const OWNERS = { "component-a": "trike", "component-b": "truck" };
const BLUEPRINT = "mass_distance_based_ci_emissions";

function splitTransportContext() {
  const template = makeTemplate();
  template.id = `rvt_${crypto.randomUUID()}`;
  const group = template.groups[0];
  const component = group.components[0];
  template.groups.push({
    ...group, id: "transport", key: "biochar-transport", display_name: "Biochar transport",
    components: Object.entries(OWNERS).map(([id, type]) => ({
      ...component, id, display_name: type, blueprint_key: BLUEPRINT, ghg_entry_template_component_group_id: "transport",
      inputs: [{ ...component.inputs[0], input_key: "mass_distance", quantity_kind: "mass_distance" as const }],
    })),
  });
  const lineSources = reviewedTemplateSources(template);
  for (const [id, type] of Object.entries(OWNERS)) {
    lineSources[id] = { origin: "reviewed", scope: "operating", entryPolicy: "none",
      automaticSource: "delivery-transport", vehicleTypes: [type] };
  }
  const ctx = makeContext(undefined, { removalTemplate: template, lineSources, requiredTransportCategories: ["biochar"] });
  ctx.memberBatches[0].removalTemplateId = template.id;
  const blueprint = ctx.blueprintsForTemplate[0];
  ctx.blueprintsForTemplate.push({ ...blueprint, key: BLUEPRINT, inputs: [{
    ...blueprint.inputs[0], input_key: "mass_distance", quantity_kind: "mass_distance", compatible_unit: "tonne * km",
  }] });
  return ctx;
}

it.each([
  { name: "retires the draft when a vehicle is retyped between the first freshness check and the reservation", held: false },
  { name: "submits a frozen zero without taking another member’s live trip reservation", held: true },
])("$name", async ({ held }) => {
  const org = makeTestOrgContext();
  await ensureTestOrg();
  await ensureOutputFixtureActor(org);
  // These DB lock exports are normally stubbed by the in-memory orchestrator fixture.
  Object.assign(await import("@/data-access/facility-durability-lock"), await vi.importActual("@/data-access/facility-durability-lock"));
  Object.assign(await import("@/data-access/facility-certification-boundary-lock"), await vi.importActual("@/data-access/facility-certification-boundary-lock"));
  Object.assign(await import("@/lib/certification/submission-lock"), await vi.importActual("@/lib/certification/submission-lock"));
  const realClaims = await vi.importActual<typeof claims>("@/data-access/certification-submissions");
  vi.mocked(claims.getLatestSubmissionWithExecutor).mockImplementation(realClaims.getLatestSubmissionWithExecutor);
  vi.mocked(claims.claimSubmissionDraft).mockImplementation(realClaims.claimSubmissionDraft);
  vi.mocked(claims.markSubmissionAttemptStarted).mockImplementation(realClaims.markSubmissionAttemptStarted);
  vi.mocked(claims.recordConfirmedSubmissionIdentity).mockImplementation(realClaims.recordConfirmedSubmissionIdentity);
  vi.mocked(ledger.markSubmissionSubmitted).mockImplementation(markSubmissionSubmitted);
  vi.mocked(createDatapoint, { partial: true }).mockImplementation(fakeExternalIds("dp"));
  vi.mocked(createGhgEntry, { partial: true }).mockImplementation(fakeExternalIds(crypto.randomUUID()));
  vi.mocked(ledger.retireStaleSubmissionDraft).mockImplementation(retireStaleSubmissionDraft);
  const realReservations = await vi.importActual<typeof reservations>("@/data-access/production-claim-reservations");
  vi.mocked(reservations.rejectSubmissionAndReleaseProductionClaims).mockImplementation(realReservations.rejectSubmissionAndReleaseProductionClaims);

  await withLineageFixture(async f => {
    const [trike] = await db.update(vehicles).set({ vehicleType: "trike" }).where(eq(vehicles.id, f.vehicleId)).returning();
    await db.update(deliveries).set({ distanceKmOverride: DISTANCE_KM }).where(eq(deliveries.id, f.deliveryId));
    const ctx = splitTransportContext();
    ctx.facilityId = f.facilityId;
    ctx.removalId = f.removalId;
    ctx.memberBatches[0].id = f.batchId;
    ctx.memberBatchClaims[0].creditBatchId = f.batchId;
    ctx.batchesWithSamples[0].creditBatchId = f.batchId;
    ctx.lineages[0].delivery.id = f.deliveryId;
    const scope = makeFreshScope({ claimedByRemovalId: null });
    scope.memberBatches[0].id = f.batchId;
    scope.memberBatches[0].removalTemplateId = ctx.removalTemplate!.id;
    vi.mocked(context.resolveScopeForRemoval).mockResolvedValue(scope);
    const entityIds = { feedstockIds: [], biocharProductIds: [f.productId], sampleIds: [] };
    vi.mocked(context.loadRemovalSubmissionContext).mockImplementation(async () => {
      const transportLegs = await loadTransportLegsByCategory(org, entityIds, ctx.lineages, ["biochar"], f.removalId);
      return { ...ctx, transportLegs, transportCoverage: buildTransportCoverage(transportLegs, entityIds) };
    });
    await db.update(facilities).set({ durabilityOption: ctx.batchesWithSamples[0].durabilityOption }).where(eq(facilities.id, f.facilityId));
    const cleanupTemplate = await pinDeliveryTransportTemplate(f.batchId, ctx.removalTemplate!.id, {
      definition: normalizeTemplateDefinition(ctx.removalTemplate!), lineSources: ctx.lineSources,
    });
    await db.insert(certifierProjects).values({ organizationId: org.organizationId, provider: "isometric", facilityId: f.facilityId,
      externalProjectId: ctx.mapping!.externalProjectId, externalFacilityId: `fcl_${f.facilityId}` });
    try {
      if (held) {
        const registryInputs = vi.mocked(getProductionBatchRegistryInputs);
        const [input] = await registryInputs(org, [CREDIT_BATCH_ID]);
        registryInputs.mockResolvedValue([{ ...input, creditBatchId: f.batchId }]);
        await withTripMember(f, async other => {
          const [holder] = await db.insert(certificationSubmissions).values({ organizationId: org.organizationId, provider: "isometric",
            submissionType: "removal", localEntityType: "removal", localEntityId: other.id, status: "draft", lockedAt: new Date(),
            payloadSnapshot: { semantic: { transportDeliveryIds: [f.deliveryId] } } }).returning();
          await realReservations.reserveProductionEmissionsClaims(org, { removalId: other.id, submissionId: holder.id,
            creditBatchIds: [], usedDeliveryIds: [f.deliveryId], countedDeliveryIds: [f.deliveryId] });
          try {
            vi.mocked(reservations.reserveProductionEmissionsClaims).mockImplementation(realReservations.reserveProductionEmissionsClaims);
            await expect(submitRemoval({ orgCtx: org, removalId: f.removalId })).resolves.toMatchObject({ version: 1 });
            const [sent] = await db.select().from(certificationSubmissions).where(eq(certificationSubmissions.localEntityId, f.removalId));
            expect(sent).toMatchObject({ status: "submitted", payloadSnapshot: { semantic: { transportDeliveryIds: [] } } });
            const [trip] = await db.select().from(deliveries).where(eq(deliveries.id, f.deliveryId));
            expect(trip).toMatchObject({ transportClaimedByRemovalId: null, transportReservedBySubmissionId: holder.id });
          } finally {
            await realReservations.rejectSubmissionAndReleaseProductionClaims(org, { submissionId: holder.id,
              expectedLockedAt: holder.lockedAt!, errorMessage: "fixture rejection" });
          }
        });
        return;
      }
      vi.mocked(reservations.reserveProductionEmissionsClaims).mockImplementationOnce(async (orgCtx, args) => {
        const [draft] = await db.select().from(certificationSubmissions).where(eq(certificationSubmissions.id, args.submissionId));
        expect(draft.payloadSnapshot).toMatchObject({ semantic: { deliveryComponentTrips: [
          { deliveryId: f.deliveryId, vehicleType: "trike", componentId: "component-a" },
        ] } });
        await updateVehicle(orgCtx, trike.id, { ...trike, vehicleType: "truck" }, trike.version);
        const live = await realReservations.reserveProductionEmissionsClaims(orgCtx, args);
        const [held] = await db.select().from(deliveries).where(eq(deliveries.id, f.deliveryId));
        expect(held).toMatchObject({ transportReservedBySubmissionId: draft.id, transportClaimedByRemovalId: null });
        return live;
      });
      // The rebuild after the reservation reads the live type, so its hash differs and the draft retires.
      await expect(submitRemoval({ orgCtx: org, removalId: f.removalId })).rejects.toThrow("The stale draft was retired");
      expect(createDatapoint).not.toHaveBeenCalled();
      expect(createGhgEntry).not.toHaveBeenCalled();
      const [retired] = await db.select().from(certificationSubmissions).where(eq(certificationSubmissions.localEntityId, f.removalId));
      expect(retired).toMatchObject({ status: "superseded", submittedAt: null });
      const [released] = await db.select().from(deliveries).where(eq(deliveries.id, f.deliveryId));
      expect(released).toMatchObject({ transportReservedBySubmissionId: null, transportClaimedByRemovalId: null });
      expect(reservations.reserveProductionEmissionsClaims).toHaveBeenCalledOnce();
    } finally {
      await cleanupTemplate();
      await db.delete(certifierProjects).where(eq(certifierProjects.facilityId, f.facilityId));
    }
  }, "none");
});
