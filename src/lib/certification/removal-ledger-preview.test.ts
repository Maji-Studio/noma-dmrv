import { describe, expect, it, vi } from "vitest";
import { aggregateBiocharTransportMassDistance } from "@/lib/isometric/utils/aggregation";
import type { ChainOfCustodyData } from "@/data-access/chain-of-custody";
import { buildRemovalLedgerPreview, LEGS_CANNOT_BE_SUMMED, NO_LEGS_RECORDED } from "./removal-ledger-preview";

vi.mock(import("@/lib/isometric/utils/aggregation"), async (importOriginal) => {
  const aggregation = await importOriginal();
  return {
    ...aggregation,
    aggregateBiocharTransportMassDistance: vi.fn(aggregation.aggregateBiocharTransportMassDistance),
  };
});

vi.mock("@/lib/log", () => ({
  logger: { warn: vi.fn() },
  sanitizeErrorMessage: (error: unknown) => String(error),
}));

function lineage(
  applicationId: string,
  applicationCode: string,
): ChainOfCustodyData {
  return {
    application: { id: applicationId, code: applicationCode },
    delivery: { code: `DL-${applicationCode}` },
  } as ChainOfCustodyData;
}

function run(id: string): Parameters<typeof buildRemovalLedgerPreview>[0]["runs"][number] {
  return { id, code: id.toUpperCase(), endTime: new Date("2026-01-02"), status: "complete" };
}

describe("buildRemovalLedgerPreview", () => {
  it("projects mixed production claims, transport inputs, and batch-aware links", () => {
    const preview = buildRemovalLedgerPreview({
      removalId: "removal-current",
      memberBatchClaims: [
        {
          creditBatchId: "batch-1",
          code: "CB-1",
          claimedByRemovalId: null,
          applicationIds: ["application-1"],
          applicationSlices: [{ applicationId: "application-1" }],
        },
        {
          creditBatchId: "batch-2",
          code: "CB-2",
          claimedByRemovalId: "removal-previous",
          claimingRemovalCode: "RM-26-001",
          applicationIds: ["application-1", "application-2"],
          applicationSlices: [
            { applicationId: "application-1" },
            { applicationId: "application-2" },
          ],
        },
      ],
      runs: [run("run-1"), run("run-2")],
      lineages: [
        lineage("application-1", "AP-1"),
        lineage("application-2", "AP-2"),
      ],
      transportLegs: { feedstock: [], biochar: [], sample: [] },
      requiredTransportCategories: ["feedstock", "biochar", "sample"],
    });

    expect(preview.claims[1].claimingRemovalCode).toBe("RM-26-001");
    expect(preview.claims.map((claim) => claim.contribution)).toEqual([
      "production-and-delivery",
      "delivery-only",
    ]);
    expect(preview.inputs.map((entry) => entry.id)).toEqual([
      "feedstock-transport",
      "biochar-transport",
    ]);
    expect(preview.applications).toEqual([
      expect.objectContaining({
        id: "application-1",
        creditBatchIds: ["batch-1", "batch-2"],
      }),
      expect.objectContaining({
        id: "application-2",
        creditBatchIds: ["batch-2"],
      }),
    ]);
  });

  it("projects only biochar transport for a delivery-only Removal", () => {
    const preview = buildRemovalLedgerPreview({
      removalId: "removal-current",
      memberBatchClaims: [{
        creditBatchId: "batch-1",
        code: "CB-1",
        claimedByRemovalId: "removal-previous",
          claimingRemovalCode: "RM-26-001",
        applicationIds: ["application-1"],
      }],
      runs: [run("run-1")],
      lineages: [lineage("application-1", "AP-1")],
      transportLegs: { feedstock: [], biochar: [], sample: [] },
      requiredTransportCategories: ["biochar"],
    });

    expect(preview.inputs.map((entry) => entry.id)).toEqual([
      "biochar-transport",
    ]);
  });

  it("keeps a required transport input it cannot sum and says why", () => {
    const preview = buildRemovalLedgerPreview({
      removalId: "removal-1",
      memberBatchClaims: [{
        creditBatchId: "batch-1",
        code: "CB-1",
        claimedByRemovalId: null,
        applicationIds: ["application-1"],
      }],
      runs: [run("run-1")],
      lineages: [lineage("application-1", "AP-1")],
      transportLegs: { feedstock: [], biochar: [{} as never], sample: [] },
      requiredTransportCategories: ["feedstock", "biochar"],
    });

    const byId = new Map(preview.inputs.map((entry) => [entry.id, entry]));
    expect(byId.get("feedstock-transport")).toEqual(
      expect.objectContaining({ magnitude: null, missingReason: NO_LEGS_RECORDED }),
    );
    expect(byId.get("biochar-transport")).toEqual(
      expect.objectContaining({ magnitude: null, missingReason: LEGS_CANNOT_BE_SUMMED }),
    );
  });

  it("keeps an earlier truck claim and a missing trike distance on their own components", () => {
    const source = { scope: "operating", origin: "reviewed", entryPolicy: "additive", automaticSource: "delivery-transport" } as const;
    const preview = buildRemovalLedgerPreview({
      removalId: "current", memberBatchClaims: [], runs: [run("run")], lineages: [],
      requiredTransportCategories: ["biochar"],
      lineSources: { trucks: { ...source, vehicleTypes: ["truck"] }, trikes: { ...source, vehicleTypes: ["trike"] } },
      transportLegs: { feedstock: [], sample: [], biocharEarlierComponentIds: ["trucks"],
        biochar: [{ id: "trip", vehicleType: "trike", loadMassKg: 10, distanceKm: 0 } as never] },
    });
    expect(preview.inputs.find(input => input.id === "trucks")).toMatchObject({ magnitude: 0, sentEarlier: true, missingReason: null });
    const trike = preview.inputs.find(input => input.id === "trikes");
    expect(trike).toMatchObject({ magnitude: null, missingReason: LEGS_CANNOT_BE_SUMMED });
    expect(trike?.sentEarlier).toBeUndefined();
  });

  it.each([
    ["earlier claim", true], ["live reservation", false], ["released holder after a frozen zero", false],
  ] as const)("attributes a zero transport input for %s", (_cause, sentEarlier) => {
    const preview = buildRemovalLedgerPreview({
      removalId: "removal-1",
      memberBatchClaims: [{
        creditBatchId: "batch-1",
        code: "CB-1",
        claimedByRemovalId: null,
        applicationIds: ["application-1"],
      }],
      runs: [run("run-1")],
      lineages: [lineage("application-1", "AP-1")],
      transportLegs: { feedstock: [], biochar: [], sample: [], feedstockTransportOwnedElsewhere: true, biocharTransportOwnedElsewhere: true, biocharTransportSentEarlier: sentEarlier },
      requiredTransportCategories: ["feedstock", "biochar"],
    });

    const byId = new Map(preview.inputs.map((entry) => [entry.id, entry]));
    expect(byId.get("feedstock-transport")?.magnitude).toBe(0);
    expect(byId.get("feedstock-transport")?.sentEarlier).toBeUndefined();
    expect(byId.get("biochar-transport")).toMatchObject({ magnitude: 0, missingReason: null });
    expect(byId.get("biochar-transport")?.sentEarlier).toBe(sentEarlier || undefined);
  });

  it.each([
    { label: "no runs", runs: [] },
    { label: "an open run", runs: [{ ...run("run-1"), status: "running", endTime: null }] },
    { label: "only a failed run", runs: [{ ...run("run-1"), status: "failed" }] },
    { label: "a complete run beside an open one", runs: [run("run-1"), { ...run("run-2"), status: "running", endTime: null }] },
  ] as const)("marks transport unavailable with $label", ({ runs }) => {
    const preview = buildRemovalLedgerPreview({
      removalId: "removal-1", memberBatchClaims: [], runs, lineages: [],
      transportLegs: { feedstock: [], biochar: [], sample: [] },
      requiredTransportCategories: ["biochar"],
    });

    expect(preview.inputs).toEqual([]);
    expect(preview.inputsUnavailable).toBe(true);
  });

  it("shows transport for a complete run beside a failed one", () => {
    const preview = buildRemovalLedgerPreview({
      removalId: "removal-1", memberBatchClaims: [], lineages: [],
      runs: [run("run-1"), { ...run("run-2"), status: "failed" }],
      transportLegs: { feedstock: [], biochar: [], sample: [] },
      requiredTransportCategories: ["biochar"],
    });

    expect(preview.inputs.map((entry) => entry.id)).toEqual(["biochar-transport"]);
    expect(preview.inputsUnavailable).toBe(false);
  });

  it("keeps claims and source records when transport aggregation fails", () => {
    vi.mocked(aggregateBiocharTransportMassDistance).mockImplementationOnce(() => {
      throw new Error("incomplete source data");
    });

    const preview = buildRemovalLedgerPreview({
      removalId: "removal-1",
      memberBatchClaims: [{
        creditBatchId: "batch-1",
        code: "CB-1",
        claimedByRemovalId: null,
        applicationIds: ["application-1"],
      }],
      runs: [run("run-1")],
      lineages: [lineage("application-1", "AP-1")],
      transportLegs: { feedstock: [], biochar: [], sample: [] },
      requiredTransportCategories: ["biochar"],
    });

    expect(preview.inputs).toEqual([]);
    expect(preview.inputsUnavailable).toBe(true);
    expect(preview.claims).toHaveLength(1);
    expect(preview.productionRuns).toEqual([{ id: "run-1", code: "RUN-1" }]);
    expect(preview.applications[0]).toEqual(
      expect.objectContaining({ id: "application-1", creditBatchIds: ["batch-1"] }),
    );
  });
});
