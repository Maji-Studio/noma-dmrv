import { describe, expect, it } from "vitest";
import {
  assertProductionRunOutcome,
  assertProductionRunCreateStatus,
  assertProductionRunTransition,
  DRY_MASS_BALANCE_MESSAGE,
  getProductionRunOutcomeViolations,
  shouldClearProductionRunEndTime,
  shouldIncludeProductionRunEndTime,
  type ProductionRunOutcomeInput,
} from "./lifecycle";

const START_TIME = new Date("2026-01-01T10:00:00Z");
const END_TIME = new Date("2026-01-01T11:00:00Z");

function makeOutcomeInput(
  overrides: Partial<ProductionRunOutcomeInput> = {},
): ProductionRunOutcomeInput {
  return {
    status: "complete",
    startTime: START_TIME,
    endTime: END_TIME,
    endTimePresent: true,
    cancellationReason: null,
    biocharOutputKg: 20,
    biocharStorageLocationId: "output-bin-id",
    biocharMoisturePercent: 0,
    feedstockWetMassKg: 100,
    feedstockMoisturePercent: 20,
    feedstock: { basis: "consumed-mass", consumedFeedstockWetKg: 100 },
    ...overrides,
  };
}

describe("production-run lifecycle", () => {
  it.each(["running", "complete", "failed"] as const)("allows %s on create", (status) => {
    expect(() => assertProductionRunCreateStatus(status)).not.toThrow();
  });

  it.each(["cancelled"] as const)("refuses %s on create independently of saved-run transitions", (status) => {
    expect(() => assertProductionRunTransition("running", status)).not.toThrow();
    expect(() => assertProductionRunCreateStatus(status)).toThrow("A new production run can only start as Running, Complete or Failed.");
  });

  it.each([
    ["running", "complete"],
    ["running", "failed"],
    ["running", "cancelled"],
    ["complete", "running"],
    ["failed", "running"],
    ["cancelled", "cancelled"],
  ] as const)("allows %s → %s", (from, to) => {
    expect(() => assertProductionRunTransition(from, to)).not.toThrow();
  });

  it.each([
    ["complete", "cancelled"],
    ["failed", "complete"],
    ["cancelled", "running"],
  ] as const)("rejects %s → %s", (from, to) => {
    expect(() => assertProductionRunTransition(from, to)).toThrow();
  });

  it.each(["complete", "failed"] as const)(
    "includes the displayed end time for running → %s when end fields are not dirty",
    (to) => {
      expect(
        shouldIncludeProductionRunEndTime({
          endFieldsTouched: false,
          from: "running",
          to,
        }),
      ).toBe(true);
    },
  );

  it.each(["complete", "failed"] as const)(
    "clears the saved end time when reopening a %s run",
    (from) => {
      expect(
        shouldClearProductionRunEndTime({
          from,
          to: "running",
          existingEndTime: new Date("2026-01-01T11:00:00Z"),
        }),
      ).toBe(true);
    },
  );

  it("does not clear an end time for a non-reopening update", () => {
    expect(
      shouldClearProductionRunEndTime({
        from: "complete",
        to: "complete",
        existingEndTime: new Date("2026-01-01T11:00:00Z"),
      }),
    ).toBe(false);
  });

  it.each(["complete", "failed"] as const)(
    "does not rewrite the end time when an existing %s run remains terminal",
    (status) => {
      expect(
        shouldIncludeProductionRunEndTime({
          endFieldsTouched: false,
          from: status,
          to: status,
        }),
      ).toBe(false);
    },
  );

  it("does not treat cancelled as an end-required outcome", () => {
    expect(
      shouldIncludeProductionRunEndTime({
        endFieldsTouched: false,
        from: "running",
        to: "cancelled",
      }),
    ).toBe(false);
  });

  it("continues to include touched end fields regardless of status", () => {
    expect(
      shouldIncludeProductionRunEndTime({
        endFieldsTouched: true,
        from: "running",
        to: "cancelled",
      }),
    ).toBe(true);
  });

  describe("getProductionRunOutcomeViolations", () => {
    it.each([
      [
        "an end at the start",
        { endTime: START_TIME },
        { code: "end-not-after-start" },
      ],
      [
        "a terminal run without an end",
        { status: "failed", endTime: null, endTimePresent: false },
        { code: "terminal-end-required", status: "failed" },
      ],
      [
        "a complete run without positive output",
        { biocharOutputKg: 0 },
        { code: "terminal-output-required" },
      ],
      [
        "a terminal run without consumed feedstock",
        { feedstock: { basis: "consumed-mass", consumedFeedstockWetKg: 0 } },
        {
          code: "feedstock-required",
          status: "complete",
          basis: "consumed-mass",
        },
      ],
      [
        "a cancelled run without a reason",
        {
          status: "cancelled",
          endTime: null,
          endTimePresent: false,
          cancellationReason: "  ",
        },
        { code: "cancellation-reason-required" },
      ],
      [
        "a running run with an end",
        { status: "running" },
        { code: "running-end-forbidden" },
      ],
      [
        "dry output above dry input",
        { biocharOutputKg: 81 },
        { code: "dry-mass-balance-exceeded" },
      ],
    ] as const)("reports %s", (_label, overrides, expectedViolation) => {
      expect(getProductionRunOutcomeViolations(makeOutcomeInput(overrides))).toContainEqual(
        expectedViolation,
      );
    });

    it.each([null, undefined])("requires biochar moisture when complete: %s", (moisture) => {
      const input = makeOutcomeInput({ biocharMoisturePercent: moisture });
      expect(getProductionRunOutcomeViolations(input)).toContainEqual({ code: "terminal-output-moisture-required" });
      expect(() => assertProductionRunOutcome(input)).toThrow("Enter output moisture for a complete run.");
    });

    it("accepts zero biochar moisture when complete", () => {
      expect(() => assertProductionRunOutcome(makeOutcomeInput({ biocharMoisturePercent: 0 }))).not.toThrow();
    });

    it.each(["running", "cancelled"] as const)("allows missing output bin and moisture when %s", (status) => {
      const input = makeOutcomeInput({ status, endTime: null, endTimePresent: false,
        cancellationReason: "Recorded in error", biocharStorageLocationId: null, biocharMoisturePercent: null });
      expect(getProductionRunOutcomeViolations(input)).toEqual([]);
      expect(() => assertProductionRunOutcome(input)).not.toThrow();
    });

    it.each([null, undefined, ""])("requires an output bin when complete: %s", (bin) => {
      const input = { ...makeOutcomeInput(), biocharStorageLocationId: bin };
      expect(getProductionRunOutcomeViolations(input)).toContainEqual({ code: "terminal-output-bin-required" });
      expect(() => assertProductionRunOutcome(input)).toThrow("Select a biochar storage bin for a complete run.");
    });

    it.each([
      {
        label: "source bin",
        formFeedstock: { drawCount: 0 },
        overrides: {},
      },
      {
        label: "wet mass",
        formFeedstock: { drawCount: 1 },
        overrides: { feedstockWetMassKg: null },
      },
      {
        label: "moisture",
        formFeedstock: { drawCount: 1 },
        overrides: { feedstockMoisturePercent: null },
      },
    ] as const)("reports missing form-input feedstock when $label is absent", ({
      formFeedstock,
      overrides,
    }) => {
      const violations = getProductionRunOutcomeViolations(
        makeOutcomeInput({
          feedstock: { basis: "form-inputs", ...formFeedstock },
          ...overrides,
        }),
      );

      expect(violations).toContainEqual({
        code: "feedstock-required",
        status: "complete",
        basis: "form-inputs",
      });
    });

    it("distinguishes form inputs from allocated consumption", () => {
      const formInput = makeOutcomeInput({
        feedstock: { basis: "form-inputs", drawCount: 0 },
      });
      const consumedMassInput = makeOutcomeInput({
        feedstock: { basis: "consumed-mass", consumedFeedstockWetKg: 100 },
      });

      expect(getProductionRunOutcomeViolations(formInput)).toContainEqual(
        expect.objectContaining({ code: "feedstock-required", basis: "form-inputs" }),
      );
      expect(getProductionRunOutcomeViolations(consumedMassInput)).not.toContainEqual(
        expect.objectContaining({ code: "feedstock-required" }),
      );
    });

    it("returns every violation in stable form-issue order", () => {
      const violations = getProductionRunOutcomeViolations(
        makeOutcomeInput({
          status: "complete",
          endTime: null,
          endTimePresent: false,
          biocharOutputKg: 0,
          biocharStorageLocationId: null,
          biocharMoisturePercent: null,
          feedstock: { basis: "consumed-mass", consumedFeedstockWetKg: 0 },
        }),
      );

      expect(violations).toEqual([
        { code: "terminal-end-required", status: "complete" },
        { code: "terminal-output-required" },
        { code: "terminal-output-bin-required" },
        { code: "terminal-output-moisture-required" },
        {
          code: "feedstock-required",
          status: "complete",
          basis: "consumed-mass",
        },
      ]);
    });

    it.each([
      makeOutcomeInput(),
      makeOutcomeInput({ status: "running", endTime: null, endTimePresent: false }),
      makeOutcomeInput({
        status: "cancelled",
        endTime: null,
        endTimePresent: false,
        cancellationReason: "operator error",
      }),
      makeOutcomeInput({ status: "failed" }),
    ])("accepts a valid $status outcome", (input) => {
      expect(getProductionRunOutcomeViolations(input)).toEqual([]);
    });
  });

  describe("assertProductionRunOutcome", () => {
    it.each([
      [
        { feedstock: { basis: "consumed-mass", consumedFeedstockWetKg: 0 } },
        "must consume feedstock",
      ],
      [{ biocharOutputKg: 0 }, "an output wet mass above zero"],
      [{ endTime: null, endTimePresent: false }, "needs an end time"],
      [{ status: "running" }, "Choose Complete or clear the end time for a Running run."],
      [
        {
          status: "cancelled",
          endTime: null,
          endTimePresent: false,
          cancellationReason: "  ",
        },
        "cancellation reason",
      ],
      [{ biocharOutputKg: 81 }, DRY_MASS_BALANCE_MESSAGE],
    ] as const)("maps a violation to SafeError: %s", (overrides, message) => {
      expect(() => assertProductionRunOutcome(makeOutcomeInput(overrides))).toThrow(message);
    });

    it("preserves mutation priority when several rules fail", () => {
      expect(() =>
        assertProductionRunOutcome(
          makeOutcomeInput({
            status: "cancelled",
            cancellationReason: null,
            biocharOutputKg: 81,
          }),
        ),
      ).toThrow(DRY_MASS_BALANCE_MESSAGE);
    });

    it("requires failed output", () => {
      expect(() =>
        assertProductionRunOutcome(
          makeOutcomeInput({ status: "failed", biocharOutputKg: null }),
        ),
      ).toThrow("A failed run needs an output wet mass above zero.");
    });
  });
});

describe("dry-mass balance and failed runs", () => {
  const over = { feedstockWetMassKg: 50, feedstockMoisturePercent: 20, biocharOutputKg: 60, biocharMoisturePercent: 0 };
  it("flags excess output for complete and failed runs", () => {
    const codes = (status: "complete" | "failed") => getProductionRunOutcomeViolations(makeOutcomeInput({ status, ...over })).map((v) => v.code);
    expect(codes("complete")).toContain("dry-mass-balance-exceeded");
    expect(codes("failed")).toContain("dry-mass-balance-exceeded");
  });
});

it.each(["complete", "failed"] as const)("requires all output fields for %s", status => {
  const input = makeOutcomeInput({ status, biocharOutputKg: null, biocharStorageLocationId: null, biocharMoisturePercent: null });
  expect(getProductionRunOutcomeViolations(input).map(v => v.code)).toEqual([
    "terminal-output-required", "terminal-output-bin-required", "terminal-output-moisture-required",
  ]);
  expect(() => assertProductionRunOutcome({ ...input, biocharOutputKg: 20 })).toThrow(`Select a biochar storage bin for a ${status} run.`);
  expect(() => assertProductionRunOutcome({ ...input, biocharOutputKg: 20, biocharStorageLocationId: "bin" })).toThrow(`Enter output moisture for a ${status} run.`);
});
