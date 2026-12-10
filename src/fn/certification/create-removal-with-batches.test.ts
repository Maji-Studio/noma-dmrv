import { lineFileEvidenceFacts } from "../../../tests/helpers/line-file-evidence-facts";
import { deriveBatchEmissionLines } from "@/lib/certification/emission-lines";
import { buildTransportCoverage } from "@/lib/certification/certify-transport-coverage";
import { removalTemplateBlocker } from "@/lib/certification/removal-template-blockers";
import { buildSelectableBatchesData } from "@/lib/certification/selectable-batches";
import { unsupportedTemplate } from "../../../tests/fixtures/isometric/unsupported-template";
import { findUnbindableTemplateInputs } from "@/lib/isometric/template-binding-coverage";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createRemovalWithBatchesAction } from "./create-removal-with-batches";

const mocks = vi.hoisted(() => ({
  listUngroupedCreditBatches: vi.fn(),
  buildCreditBatchContexts: vi.fn(),
  createRemovalWithCreditBatches: vi.fn(),
  loadFacilityCertifierFacts: vi.fn(),
  requireOrgContext: vi.fn(),
  requireOrgFacility: vi.fn(),
}));

vi.mock("@/data-access/certifier-removals", () => ({
  listUngroupedCreditBatches: mocks.listUngroupedCreditBatches,
  createRemovalWithCreditBatches: mocks.createRemovalWithCreditBatches,
}));

vi.mock("@/data-access/utils", () => ({
  requireOrgFacility: mocks.requireOrgFacility,
}));

vi.mock("@/lib/auth/server", () => ({
  requireOrgContext: mocks.requireOrgContext,
}));

vi.mock("@/lib/log", () => ({
  logger: {
    child: () => ({ info: vi.fn() }),
  },
}));

vi.mock("@/lib/certification/certify-context-core", () => ({
  buildCreditBatchContexts: mocks.buildCreditBatchContexts,
  loadFacilityCertifierFacts: mocks.loadFacilityCertifierFacts,
}));

const FACILITY_ID = "00000000-0000-4000-8000-000000000001";
const CREDIT_BATCH_ID = "00000000-0000-4000-8000-000000000002";
const ORG_CONTEXT = {
  userId: "user-1",
  organizationId: "org-1",
  orgRole: "admin",
  isPlatformAdmin: false,
} as const;

describe("createRemovalWithBatchesAction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireOrgContext.mockResolvedValue(ORG_CONTEXT);
    mocks.loadFacilityCertifierFacts.mockResolvedValue({
      facilityTimezone: "UTC",
      hasOrgCredentials: false,
      mapping: null,
      currentTemplate: null,
      missingCurrentTemplateId: null,
      unbindableTemplateInputs: [],
      unresolvedBlueprintKeys: [],
    });
  });

  it("rejects incomplete facility setup before grouping any batches", async () => {
    const result = await createRemovalWithBatchesAction({
      facilityId: FACILITY_ID,
      creditBatchIds: [CREDIT_BATCH_ID],
    });

    expect(result).toEqual({
      success: false,
      error:
        "Complete this facility's certification setup before grouping credit batches.",
    });
    expect(mocks.requireOrgFacility).toHaveBeenCalledWith(
      ORG_CONTEXT,
      FACILITY_ID,
    );
    expect(mocks.buildCreditBatchContexts).not.toHaveBeenCalled();
    expect(mocks.createRemovalWithCreditBatches).not.toHaveBeenCalled();
  });
});

const CONNECTED = {
  facilityTimezone: "UTC",
  hasOrgCredentials: true, mapping: { externalFacilityId: "fcl-1" }, currentTemplate: null,
  missingCurrentTemplateId: null, unresolvedBlueprintKeys: [], unbindableTemplateInputs: [],
};
function batchContext() {
  return {
    facilityId: FACILITY_ID, removalId: null, memberBatches: [{ id: CREDIT_BATCH_ID, code: "CB-1", removalTemplateId: "pinned-reviewed" }],
    mapping: CONNECTED.mapping, removalTemplate: { id: "pinned-reviewed" }, templateBlockers: [] as import("@/lib/certification/removal-template-blockers").RemovalTemplateBlocker[],
    unresolvedBlueprintKeys: [], unbindableTemplateInputs: [], hasSubmittableRuns: true,
    requiredTransportCategories: [], submissionLineageBlockers: [], durabilityConfigurationBlockers: [],
  };
}
function contexts(context = batchContext()) {
  return { contextsByBatch: { [CREDIT_BATCH_ID]: context }, accountingByBatch: {} };
}

it.each([
  { currentTemplate: null },
  { missingCurrentTemplateId: "deleted-default" },
  { unbindableTemplateInputs: findUnbindableTemplateInputs(unsupportedTemplate()) },
  { unresolvedBlueprintKeys: ["unknown_default_blueprint"] },
])("groups a ready pin regardless of default-template advice (%j)", async (advice) => {
  mocks.requireOrgContext.mockResolvedValue(ORG_CONTEXT);
  const facts = { ...CONNECTED, ...advice };
  mocks.loadFacilityCertifierFacts.mockResolvedValue(facts);
  mocks.buildCreditBatchContexts.mockResolvedValue(contexts());
  mocks.createRemovalWithCreditBatches.mockResolvedValue("removal-1");
  mocks.listUngroupedCreditBatches.mockResolvedValue([{ id: CREDIT_BATCH_ID }]);
  const result = await createRemovalWithBatchesAction({ facilityId: FACILITY_ID, creditBatchIds: [CREDIT_BATCH_ID] });
  expect(result).toEqual({ success: true, data: { removalId: "removal-1" } });
  const selectable = await buildSelectableBatchesData(ORG_CONTEXT, FACILITY_ID,
    facts as unknown as import("@/lib/certification/facility-certifier-facts").FacilityCertifierFacts, mocks.buildCreditBatchContexts);
  expect(selectable.facilitySetupGaps).toEqual([]);
  expect(selectable.facilitySetupComplete).toBe(true);
  expect(selectable.batches[0].health.state).toBe("ready");
});

it("rejects an unready pin even when the facility default is clean", async () => {
  vi.clearAllMocks();
  mocks.requireOrgContext.mockResolvedValue(ORG_CONTEXT);
  const context = { ...batchContext(), templateBlockers: [removalTemplateBlocker("templateLinesNeedReview")] };
  mocks.loadFacilityCertifierFacts.mockResolvedValue({ ...CONNECTED, currentTemplate: { id: "clean-default" } });
  mocks.buildCreditBatchContexts.mockResolvedValue(contexts(context));
  const result = await createRemovalWithBatchesAction({ facilityId: FACILITY_ID, creditBatchIds: [CREDIT_BATCH_ID] });
  expect(result.success).toBe(false);
  expect(mocks.createRemovalWithCreditBatches).not.toHaveBeenCalled();
  mocks.listUngroupedCreditBatches.mockResolvedValue([{ id: CREDIT_BATCH_ID }]);
  const selectable = await buildSelectableBatchesData(ORG_CONTEXT, FACILITY_ID,
    CONNECTED as unknown as import("@/lib/certification/facility-certifier-facts").FacilityCertifierFacts, mocks.buildCreditBatchContexts);
  expect(selectable.facilitySetupComplete).toBe(true);
  expect(selectable.batches[0].health.state).toBe("incomplete");
});

it.each(["pinned-reviewed", "other-template"])("groups only a shared selection pin (%s)", async (secondPin) => {
  vi.clearAllMocks();
  const secondId = "00000000-0000-4000-8000-000000000003";
  const first = batchContext();
  const second = { ...batchContext(), memberBatches: [{ id: secondId, code: "CB-2", removalTemplateId: secondPin }] };
  mocks.requireOrgContext.mockResolvedValue(ORG_CONTEXT);
  mocks.loadFacilityCertifierFacts.mockResolvedValue(CONNECTED);
  mocks.buildCreditBatchContexts.mockResolvedValue({ contextsByBatch: { [CREDIT_BATCH_ID]: first, [secondId]: second }, accountingByBatch: {} });
  mocks.createRemovalWithCreditBatches.mockResolvedValue("removal-1");
  const result = await createRemovalWithBatchesAction({ facilityId: FACILITY_ID, creditBatchIds: [CREDIT_BATCH_ID, secondId] });
  if (secondPin === "pinned-reviewed") {
    expect(result).toEqual({ success: true, data: { removalId: "removal-1" } });
    expect(mocks.createRemovalWithCreditBatches).toHaveBeenCalledOnce();
  } else {
    expect(result).toEqual({ success: false, error: "These credit batches use different Removal templates." });
    expect(mocks.createRemovalWithCreditBatches).not.toHaveBeenCalled();
  }
});

it.each([
  { ownedElsewhere: true, feedstockIds: [], satisfied: true },
  { ownedElsewhere: undefined, feedstockIds: [], satisfied: false },
  { ownedElsewhere: true, feedstockIds: ["missing"], satisfied: false },
])("gates zero feedstock transport on ownership evidence: %j", async ({ ownedElsewhere, feedstockIds, satisfied }) => {
  vi.clearAllMocks();
  mocks.requireOrgContext.mockResolvedValue(ORG_CONTEXT);
  mocks.loadFacilityCertifierFacts.mockResolvedValue(CONNECTED);
  const context = { ...batchContext(), requiredTransportCategories: ["feedstock"],
    transportCoverage: buildTransportCoverage({ feedstock: [], biochar: [], sample: [] }, {
      feedstockIds, biocharProductIds: [], sampleIds: [], feedstockTransportOwnedElsewhere: ownedElsewhere,
    }),
  };
  mocks.buildCreditBatchContexts.mockResolvedValue({ contextsByBatch: { [CREDIT_BATCH_ID]: context }, accountingByBatch: {} });
  mocks.createRemovalWithCreditBatches.mockResolvedValue("removal-1");
  const result = await createRemovalWithBatchesAction({ facilityId: FACILITY_ID, creditBatchIds: [CREDIT_BATCH_ID] });
  if (satisfied) {
    expect(result).toEqual({ success: true, data: { removalId: "removal-1" } });
    expect(mocks.createRemovalWithCreditBatches).toHaveBeenCalledWith(ORG_CONTEXT, FACILITY_ID, [CREDIT_BATCH_ID]);
  } else {
    expect(result).toEqual({ success: false, error: "CB-1 isn't ready to certify (1 unresolved issue)." });
    expect(mocks.createRemovalWithCreditBatches).not.toHaveBeenCalled();
  }
});

it.each([false, true])("checks remaining-mass readiness with claimed production proof locked=%s", async recordsFileLocked => {
  vi.clearAllMocks();
  mocks.requireOrgContext.mockResolvedValue(ORG_CONTEXT);
  mocks.loadFacilityCertifierFacts.mockResolvedValue(CONNECTED);
  const { observation, batch } = lineFileEvidenceFacts();
  const emissionLines = deriveBatchEmissionLines({ ...observation, ...batch, lineFiles: [],
    recordsFileLocked, problems: [], enrichmentComplete: true });
  const context = { ...batchContext(), emissionLines,
    emissionLinesByBatchId: { [CREDIT_BATCH_ID]: emissionLines } };
  mocks.buildCreditBatchContexts.mockResolvedValue(contexts(context));
  mocks.createRemovalWithCreditBatches.mockResolvedValue("later-removal");
  const result = await createRemovalWithBatchesAction({ facilityId: FACILITY_ID, creditBatchIds: [CREDIT_BATCH_ID] });
  if (recordsFileLocked) {
    expect(result).toEqual({ success: true, data: { removalId: "later-removal" } });
    expect(mocks.createRemovalWithCreditBatches).toHaveBeenCalledOnce();
  } else {
    expect(result.success).toBe(false);
    expect(mocks.createRemovalWithCreditBatches).not.toHaveBeenCalled();
  }
});

it("names a selected batch marked since the picker opened", async () => {
  vi.clearAllMocks();
  mocks.requireOrgContext.mockResolvedValue(ORG_CONTEXT);
  mocks.loadFacilityCertifierFacts.mockResolvedValue(CONNECTED);
  mocks.buildCreditBatchContexts.mockResolvedValue({
    ...contexts(), accountingByBatch: { [CREDIT_BATCH_ID]: { batch: { id: CREDIT_BATCH_ID, code: "CB-1", certifiedAt: new Date() } } },
  });
  const result = await createRemovalWithBatchesAction({ facilityId: FACILITY_ID, creditBatchIds: [CREDIT_BATCH_ID] });
  expect(result).toMatchObject({ success: false, error: "CB-1 is marked as already certified, so it cannot join a Removal. Untick Already certified on CB-1 to add it." });
  expect(mocks.createRemovalWithCreditBatches).not.toHaveBeenCalled();
});
