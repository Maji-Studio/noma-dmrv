/** DB-backed claim/freshness/reservation regression. Registry I/O uses the orchestrator harness. */
import { isometricClientFake, makeContext, makeTemplate, fakeExternalIds, makeInventorySourceDocument } from "./fixtures/submit-removal-orchestrator";
import { frozenEntriesForAttempt } from "@/lib/certification/frozen-removal-entries";
import { insertRemovalFixture } from "./helpers/removal-fixture";
import { insertOutputApplicationFixture, deleteOutputApplicationFixtures } from "./helpers/output-contract-fixtures";
import { collectObservedMemberEntries } from "@/lib/certification/removal-entry-snapshot";
import { EMISSION_ENTRIES_CHANGED } from "@/lib/certification/emission-entry-messages";
import { updateApplicationInTransaction } from "@/data-access/application-writes";
import { loadRemovalEntryCorrection } from "@/lib/certification/removal-correction-core";
import { afterEach, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { creditBatchApplications, deliveries, applications, certificationSubmissions, certifierGhgStatements, certifierProjects, certifierRemovals, creditBatches,
  emissionEntries, emissionEntryValues, facilities, removalTemplateObservations, users, activityEvents } from "@/db/schema";
import { createLineageFixture, cleanupLineageFixture, type LineageFixture } from "./helpers/certification-lineage-fixture";
import { ensureTestOrg, makeTestOrgContext } from "./helpers/test-org";
import { cleanupDocumentUploads } from "./helpers/document-upload-cleanup";
import { insertDocument } from "@/data-access/documents";
import { createEmissionEntry, getEmissionEntry } from "@/data-access/emission-entries";
import { recordEmissionZeros } from "@/data-access/emission-zeros";
import * as claims from "@/data-access/certification-submissions";
import * as ledger from "@/data-access/certification";
import * as reservations from "@/data-access/production-claim-reservations";
import * as context from "@/lib/certification/certify-context-core";
import * as sources from "@/lib/certification/source-candidates";
import * as isometric from "@/lib/isometric";
import { loadBatchEmissionContext } from "@/lib/certification/batch-emission-context";
import { loadRemovalEntryContext } from "@/lib/certification/removal-entry-context";
import { emissionEntrySourceCandidates } from "@/lib/certification/emission-entry-source-bindings";
import { normalizeTemplateDefinition } from "@/lib/isometric/template-observations";
import { reviewedTemplateSources } from "./helpers/template-line-sources";
import { submitRemoval } from "@/fn/certification/submit-removal";
import type { RemovalScope } from "@/lib/certification/removal-scope";

const { ORIGINAL_EXTERNAL_ID, returnedEntryIds } = vi.hoisted(() => {
  const id = `original-${crypto.randomUUID()}`;
  return { ORIGINAL_EXTERNAL_ID: id, returnedEntryIds: [id] };
});
// Registry ids are globally unique in certification_submissions; keep them distinct per file.
const FILE_TAG_LENGTH = 8;
const FILE_TAG = crypto.randomUUID().slice(0, FILE_TAG_LENGTH);

vi.mock("@/lib/isometric/ghg-statements", () => ({ getGhgStatement: async () => ({ status: "FAILED_VERIFICATION", submitted_at: "2099-01-01T00:00:00Z", ghg_entry_ids: returnedEntryIds }) }));
const userId = crypto.randomUUID();
const org = { ...makeTestOrgContext(userId), orgRole: "admin" as const };
let fixture: LineageFixture | undefined;
let observationId: string | undefined;
let competitor: { id: string; applicationId: string } | undefined;
const documentIds: string[] = [];
afterEach(async () => {
  await cleanupDocumentUploads(org, documentIds.splice(0));
  if (fixture) {
    const ids = await db.select({ id: emissionEntries.id }).from(emissionEntries).where(and(eq(emissionEntries.organizationId, org.organizationId), eq(emissionEntries.creditBatchId, fixture.batchId)));
    if (ids.length) await db.delete(emissionEntryValues).where(and(eq(emissionEntryValues.organizationId, org.organizationId), inArray(emissionEntryValues.entryId, ids.map(row => row.id))));
    await db.delete(emissionEntries).where(and(eq(emissionEntries.organizationId, org.organizationId), eq(emissionEntries.creditBatchId, fixture.batchId)));
    if (competitor) {
      await db.delete(creditBatchApplications).where(eq(creditBatchApplications.applicationId, competitor.applicationId));
      await deleteOutputApplicationFixtures(db, eq(applications.id, competitor.applicationId));
      await db.delete(certificationSubmissions).where(eq(certificationSubmissions.localEntityId, competitor.id));
      await db.delete(certifierRemovals).where(eq(certifierRemovals.id, competitor.id));
      competitor = undefined;
    }
    await db.delete(certifierProjects).where(and(eq(certifierProjects.organizationId, org.organizationId), eq(certifierProjects.facilityId, fixture.facilityId)));
    await cleanupLineageFixture(fixture);
  }
  if (observationId) await db.delete(removalTemplateObservations).where(and(eq(removalTemplateObservations.organizationId, org.organizationId), eq(removalTemplateObservations.id, observationId)));
  await db.delete(activityEvents).where(and(eq(activityEvents.organizationId, org.organizationId), eq(activityEvents.actorUserId, userId)));
  await db.delete(users).where(eq(users.id, userId));
});

it.each([
  { interrupt: false, shrink: false },
  { interrupt: true, shrink: false },
  { interrupt: false, shrink: true },
  { interrupt: false, shrink: false, entryRace: "insert" },
  { interrupt: false, shrink: false, entryRace: "discard" },
  { interrupt: false, shrink: false, entryRace: "expire" },
  { interrupt: true, shrink: false, entryRace: "expire" },
])("submits a Removal through claim and freshness: %j", async ({ interrupt, shrink, entryRace }) => {
  // Component-file windows read the latest sent version through the real ledger.
  vi.mocked(ledger.getLatestSubmissionsForEntities).mockImplementation((await vi.importActual<typeof ledger>("@/data-access/certification")).getLatestSubmissionsForEntities);
  returnedEntryIds.splice(0, returnedEntryIds.length, ORIGINAL_EXTERNAL_ID);
  // Restore transaction lock exports hidden by the general orchestrator harness.
  Object.assign(await import("@/data-access/facility-durability-lock"),
    await vi.importActual("@/data-access/facility-durability-lock"));
  Object.assign(await import("@/data-access/facility-certification-boundary-lock"),
    await vi.importActual("@/data-access/facility-certification-boundary-lock"));
  Object.assign(await import("@/lib/certification/submission-lock"),
    await vi.importActual("@/lib/certification/submission-lock"));
  const removals = await import("@/data-access/certifier-removals");
  const realRemovals = await vi.importActual<typeof removals>("@/data-access/certifier-removals");
  vi.mocked(removals.getCreditBatchesByRemovalId).mockImplementation(realRemovals.getCreditBatchesByRemovalId);
  await ensureTestOrg();
  await db.insert(users).values({ id: userId, email: `${userId}@example.test`, emailVerified: true });
  const f = fixture = await createLineageFixture("none");
  const template = makeTemplate();
  template.id = `correction-${f.removalId}`;
  template.groups.push({ id: "electricity", key: "pyrolysis", name: "Electricity", components: ["line", "zero"].map(id => ({
    id, blueprint_key: "grid_electricity_use", display_name: id,
    inputs: [{ type: "monitored", input_key: "electricity_use", datapoint_id: null, display_name: "Electricity", quantity_kind: "energy" }],
  })) } as unknown as typeof template.groups[number]);
  const lineSources = reviewedTemplateSources(template);
  for (const id of ["line", "zero"]) lineSources[id] = { scope: "operating", entryPolicy: "additive", origin: "reviewed" };
  const [observation] = await db.insert(removalTemplateObservations).values({ organizationId: org.organizationId, provider: "isometric",
    externalProjectId: "prj_test_1", externalTemplateId: template.id, definition: normalizeTemplateDefinition(template),
    semanticFingerprint: "correction-submit", fullFingerprint: "correction-submit", lineSources,
    enrichment: { "rtc-product-mass": { product_mass: { unit: "kg" } }, line: { electricity_use: { unit: "kWh" } }, zero: { electricity_use: { unit: "kWh" } } },
  }).returning();
  observationId = observation.id;
  await db.update(facilities).set({ durabilityOption: "200_year" }).where(and(eq(facilities.organizationId, org.organizationId), eq(facilities.id, f.facilityId)));
  await db.update(creditBatches).set({ removalTemplateId: template.id }).where(and(eq(creditBatches.organizationId, org.organizationId), eq(creditBatches.id, f.batchId)));
  await db.insert(certifierProjects).values({ organizationId: org.organizationId, provider: "isometric", facilityId: f.facilityId, externalProjectId: "prj_test_1", externalFacilityId: "fcl_test_1" });
  const overlapping = entryRace === "discard" || entryRace === "expire";
  if (!overlapping) {
    await db.insert(certificationSubmissions).values({ organizationId: org.organizationId, provider: "isometric", localEntityType: "removal",
      localEntityId: f.removalId, submissionType: "removal", status: "submitted", version: 1, submittedAt: new Date("2026-01-01"), externalId: ORIGINAL_EXTERNAL_ID, payloadHash: "original" });
    const [statement] = await db.insert(certifierGhgStatements).values({ organizationId: org.organizationId, facilityId: f.facilityId, reportingPeriodEndOn: "2026-06-30" }).returning();
    f.ghgStatementId = statement.id;
    await db.update(certifierRemovals).set({ ghgStatementId: statement.id }).where(and(eq(certifierRemovals.organizationId, org.organizationId), eq(certifierRemovals.id, f.removalId)));
    await db.insert(certificationSubmissions).values({ organizationId: org.organizationId, provider: "isometric", localEntityType: "ghgStatement", localEntityId: statement.id,
      submissionType: "ghg_statement", status: "submitted", version: 1, externalId: "returned-statement", submittedAt: new Date("2026-01-02"), metadata: { remoteStatus: "FAILED_VERIFICATION", removalIds: [ORIGINAL_EXTERNAL_ID] } });
  }
  const added = await createEmissionEntry(org, { creditBatchId: f.batchId, componentId: "line", occurredOn: shrink || overlapping ? "2026-06-16" : "2026-06-10", values: [{ inputKey: "electricity_use", quantityKind: "energy", magnitude: "2", unit: "kWh" }] });
  const evidence = await insertDocument(org, { entityType: "emission_entry", entityId: added.id, documentType: "pdf", fileName: "Evidence.pdf", fileUrl: "https://example.test/evidence.pdf" });
  documentIds.push(evidence.id);
  const zeros = await recordEmissionZeros(org, { removalId: f.removalId, creditBatchId: f.batchId, componentIds: ["zero"] });
  const realClaims = await vi.importActual<typeof claims>("@/data-access/certification-submissions");
  vi.mocked(claims.claimSubmissionDraft).mockImplementation(realClaims.claimSubmissionDraft);
  vi.mocked(claims.getLatestSubmissionWithExecutor).mockImplementation(realClaims.getLatestSubmissionWithExecutor);
  vi.mocked(claims.recordConfirmedSubmissionIdentity).mockImplementation(realClaims.recordConfirmedSubmissionIdentity);
  vi.mocked(claims.markSubmissionAttemptStarted).mockImplementation(realClaims.markSubmissionAttemptStarted);
  const realReservations = await vi.importActual<typeof reservations>("@/data-access/production-claim-reservations");
  vi.mocked(reservations.reserveProductionEmissionsClaims).mockImplementation(realReservations.reserveProductionEmissionsClaims);
  let competingAttemptId: string | undefined;
  let competingEntryId: string | undefined;
  if (overlapping) {
    // An earlier window wins unreserved entries. For the lease case the other
    // draft has a later window, so only its live reservation wins the value.
    const [other] = await insertRemovalFixture(db, { organizationId: org.organizationId, facilityId: f.facilityId });
    const [application] = await insertOutputApplicationFixture(db, {
      organizationId: org.organizationId, deliveryId: f.deliveryId, code: `AP-OVERLAP-${FILE_TAG}`,
      applicationDate: new Date(entryRace === "discard" ? "2026-06-15" : "2026-06-17"),
      biocharAppliedTons: 0.1, biocharAppliedDryTons: 0.095, fieldSizeHa: 1,
    }, row => row);
    competitor = { id: other.id, applicationId: application.id };
    await db.insert(creditBatchApplications).values({ organizationId: org.organizationId, creditBatchId: f.batchId,
      applicationId: application.id, removalId: other.id, allocatedWetMassKg: 100, allocatedDryMassKg: 95 });
    const extra = await createEmissionEntry(org, { creditBatchId: f.batchId, componentId: "line", occurredOn: "2026-06-10",
      values: [{ inputKey: "electricity_use", quantityKind: "energy", magnitude: "3", unit: "kWh" }] });
    competingEntryId = extra.id;
    const document = await insertDocument(org, { entityType: "emission_entry", entityId: extra.id, documentType: "pdf",
      fileName: "Meter.pdf", fileUrl: "https://example.test/meter.pdf" });
    documentIds.push(document.id);
    if (entryRace === "expire") {
      const reviewed = await getEmissionEntry(org, extra.id);
      const frozenEntrySet = [{ entryId: reviewed.id, contentRevision: reviewed.contentRevision }];
      const [attempt] = await db.insert(certificationSubmissions).values({ organizationId: org.organizationId,
        provider: "isometric", localEntityType: "removal", localEntityId: other.id, submissionType: "removal",
        status: "draft", version: 1, lockedAt: new Date(), payloadSnapshot: { frozenEntrySet } }).returning();
      competingAttemptId = attempt.id;
      await realReservations.reserveProductionEmissionsClaims(org, { removalId: other.id, submissionId: attempt.id,
        creditBatchIds: [], entryClaim: { memberBatchIds: [f.batchId], frozenEntrySet } });
    }
  }
  const transitions = await import("@/data-access/submission-ledger-transitions");
  vi.mocked(ledger.retireStaleSubmissionDraft).mockImplementation(transitions.retireStaleSubmissionDraft);
  vi.mocked(ledger.markSubmissionSubmitted).mockImplementation(transitions.markSubmissionSubmitted);
  const scope = { removalId: f.removalId, facilityId: f.facilityId, memberBatches: [{ id: f.batchId, code: "CB-CORRECTION", removalTemplateId: template.id, startDate: "2026-06-01" }],
    lineages: [{ application: { applicationDate: new Date("2026-06-16") } }] } as RemovalScope;
  const facilityFacts = { templatesById: { [template.id]: { observation } } };
  const inventorySource = makeInventorySourceDocument("doc-test-1");
  const batchesWithSamples = makeContext().batchesWithSamples.map(batch => ({
    ...batch,
    creditBatchId: f.batchId,
  }));
  // This fixture omits production claims, so Application membership is empty.
  // Resolve the inventory Source through the same Sample/batch membership used
  // by the real evidence planner instead.
  inventorySource.binding.lineage = {
    entityType: "sample",
    entityId: batchesWithSamples[0].samples[0].id,
    entityLabel: batchesWithSamples[0].samples[0].sampleCode,
  };
  vi.mocked(context.resolveScopeForRemoval).mockResolvedValue({ memberBatches: [] } as unknown as RemovalScope);
  vi.mocked(context.loadRemovalSubmissionContext).mockImplementation(async (_org, _id, options) => {
    const [application] = await db.select().from(applications).where(and(
      eq(applications.organizationId, org.organizationId), eq(applications.id, f.applicationId)));
    scope.lineages[0].application.applicationDate = application.applicationDate;
    const facts = await loadBatchEmissionContext(org, f.facilityId, scope.memberBatches, facilityFacts,
      { ownedRemovalId: f.removalId, claimedAttempt: { removalId: f.removalId, submissionId: options?.claimedSubmissionId }, loadCorrection: loadRemovalEntryCorrection });
    const latest = await realClaims.getLatestSubmission(org, { provider: "isometric", localEntityType: "removal",
      submissionType: "removal", localEntityId: f.removalId });
    const frozen = frozenEntriesForAttempt(latest, facts, options?.liveEntrySelection);
    const entries = await loadRemovalEntryContext(org, scope, facts, facilityFacts, frozen);
    if (options?.liveEntrySelection) {
      expect(frozenEntriesForAttempt(latest, facts)).toContainEqual(expect.objectContaining({ entryId: added.id }));
      expect(entries?.contributions.selectedEntryIds).toContain(added.id);
      if (competingEntryId) expect(entries?.contributions.selectedEntryIds).toContain(competingEntryId);
    }
    const result = makeContext(undefined, { observedMemberEntries: collectObservedMemberEntries(facts.batchFacts), facilityId: f.facilityId, removalId: f.removalId, removalTemplate: template, lineSources,
      latestSubmission: null, memberBatchClaims: [], batchesWithSamples, removalEntryContext: entries });
    result.memberBatches[0] = { ...result.memberBatches[0], id: f.batchId, removalTemplateId: template.id };
    result.mapping = { ...result.mapping!, facilityId: f.facilityId };
    result.blueprintsForTemplate.push({ key: "grid_electricity_use", display_name: "Electricity", inputs: [{ input_key: "electricity_use", quantity_kind: "energy", compatible_unit: "kWh", data_shape: "SCALAR" }] } as never);
    return result;
  });
  vi.mocked(sources.collectCandidateSourceDocumentsForRemoval).mockImplementation(async (_ctx, args) =>
    [inventorySource, ...emissionEntrySourceCandidates(args.entryContributions)]);
  // Build uses the contributions supplied by its context, including the claim-scoped freshness read.
  vi.mocked(sources.resolveSourceBindingCandidates).mockImplementation(async (_ctx, args) => args.candidates.map(candidate => ({ ...candidate, sourceId: `src-${candidate.documentId}` })));
  vi.mocked(isometric.createDatapoint).mockImplementation(vi.fn(fakeExternalIds("dp")) as never);
  vi.mocked(isometric.createGhgEntry).mockImplementation(vi.fn(fakeExternalIds(`rmv-${FILE_TAG}`)) as never);
  if (entryRace) {
    const expireLease = (id: string) => db.update(certificationSubmissions).set({ lockedAt: new Date(0) }).where(and(
      eq(certificationSubmissions.organizationId, org.organizationId), eq(certificationSubmissions.id, id)));
    if (interrupt) vi.mocked(reservations.rejectSubmissionAndReleaseProductionClaims).mockResolvedValueOnce(undefined);
    vi.mocked(reservations.reserveProductionEmissionsClaims).mockImplementationOnce(async (ctx, args) => {
      const current = await getEmissionEntry(ctx, added.id);
      expect(args.entryClaim?.observedMemberEntries).toContainEqual({
        entryId: current.id, contentRevision: current.contentRevision, version: current.version,
        heldForRemovalId: current.heldForRemovalId,
      });
      if (competingEntryId) {
        expect(args.entryClaim?.observedMemberEntries?.map(entry => entry.entryId)).toContain(competingEntryId);
        expect(args.entryClaim?.frozenEntrySet.map(entry => entry.entryId)).not.toContain(competingEntryId);
      }
      if (interrupt) {
        await realReservations.reserveProductionEmissionsClaims(ctx, args);
        throw new Error("Interrupted after reservation");
      }
      if (entryRace === "discard") {
        await expect(realRemovals.discardLocalRemovalDraft(ctx, f.facilityId, competitor!.id)).resolves.toEqual({ releasedSliceCount: 1 });
      } else if (entryRace === "expire") {
        await expireLease(competingAttemptId!);
      } else await createEmissionEntry(ctx, { creditBatchId: f.batchId, componentId: "line", occurredOn: "2026-06-10",
        values: [{ inputKey: "electricity_use", quantityKind: "energy", magnitude: "3", unit: "kWh" }] });
      return realReservations.reserveProductionEmissionsClaims(ctx, args);
    });
    let interruptedDraftId: string | undefined;
    if (interrupt) {
      await expect(submitRemoval({ orgCtx: org, removalId: f.removalId })).rejects.toThrow("Interrupted after reservation");
      const draft = await realClaims.getLatestSubmission(org, { provider: "isometric", localEntityType: "removal",
        submissionType: "removal", localEntityId: f.removalId });
      expect(draft).toMatchObject({ status: "draft", externalId: null });
      expect(await getEmissionEntry(org, added.id)).toMatchObject({ sendReservedBySubmissionId: draft!.id });
      await expireLease(competingAttemptId!);
      interruptedDraftId = draft!.id;
      await expireLease(interruptedDraftId);
    }
    await expect(submitRemoval({ orgCtx: org, removalId: f.removalId })).rejects.toMatchObject({
      code: "conflict", message: EMISSION_ENTRIES_CHANGED, retryable: true,
    });
    if (interrupt) {
      expect(reservations.reserveProductionEmissionsClaims).toHaveBeenCalledTimes(2);
      expect(reservations.reserveProductionEmissionsClaims).toHaveBeenLastCalledWith(org, expect.objectContaining({ submissionId: interruptedDraftId }));
    }
    expect(isometric.createGhgEntry).not.toHaveBeenCalled();
    expect(isometric.createDatapoint).not.toHaveBeenCalled();
    expect(isometricClientFake.post).not.toHaveBeenCalled();
    const memberEntries = await db.select().from(emissionEntries).where(and(
      eq(emissionEntries.organizationId, org.organizationId), eq(emissionEntries.creditBatchId, f.batchId)));
    expect(memberEntries).toHaveLength(zeros.entryIds.length + 2);
    for (const entry of memberEntries) {
      // Retirement only clears the losing submitter's claims.
      expect(entry.sendReservedBySubmissionId).toBe(entry.id === competingEntryId ? competingAttemptId ?? null : null);
    }
    if (overlapping) {
      expect(await realClaims.getLatestSubmission(org, { provider: "isometric", localEntityType: "removal",
        submissionType: "removal", localEntityId: f.removalId })).toMatchObject({ status: "superseded", lockedAt: null });
      expect(context.loadRemovalSubmissionContext).toHaveBeenLastCalledWith(org, f.removalId,
        expect.objectContaining({ liveEntrySelection: true }));
    }
    const [batch] = await db.select().from(creditBatches).where(and(
      eq(creditBatches.organizationId, org.organizationId), eq(creditBatches.id, f.batchId)));
    const [delivery] = await db.select().from(deliveries).where(and(
      eq(deliveries.organizationId, org.organizationId), eq(deliveries.id, f.deliveryId)));
    expect(batch.productionEmissionsClaimReservedBySubmissionId).toBeNull();
    expect(delivery.transportReservedBySubmissionId).toBeNull();
    return;
  }
  if (interrupt) {
    // Model process loss: the committed draft survives without failure cleanup.
    vi.mocked(reservations.rejectSubmissionAndReleaseProductionClaims).mockResolvedValueOnce(undefined);
    vi.mocked(reservations.reserveProductionEmissionsClaims).mockRejectedValueOnce(new Error("Interrupted before reservation"));
    await expect(submitRemoval({ orgCtx: org, removalId: f.removalId })).rejects.toThrow("Interrupted before reservation");
    const latest = await realClaims.getLatestSubmission(org, { provider: "isometric", localEntityType: "removal", submissionType: "removal", localEntityId: f.removalId });
    expect(latest).toMatchObject({ status: "draft", version: 2 });
    expect(await getEmissionEntry(org, added.id)).toMatchObject({ sentByRemovalId: null, sendReservedBySubmissionId: null });
    expect(isometric.createGhgEntry).not.toHaveBeenCalled();
    await db.update(certificationSubmissions).set({ lockedAt: new Date(0) }).where(and(
      eq(certificationSubmissions.organizationId, org.organizationId), eq(certificationSubmissions.id, latest!.id)));
  }
  await expect(submitRemoval({ orgCtx: org, removalId: f.removalId })).resolves.toMatchObject({ version: 2 });
  expect(context.loadRemovalSubmissionContext).toHaveBeenCalledWith(org, f.removalId, expect.objectContaining({ liveEntrySelection: true }));
  for (const id of [added.id, ...zeros.entryIds]) expect(await getEmissionEntry(org, id)).toMatchObject({ sentByRemovalId: f.removalId, sendReservedBySubmissionId: null });
  const [old] = await db.select().from(certificationSubmissions).where(and(eq(certificationSubmissions.organizationId, org.organizationId), eq(certificationSubmissions.externalId, ORIGINAL_EXTERNAL_ID)));
  expect(old.status).toBe("superseded");
  expect(isometric.createGhgEntry).toHaveBeenCalledOnce();
  if (shrink) {
    // The successful version above really reserved and stamped the entry. Return
    // that version, then correct the application through the normal locked writer.
    const sent = await realClaims.getLatestSubmission(org, { provider: "isometric", localEntityType: "removal", submissionType: "removal", localEntityId: f.removalId });
    expect(sent?.externalId).toBeTruthy();
    expect(sent?.payloadSnapshot).toMatchObject({ frozenEntrySet: expect.arrayContaining([
      expect.objectContaining({ entryId: added.id }),
    ]) });
    returnedEntryIds.push(sent!.externalId!);
    const [application] = await db.select().from(applications).where(and(
      eq(applications.organizationId, org.organizationId), eq(applications.id, f.applicationId)));
    await db.transaction(tx => updateApplicationInTransaction(org, tx, {
      applicationId: application.id, expectedVersion: application.version,
      applicationDate: new Date("2026-06-15T00:00:00Z"),
    }));
    await expect(submitRemoval({ orgCtx: org, removalId: f.removalId })).rejects.toThrow(
      /This Removal sent the .* of 2026-06-16.*, which is now outside the Removal period\./,
    );
    expect(isometric.createGhgEntry).toHaveBeenCalledOnce();
    expect(await getEmissionEntry(org, added.id)).toMatchObject({ sentByRemovalId: f.removalId, sendReservedBySubmissionId: null });
    const [stillSent] = await db.select().from(certificationSubmissions).where(and(
      eq(certificationSubmissions.organizationId, org.organizationId), eq(certificationSubmissions.id, sent!.id)));
    expect(stillSent.status).toBe("submitted");
  }
});
