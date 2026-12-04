import { removalFindingFixLink } from "@/lib/certification/removal-finding-links";
import { deriveRemovalEntryInputs } from "@/lib/certification/removal-entry-inputs";
import { lineFileEvidenceFacts } from "../../../tests/helpers/line-file-evidence-facts";
import { describe, expect, it, vi } from "vitest";
import { makeContext, REMOVAL_ID, setDurabilityMeasurementSamplesEnabled } from "../../../tests/fixtures/submit-removal-orchestrator";
import { makeTestOrgContext } from "../../../tests/helpers/test-org";
import { make1000YearSequestrationTemplate } from "../../../tests/fixtures/submit-removal-templates";
import { reviewedTemplateSources } from "../../../tests/helpers/template-line-sources";
import * as build from "@/lib/certification/removal-submission-build";
import { env } from "@/config/env";
import { loadRemovalSubmissionContext } from "@/lib/certification/certify-context-core";
import { submitRemoval } from "./submit-removal";
import { SafeError } from "@/lib/errors";
import { describeFeedstockTypeMappingGap } from "@/lib/certification/feedstock-type-mapping";
import { collectContextRemovalBlockers, evaluateRemovalBlockers } from "./removal-blockers-gate";
import { prepareRemovalSubmission, REMOVAL_PREPARATION_BLOCKERS } from "@/lib/certification/removal-submission-prepare";
import { assertEntityReadinessGapsResolved, buildRemovalSubmissionBuild, removalTemplateTierCompatibilityBlocker } from "@/lib/certification/removal-submission-build";
import { assertSupportedDurabilityConfiguration } from "@/lib/certification/durability-measurement-samples";
import * as ledger from "@/data-access/certification";
import * as claims from "@/data-access/certification-submissions";
import * as evidence from "./ensure-evidence-ledgers";
import * as mirror from "./sources-mirror-core";
import { createDatapoint, createGhgEntry } from "@/lib/isometric";
import { toRemovalReadinessFacts } from "@/lib/certification/readiness-facts";
import { deriveRemovalReadiness } from "@/lib/certification/readiness";

import * as productionBatches from "@/data-access/certifier-production-batches";
import { getCreditBatchUndeletableRemovalCodes } from "@/data-access/credit-batch-removal-holders";

const orgCtx = makeTestOrgContext();
const mappingGap = { creditBatchId: "batch", creditBatchCode: "CB-1", feedstockTypeId: "type", feedstockTypeName: "Wood" };

// Frozen pre-refactor data-check sequence, including its first-failure build.
async function oldFirstMessage(ctx: ReturnType<typeof makeContext>) {
  try {
    if (ctx.feedstockTypeMappingGaps.length) throw new SafeError(ctx.feedstockTypeMappingGaps.map(describeFeedstockTypeMappingGap).join(" "));
    assertEntityReadinessGapsResolved(ctx.entityReadinessGaps);
    const preparation = prepareRemovalSubmission(ctx);
    if (!preparation.prepared) throw new SafeError(preparation.blockers[0]?.message ?? REMOVAL_PREPARATION_BLOCKERS.noTemplate);
    const { prepared } = preparation;
    // Frozen body of the removed firstSubmitBlockerMessage helper.
    const tierBlocker = removalTemplateTierCompatibilityBlocker(ctx, prepared.removalTemplate);
    const message = (() => {
      const structuralBlocker = preparation.blockers.find((blocker) => blocker.code !== "durabilityUnavailable");
      if (structuralBlocker) return structuralBlocker.message;
      if (tierBlocker) return tierBlocker;
      const durabilityBlocker = preparation.blockers.find((blocker) => blocker.code === "durabilityUnavailable");
      return durabilityBlocker?.message ?? null;
    })();
    if (message) throw new SafeError(message);
    if (prepared.hasDurabilityComponents) assertSupportedDurabilityConfiguration(ctx.batchesWithSamples);
    if (!ctx.memberBatches.length) throw new SafeError("This Removal has no credit batches.");
    if (!ctx.batchesWithSamples[0]?.durabilityOption) throw new SafeError("Facility durability tier could not be resolved. Reload and retry.");
    await buildRemovalSubmissionBuild({ orgCtx, removalId: REMOVAL_ID, ctx, prepared, sourceIds: [] });
    return undefined;
  } catch (error) {
    if (!(error instanceof SafeError)) throw error;
    return error.message;
  }
}

describe("Removal preflight", () => {
  it("uses the same undeletable-holder refusal in readiness and submission", async () => {
    const inputs = await productionBatches.getProductionBatchRegistryInputs(orgCtx, []);
    vi.mocked(productionBatches.getProductionBatchRegistryInputs).mockResolvedValue(inputs.map(input => ({
      ...input, endedAt: "2026-02-01T00:00:00.000Z", latestEndingRunCode: "RUN-OVER",
    })));
    vi.mocked(getCreditBatchUndeletableRemovalCodes).mockResolvedValue(
      new Map(inputs.map(input => [input.creditBatchId, ["REM-SENT", "REM-RETURNED"]])),
    );
    const ctx = makeContext();
    const [blocker] = await evaluateRemovalBlockers({ orgCtx, removalId: REMOVAL_ID, ctx });
    expect(blocker.message).toContain("Removal REM-SENT and Removal REM-RETURNED were sent to Isometric and cannot be deleted");
    expect(blocker.message).not.toContain("Discard or delete");
    expect(getCreditBatchUndeletableRemovalCodes).toHaveBeenCalledWith(
      orgCtx, inputs.map(input => input.creditBatchId),
    );
    vi.mocked(loadRemovalSubmissionContext).mockResolvedValue(ctx);
    await expect(submitRemoval({ orgCtx, removalId: REMOVAL_ID, confirmProduction: true }))
      .rejects.toThrow(blocker.message);
    expect(createDatapoint).not.toHaveBeenCalled();
    expect(createGhgEntry).not.toHaveBeenCalled();
  });

  it("shows the overlong run span in readiness and refuses submit before registry writes", async () => {
    const inputs = await productionBatches.getProductionBatchRegistryInputs(orgCtx, []);
    vi.mocked(productionBatches.getProductionBatchRegistryInputs).mockResolvedValue(inputs.map(input => ({
      ...input, endedAt: "2026-02-01T00:00:00.000Z", latestEndingRunCode: "RUN-OVER",
    })));
    const ctx = makeContext();
    const blockers = await evaluateRemovalBlockers({ orgCtx, removalId: REMOVAL_ID, ctx });
    expect(blockers).toEqual([expect.objectContaining({
      message: expect.stringContaining("Production run RUN-OVER"), fixTarget: "batchDetails",
    })]);
    expect(blockers[0].message).toContain("Discard or delete every Removal");
    expect(blockers[0].message).toContain("including this one");
    vi.mocked(loadRemovalSubmissionContext).mockResolvedValue(ctx);
    await expect(submitRemoval({ orgCtx, removalId: REMOVAL_ID, confirmProduction: true }))
      .rejects.toThrow("Production run RUN-OVER");
    expect(createDatapoint).not.toHaveBeenCalled();
    expect(createGhgEntry).not.toHaveBeenCalled();
  });

  it.each([
    ["happy path", () => makeContext()],
    ["mapping before entity", () => makeContext(undefined, { feedstockTypeMappingGaps: [mappingGap], entityReadinessGaps: ["Record Sample moisture"] })],
    ["template", () => makeContext(undefined, { removalTemplate: null })],
    ["unresolved tier", () => makeContext(undefined, { batchesWithSamples: [] })],
    ["entity evidence", () => makeContext(undefined, { entityReadinessGaps: ["Record Sample moisture"] })],
    ["delivery evidence", () => makeContext(undefined, { submissionLineageBlockers: [{ kind: "deliveryProof", instruction: "Attach a delivery receipt, bill of lading or delivery photo before submitting.", fact: "Delivery DL-1 has no proof of delivery.", detail: "Delivery DL-1 has no proof of delivery.", fixTarget: "deliveryEvidence", record: { id: "delivery", code: "DL-1" } }] })],
    ["missing mass", () => { const ctx = makeContext(); ctx.runs[0].biocharDryMassKg = null; return ctx; }],
    ["missing runs", () => makeContext(undefined, { runs: [] })],
  ] as const)("preserves the first refusal: %s", async (_label, fixture) => {
    const ctx = fixture();
    const blockers = await evaluateRemovalBlockers({ orgCtx, removalId: REMOVAL_ID, ctx });
    expect(blockers[0]?.message).toBe(await oldFirstMessage(ctx));
    if (_label !== "happy path") expect(blockers.length).toBeGreaterThan(0);
    else expect(blockers).toEqual([]);
  });

  it("collects independent context failures in throw order and retains the Sample target", () => {
    const blockers = collectContextRemovalBlockers(makeContext(undefined, {
      feedstockTypeMappingGaps: [mappingGap], entityReadinessGaps: ["Record Sample moisture"],
      entityReadinessIssues: [{ key: "sampleMoisture", label: "Sample moisture", fixTarget: "labSamples", affectedRecords: [] }],
      batchesWithSamples: [],
    }));
    expect(blockers.map(({ code }) => code)).toEqual(["feedstockTypeMapping", "entityReadiness", "durabilityUnresolved"]);
    expect(blockers[1].fixTarget).toBe("labSamples");
  });

  it.each([undefined, [], ["labSamples", "applications"]] as const)("does not guess an entity target from %j", (targets) => {
    const ctx = makeContext(undefined, {
      entityReadinessGaps: ["Complete the source records."],
      entityReadinessIssues: targets?.map((fixTarget) => ({ key: "sampleMoisture", label: "Sample moisture", fixTarget, affectedRecords: [] })),
    });
    expect(collectContextRemovalBlockers(ctx)[0]).toMatchObject({ code: "entityReadiness", fixTarget: null });
  });

  it.each([
    ["noProject", { mapping: null }],
    ["noCredentials", { hasOrgCredentials: false }],
    ["templateOutOfDate", { unresolvedBlueprintKeys: ["retired"] }],
    ["emptyTemplate", { removalTemplate: { ...make1000YearSequestrationTemplate(), groups: [] } }],
  ] satisfies Array<[keyof typeof REMOVAL_PREPARATION_BLOCKERS, Partial<ReturnType<typeof makeContext>>]>)("does not guess a repair target for %s", (code, overrides) => {
    const blockers = collectContextRemovalBlockers(makeContext(undefined, overrides));
    expect(blockers.find((blocker) => blocker.message === REMOVAL_PREPARATION_BLOCKERS[code])?.fixTarget).toBeNull();
  });

  it("uses the template blocker destination when the preparation code has one", () => {
    const ctx = makeContext();
    ctx.removalTemplate!.credit_type = "REDUCTION";
    expect(collectContextRemovalBlockers(ctx)[0]).toMatchObject({ code: "notRemovalTemplate", fixTarget: "templateSetup" });
  });

  it("keeps the Check step and action label on a compiled vehicle mapping refusal", async () => {
    const href = "/settings/removal-templates?facility=f&setup=check&template=t";
    const detail = "Map this vehicle type in the Removal template setup.";
    const ctx = makeContext(undefined, { submissionLineageBlockers: [{
      kind: "deliveryVehicle", instruction: detail, fact: "Delivery DL-1 has no mapped component.", detail,
      fixTarget: "certificationTemplates", record: { id: "delivery", code: "DL-1", href },
    }] });
    const [blocker] = await evaluateRemovalBlockers({ orgCtx, removalId: REMOVAL_ID, ctx });
    expect(removalFindingFixLink(blocker, "f")).toEqual({ label: "Map vehicle types", href });
  });

  it.each([
    { targets: ["deliveries"], label: "Edit DL-0", href: "/deliveries/0?mode=edit" },
    { targets: ["deliveries", "deliveries"], label: "Review deliveries", href: "/deliveries?facility=f" },
    { targets: ["deliveries", "certificationTemplates"], label: "Edit DL-0", href: "/deliveries/0?mode=edit" },
  ] as const)("opens the repair for $targets", async ({ targets, label, href }) => {
    const ctx = makeContext(undefined, { submissionLineageBlockers: targets.map((fixTarget, index) => ({
      kind: "deliveryVehicle", fact: "Missing vehicle assignment.", detail: `Fix DL-${index}.`, instruction: "Review the delivery.", fixTarget,
      record: { id: String(index), code: `DL-${index}`, href: fixTarget === "deliveries" ? `/deliveries/${index}?mode=edit` : "/settings/removal-templates?facility=f&setup=check" },
    })) });
    const [finding] = await evaluateRemovalBlockers({ orgCtx, removalId: REMOVAL_ID, ctx });
    expect(removalFindingFixLink(finding, "f")).toEqual({ label, href });
  });

  it("uses the lineage target for the build's exact joined lineage refusal", async () => {
    const detail = "Delivery DL-1 has no proof of delivery.";
    const ctx = makeContext(undefined, { submissionLineageBlockers: [{ kind: "deliveryProof", instruction: "", fact: detail, detail, fixTarget: "deliveryEvidence", record: { id: "delivery", code: "DL-1" } }] });
    expect(await evaluateRemovalBlockers({ orgCtx, removalId: REMOVAL_ID, ctx })).toEqual([
      { code: "buildRefused", message: `Removal submission blocked:\n${detail}`, fixTarget: "deliveryEvidence" },
    ]);
  });

  it.each([
    ["shared targets", ["deliveryEvidence", "deliveryEvidence"], "deliveryEvidence"],
    ["mixed targets", ["deliveryEvidence", "deliveryDistances"], "deliveryEvidence"],
  ] as const)("uses only the refused lineage blockers for %s", async (_label, targets, fixTarget) => {
    const ctx = makeContext(undefined, { submissionLineageBlockers: targets.map((target, index) => ({
      kind: "deliveryProof", instruction: "Attach evidence.", fact: "Missing evidence.",
      detail: `Delivery DL-${index} needs attention.`, fixTarget: target,
      record: { id: `delivery-${index}`, code: `DL-${index}` },
    })) });
    expect(() => build.assertSubmissionLineageResolved(ctx.submissionLineageBlockers)).toThrow(SafeError);
    expect(() => build.assertSubmissionLineageResolved(ctx.submissionLineageBlockers)).toThrow(build.SubmissionLineageError);
    expect(await evaluateRemovalBlockers({ orgCtx, removalId: REMOVAL_ID, ctx })).toEqual([{
      code: "buildRefused", fixTarget,
      message: `Removal submission blocked:\n${ctx.submissionLineageBlockers.map(blocker => blocker.detail).join("\n")}`,
    }]);
  });

  it.each([
    ["mass", "Removal submission blocked:\nProduction run PR-1 has no dry mass."],
    ["window", "The Removal reporting window is inverted."],
    ["coincidentally equal lineage detail", "Delivery DL-1 has no proof of delivery."],
    ["coincidentally equal aggregate", "Removal submission blocked:\nDelivery DL-1 has no proof of delivery."],
  ])("does not attribute a %s build error to an unrelated lineage blocker", async (_label, message) => {
    const spy = vi.spyOn(build, "buildRemovalSubmissionBuild").mockRejectedValue(new SafeError(message));
    try {
      const ctx = makeContext(undefined, { submissionLineageBlockers: [{ kind: "deliveryProof", instruction: "Attach a delivery receipt, bill of lading or delivery photo before submitting.", fact: "Delivery DL-1 has no proof of delivery.", detail: "Delivery DL-1 has no proof of delivery.", fixTarget: "deliveryEvidence", record: { id: "delivery", code: "DL-1" } }] });
      expect(await evaluateRemovalBlockers({ orgCtx, removalId: REMOVAL_ID, ctx })).toEqual([{ code: "buildRefused", message, fixTarget: null }]);
    } finally { spy.mockRestore(); }
  });

  it("does not perform submission side effects even on a successful build", async () => {
    expect(await evaluateRemovalBlockers({ orgCtx, removalId: REMOVAL_ID, ctx: makeContext() })).toEqual([]);
    expect(claims.claimSubmissionDraft).not.toHaveBeenCalled();
    expect(ledger.appendSyncEvent).not.toHaveBeenCalled();
    expect(evidence.ensureEvidenceLedgersFromContext).not.toHaveBeenCalled();
    expect(mirror.mirrorCandidateSourcesForSubmission).not.toHaveBeenCalled();
    expect(createDatapoint).not.toHaveBeenCalled();
    expect(createGhgEntry).not.toHaveBeenCalled();
  });

  it("preserves tier mismatch precedence over durability availability and configuration", async () => {
    setDurabilityMeasurementSamplesEnabled(false);
    const ctx = makeContext();
    ctx.removalTemplate = make1000YearSequestrationTemplate();
    ctx.lineSources = reviewedTemplateSources(ctx.removalTemplate);
    const blockers = collectContextRemovalBlockers(ctx);
    expect(blockers[0].code).toBe("durabilityTier");
    expect(blockers.some((blocker) => blocker.code === "durabilityConfiguration")).toBe(true);
    expect(blockers[0].message).toBe(await oldFirstMessage(ctx));
  });

  it("runs the build with empty Sources only after a clear context and propagates unexpected errors", async () => {
    const spy = vi.spyOn(build, "buildRemovalSubmissionBuild");
    const failure = new Error("unexpected build failure");
    spy.mockRejectedValue(failure);
    await expect(evaluateRemovalBlockers({ orgCtx, removalId: REMOVAL_ID, ctx: makeContext() })).rejects.toBe(failure);
    expect(spy).toHaveBeenCalledWith(expect.objectContaining({ sourceIds: [] }));
    spy.mockClear();
    await evaluateRemovalBlockers({ orgCtx, removalId: REMOVAL_ID, ctx: makeContext(undefined, { feedstockTypeMappingGaps: [mappingGap] }) });
    expect(spy).not.toHaveBeenCalled();
  });

  it("keeps production confirmation after context failures and before member/build failures", async () => {
    const previous = env.ISOMETRIC_ENVIRONMENT;
    env.ISOMETRIC_ENVIRONMENT = "production";
    try {
      const ctx = makeContext(undefined, { memberBatches: [], entityReadinessGaps: ["Record Sample moisture"] });
      vi.mocked(loadRemovalSubmissionContext).mockResolvedValue(ctx);
      await expect(submitRemoval({ orgCtx, removalId: REMOVAL_ID })).rejects.toThrow("Complete these fields before submitting the Removal:\nRecord Sample moisture");
      ctx.entityReadinessGaps = [];
      await expect(submitRemoval({ orgCtx, removalId: REMOVAL_ID })).rejects.toThrow("Confirm you want to write to the production Isometric environment.");
      await expect(submitRemoval({ orgCtx, removalId: REMOVAL_ID, confirmProduction: true })).rejects.toThrow("This Removal has no credit batches.");
    } finally {
      env.ISOMETRIC_ENVIRONMENT = previous;
    }
  });

  it("carries the tier compatibility refusal into readiness", () => {
    const ctx = makeContext();
    const message = removalTemplateTierCompatibilityBlocker(ctx, make1000YearSequestrationTemplate());
    expect(message).toBeTruthy();
    const facts = toRemovalReadinessFacts({ ...makeContext(), templateTierBlocker: message });
    expect(deriveRemovalReadiness(facts)).toMatchObject({ state: "blocked", reasons: expect.arrayContaining([message]) });
  });
});

it("retains typed empty-line and contribution blockers with entry compilation enabled", () => {
  const ctx = makeContext();
  ctx.removalEntryContext = { lineFileEvidence: [], observationId: "observation", semanticFingerprint: "fingerprint", contributions: {
    manifest: [], inputs: [], entrySet: [], selectedEntryIds: [], sentSingleComponentIds: [],
    blockers: [{ code: "singleLineMultipleEntries", message: "Create separate Removals for these batches.", creditBatchId: "batch", fixTarget: "emissions" }],
  } };
  ctx.emissionLines = [{ componentId: "line", blocker: { code: "lineHasNoSource", message: "Record a value or confirm that this component has no emissions for this Removal.", fixTarget: "emissions" } }] as typeof ctx.emissionLines;
  expect(collectContextRemovalBlockers(ctx).map((blocker) => blocker.code)).toEqual(["singleLineMultipleEntries", "lineHasNoSource"]);
});
it("deduplicates the same contribution and line blocker but keeps distinct batches and components", () => {
  const ctx = makeContext();
  const blocker = { code: "entryMissingEvidence" as const, message: "Add a file.", fixTarget: "emissions" as const,
    lineRef: { componentId: "line", displayName: "Electricity" } };
  ctx.removalEntryContext = { lineFileEvidence: [], observationId: "observation", semanticFingerprint: "fingerprint", contributions: {
    manifest: [], inputs: [], entrySet: [], selectedEntryIds: [], sentSingleComponentIds: [], blockers: [{ ...blocker, creditBatchId: "batch" }],
  } };
  ctx.emissionLinesByBatchId = { batch: [{ componentId: "line", blocker }, { componentId: "other", blocker: { ...blocker, lineRef: { componentId: "other", displayName: "Other" } } }],
    second: [{ componentId: "line", blocker }] } as unknown as NonNullable<typeof ctx.emissionLinesByBatchId>;
  expect(collectContextRemovalBlockers(ctx)).toHaveLength(3);
});

it("keeps the contribution's component display name in the gate without a line projection", () => {
  const ctx = makeContext();
  const { observation } = lineFileEvidenceFacts();
  const window = { start: "2026-01-01", end: "2026-02-01" };
  const batchId = ctx.memberBatches[0].id;
  const contributions = deriveRemovalEntryInputs({
    removalId: REMOVAL_ID, memberBatchIds: [batchId], observation, window,
    contenders: [{ contenderKind: "draft", removalId: REMOVAL_ID, creditBatchIds: [batchId], createdAt: window.start, window }],
    entries: [{ id: "entry", creditBatchId: batchId, componentId: "component", contentRevision: 1,
      kind: "value", lineRule: "additive", occurredOn: "2026-01-10", deletedAt: null,
      sentByRemovalId: null, confirmedForRemovalId: null, sendReservedBySubmissionId: null,
      counts: false, values: [], evidenceDocumentIds: [] }],
    reservations: [], nowMs: 0,
  });
  ctx.removalEntryContext = { lineFileEvidence: [], observationId: "observation", semanticFingerprint: "fingerprint", contributions };
  ctx.emissionLines = [];
  ctx.emissionLinesByBatchId = {};
  const blockers = collectContextRemovalBlockers(ctx);
  expect(blockers).toEqual([expect.objectContaining({
    code: "lineNeedsReview", fixTarget: "emissions", creditBatchId: batchId,
    lineRef: { componentId: "component", displayName: "Energy" },
  })]);
});
