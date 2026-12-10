import { describe, expect, it } from "vitest";
import type { CreditBatchHealthSummary } from "@/fn/certification";
import { batchStatementStatus } from "./credit-batch-statements";
import type { DerivedStatusKind } from "./status";
import { deriveCreditBatchLifecycle } from "./credit-batch-lifecycle";

function summary(
  overrides: Partial<CreditBatchHealthSummary> = {},
): CreditBatchHealthSummary {
  return {
    state: "ready",
    certifiedAt: null,
    issueCount: 0,
    linesToDecide: 0,
    checkCount: 0,
    removalId: null,
    removalCode: null,
    productionEmissionsClaimedByRemovalCode: null,
    removalStatus: null,
    removalInterrupted: false,
    hasSubmittedRemoval: false,
    ghgStatementId: null,
    ghgStatementStatus: null,
    ...overrides,
  };
}

describe("deriveCreditBatchLifecycle", () => {
  it("shows the hand-set mark ahead of readiness, with no registry steps", () => {
    expect(deriveCreditBatchLifecycle(summary({ certifiedAt: new Date(), state: "incomplete" })))
      .toMatchObject({ currentStep: "certified", label: "Certified", stepStates: [] });
  });

  it("distinguishes incomplete from submission-ready pre-submission batches", () => {
    expect(deriveCreditBatchLifecycle(summary())).toMatchObject({
      badgeStatus: "ready",
      label: "Batch data ready",
      stepStates: ["success", "inactive", "inactive", "inactive"],
    });
    expect(
      deriveCreditBatchLifecycle(
        summary({ state: "incomplete", issueCount: 3 }),
      ),
    ).toMatchObject({
      badgeStatus: "pending",
      label: "Open",
    });
  });

  it("shows a ready batch as ready when its removal is not submitted", () => {
    expect(
      deriveCreditBatchLifecycle(
        summary({
          removalId: "removal-1",
          removalStatus: {
            kind: "not-submitted",
            value: "draft",
            label: "Not submitted",
            isActionable: true,
            isTerminal: false,
          },
        }),
      ),
    ).toMatchObject({
      badgeStatus: "ready",
      label: "Batch data ready",
    });
  });

  it("surfaces pending Statement changes on the batch", () => {
    expect(deriveCreditBatchLifecycle(summary({ ghgStatementStatus: { kind: "pending-changes", value: "pending", label: "Pending changes", isActionable: true, isTerminal: false } }))).toMatchObject({ label: "Statement pending changes", currentStep: "removal-submitted", badgeStatus: "pending" });
  });

  it("reports the removal state after grouping", () => {
    const lifecycle = deriveCreditBatchLifecycle(
      summary({
        removalId: "removal-1",
        removalStatus: {
          kind: "submitted",
          value: "issued",
          label: "Submitted",
          isActionable: false,
          isTerminal: true,
        },
      }),
    );

    expect(lifecycle.label).toBe("Removal submitted");
    expect(lifecycle.currentStep).toBe("removal-submitted");
    expect(lifecycle.stepStates).toEqual([
      "success",
      "active",
      "inactive",
      "inactive",
    ]);
  });

  it("surfaces an interrupted removal on the credit-batch lifecycle", () => {
    const lifecycle = deriveCreditBatchLifecycle(
      summary({
        removalId: "removal-1",
        removalStatus: {
          kind: "interrupted",
          value: "failed",
          label: "Submission interrupted",
          isActionable: false,
          isTerminal: false,
        },
      }),
    );

    expect(lifecycle).toMatchObject({
      badgeStatus: "failed",
      label: "Submission interrupted",
      currentStep: "open",
      stepStates: ["failed", "inactive", "inactive", "inactive"],
    });
  });

  it("uses the downstream statement as the highest lifecycle signal", () => {
    const lifecycle = deriveCreditBatchLifecycle(
      summary({
        removalId: "removal-1",
        removalStatus: {
          kind: "submitted",
          value: "issued",
          label: "Submitted",
          isActionable: false,
          isTerminal: true,
        },
        ghgStatementId: "statement-1",
        hasSubmittedRemoval: true,
        ghgStatementStatus: {
          kind: "in-verification",
          value: "pending",
          label: "In verification",
          isActionable: false,
          isTerminal: false,
        },
      }),
    );

    expect(lifecycle.label).toBe("In verification");
    expect(lifecycle.currentStep).toBe("removal-submitted");
  });

  it.each([
    { kinds: [null, "issued"], label: "Credits issued", step: "credits-issued", failed: false },
    { kinds: ["in-verification", "issued"], label: "Credits issued", step: "credits-issued", failed: false },
    { kinds: ["issued", "verification-failed"], label: "Verification failed", step: "verified", failed: true },
    { kinds: ["pending-changes", "verified"], label: "Verified", step: "verified", failed: false },
  ] satisfies { kinds: (DerivedStatusKind | null)[]; label: string; step: string; failed: boolean }[])("uses the aggregate across holders: $kinds", ({ kinds, label, step, failed }) => {
    const statement = batchStatementStatus(kinds.map((kind, index) => ({
      id: `holder-${index}`, createdAt: new Date(index === 0 ? "2026-07-02" : "2026-07-01"),
      ghgStatementId: kind ? `statement-${index}` : null,
      ghgStatementStatus: kind ? { kind, value: "pending" as const, label: kind, isActionable: false, isTerminal: false } : null,
    })));
    const aggregated = summary({ ghgStatementId: statement?.id ?? null, ghgStatementStatus: statement?.status ?? null });
    expect(deriveCreditBatchLifecycle(aggregated)).toMatchObject({ label, currentStep: step, currentStepFailed: failed });
    expect(deriveCreditBatchLifecycle({ ...aggregated, removalInterrupted: true }))
      .toMatchObject({ label: "Submission interrupted", currentStep: "open", currentStepFailed: true });
  });

  it("reserves the final success milestone for issued credits", () => {
    const lifecycle = deriveCreditBatchLifecycle(
      summary({
        removalId: "removal-1",
        ghgStatementId: "statement-1",
        ghgStatementStatus: {
          kind: "issued",
          value: "issued",
          label: "Issued",
          isActionable: false,
          isTerminal: true,
        },
      }),
    );

    expect(lifecycle.label).toBe("Credits issued");
    expect(lifecycle.stepStates).toEqual([
      "success",
      "success",
      "success",
      "success",
    ]);
  });

  it("derives lifecycle from the stable kind rather than display copy", () => {
    const lifecycle = deriveCreditBatchLifecycle(
      summary({
        removalId: "removal-1",
        ghgStatementId: "statement-1",
        ghgStatementStatus: {
          kind: "verified",
          value: "verified",
          label: "Verifier approved",
          isActionable: false,
          isTerminal: true,
        },
      }),
    );

    expect(lifecycle.label).toBe("Verified");
    expect(lifecycle.currentStep).toBe("verified");
  });
  it("reads interrupted when an older holder is, even with the newest submitted", () => {
    expect(deriveCreditBatchLifecycle(summary({
      removalId: "newest",
      removalStatus: { kind: "submitted", value: "issued", label: "Submitted", isActionable: false, isTerminal: false },
      removalInterrupted: true,
      hasSubmittedRemoval: true,
    }))).toMatchObject({ badgeStatus: "failed", label: "Submission interrupted", currentStep: "open" });
  });

  it("keeps an interrupted holder ahead of the newest holder's issued statement", () => {
    expect(deriveCreditBatchLifecycle(summary({
      hasSubmittedRemoval: true,
      removalInterrupted: true,
      ghgStatementStatus: { kind: "issued", value: "issued", label: "Issued", isActionable: false, isTerminal: true },
    }))).toMatchObject({ currentStep: "open", currentStepFailed: true, label: "Submission interrupted" });
  });

  it("exposes verification failure by step key and flag", () => {
    expect(deriveCreditBatchLifecycle(summary({
      hasSubmittedRemoval: true,
      ghgStatementStatus: { kind: "verification-failed", value: "rejected", label: "Verification failed", isActionable: true, isTerminal: true },
    }))).toMatchObject({
      currentStep: "verified", currentStepFailed: true,
      stepStates: ["success", "success", "failed", "inactive"],
    });
  });
});
