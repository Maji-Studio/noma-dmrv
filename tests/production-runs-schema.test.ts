import { afterEach, describe, expect, it } from "vitest";
import {
  createProductionRunSchema,
  makeProductionRunFormSchema,
  productionRunFilterSchema,
  productionRunFormSchema,
} from "@/schemas/production-runs";

const originalTz = process.env.TZ;
const FRACTIONAL_RESIDENCE_MINUTES = 1.5;
const VALID_RESIDENCE_MINUTES = 30;
const ZERO_RESIDENCE_MINUTES = 0;
const NEGATIVE_RESIDENCE_MINUTES = -1;

afterEach(() => {
  process.env.TZ = originalTz;
});

const validProductionRunInput = {
  facilityId: "11111111-1111-4111-8111-111111111111",
  reactorId: "22222222-2222-4222-8222-222222222222",
  status: "running" as const,
  cancellationReason: "",
  startDate: "2026-07-15",
  startTime: "08:00",
  feedstockDraws: [
    {
      storageLocationId: "33333333-3333-4333-8333-333333333333",
      wetMassKg: 100,
    },
  ],
  biocharStorageLocationId: "44444444-4444-4444-8444-444444444444",
  feedstockMoisturePercent: 20,
  biocharOutputKg: 100,
  biocharMoisturePercent: 5,
};

const completeProductionRunInput = {
  ...validProductionRunInput,
  status: "complete" as const,
  endDate: "2026-07-15",
  endTime: "12:00",
  biocharOutputKg: 10,
};

describe("productionRunFormSchema residence time", () => {
  it.each(["1.5", FRACTIONAL_RESIDENCE_MINUTES])(
    "rejects fractional minutes %s with a whole-number message",
    residenceTimeMinutes => {
      const result = productionRunFormSchema.safeParse({
        ...completeProductionRunInput, residenceTimeMinutes,
      });
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues).toContainEqual(expect.objectContaining({
          path: ["residenceTimeMinutes"],
          message: "Enter residence time as a whole number of minutes.",
        }));
      }
    },
  );

  it.each([ZERO_RESIDENCE_MINUTES, NEGATIVE_RESIDENCE_MINUTES])(
    "rejects non-positive minutes %s with the minimum message",
    residenceTimeMinutes => {
      const result = productionRunFormSchema.safeParse({
        ...completeProductionRunInput, residenceTimeMinutes,
      });
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues).toContainEqual(expect.objectContaining({
          path: ["residenceTimeMinutes"],
          message: "Residence time must be at least 1 minute.",
        }));
      }
    },
  );

  it.each([
    { input: "30", expected: VALID_RESIDENCE_MINUTES },
    { input: "", expected: null },
  ])("parses residence time '$input' as $expected", ({ input, expected }) => {
    expect(productionRunFormSchema.parse({
      ...completeProductionRunInput, residenceTimeMinutes: input,
    }).residenceTimeMinutes).toBe(expected);
  });
});

describe("running end time validation", () => {
  it.each([
    ["form", productionRunFormSchema],
    ["create", createProductionRunSchema],
  ] as const)("points %s users to Complete or clearing the end time", (_name, schema) => {
    const input = {
      ...completeProductionRunInput,
      status: "running",
    };
    const result = schema.safeParse(input);

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues).toContainEqual(expect.objectContaining({
        path: ["endTime"],
        message: "Choose Complete or clear the end time for a Running run.",
      }));
    }
    expect(schema.safeParse({ ...input, status: "complete" }).success).toBe(true);
    expect(schema.safeParse({ ...input, endTime: "" }).success).toBe(true);
  });
});

describe("productionRunFormSchema mass balance", () => {
  for (const [schemaName, schema] of [
    ["form", productionRunFormSchema],
    ["create", createProductionRunSchema],
  ] as const) {
    for (const status of ["complete", "running"] as const) {
      const base = {
        ...completeProductionRunInput,
        status,
        endTime: status === "complete" ? completeProductionRunInput.endTime : undefined,
        feedstockDraws: [{
          ...completeProductionRunInput.feedstockDraws[0],
          wetMassKg: 1_500,
        }],
        biocharOutputKg: 300,
        biocharMoisturePercent: 20,
      };

      describe(`${schemaName} schema with ${status} status`, () => {
        it("starts from a valid fixture", () => {
          expect(schema.safeParse(base).success).toBe(true);
        });

        it.each([
          {
            label: "negative feedstock draw mass",
            overrides: { feedstockDraws: [{ ...base.feedstockDraws[0], wetMassKg: -1_500 }] },
            path: ["feedstockDraws", 0, "wetMassKg"],
          },
          {
            label: "negative biochar output",
            overrides: { biocharOutputKg: -300 },
            path: ["biocharOutputKg"],
          },
          ...["feedstockMoisturePercent", "biocharMoisturePercent"].flatMap(field =>
            [-1, 101].map(value => ({
              label: `${field} ${value}`,
              overrides: { [field]: value },
              path: [field],
            })),
          ),
        ])("returns a field issue without throwing for $label", ({ overrides, path }) => {
          const result = schema.safeParse({ ...base, ...overrides });

          expect(result.success).toBe(false);
          if (!result.success) {
            expect(result.error.issues).toContainEqual(expect.objectContaining({ path }));
            expect(result.error.issues).not.toContainEqual(expect.objectContaining({
              message: expect.stringMatching(/dry.*output.*dry.*input/i),
            }));
          }
        });
      });
    }
  }

  it("rejects dry biochar output above dry feedstock input", () => {
    const result = productionRunFormSchema.safeParse(validProductionRunInput);

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            path: ["biocharOutputKg"],
            message: expect.stringMatching(/dry.*output.*dry.*input/i),
          }),
        ]),
      );
    }
  });

  it("allows dry output equal to dry input within the mass epsilon", () => {
    const result = productionRunFormSchema.safeParse({
      ...validProductionRunInput,
      biocharOutputKg: 80.001,
      biocharMoisturePercent: 0,
    });

    expect(result.success).toBe(true);
  });

  it("rejects mass and moisture precision that storage would round", () => {
    const result = productionRunFormSchema.safeParse({
      ...validProductionRunInput,
      feedstockDraws: [{
        ...validProductionRunInput.feedstockDraws[0],
        wetMassKg: 100.0001,
      }],
      feedstockMoisturePercent: 20.1234567,
      biocharOutputKg: 80,
      biocharMoisturePercent: 0,
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ path: ["feedstockDraws", 0, "wetMassKg"] }),
          expect.objectContaining({ path: ["feedstockMoisturePercent"] }),
        ]),
      );
    }
  });
});

describe("productionRunFormSchema terminal feedstock requirements", () => {
  it.each(["running", "cancelled"] as const)(
    "ignores the untouched starter draw for a %s run",
    (status) => {
      const result = productionRunFormSchema.safeParse({
        facilityId: validProductionRunInput.facilityId,
        reactorId: validProductionRunInput.reactorId,
        status,
        cancellationReason:
          status === "cancelled" ? "Duplicate run entered by the operator" : "",
        startDate: validProductionRunInput.startDate,
        startTime: validProductionRunInput.startTime,
        feedstockDraws: [{ storageLocationId: "", wetMassKg: null }],
      });

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.feedstockDraws).toEqual([]);
      }
    },
  );

  it.each([
    {
      label: "source rows",
      overrides: { feedstockDraws: [] },
      path: ["feedstockDraws"],
      message: "Add at least one feedstock source.",
    },
    {
      label: "moisture",
      overrides: { feedstockMoisturePercent: null },
      path: ["feedstockMoisturePercent"],
      message: "Enter feedstock moisture.",
    },
  ])("points a missing $label requirement at its own field", ({
    overrides,
    path,
    message,
  }) => {
    const result = productionRunFormSchema.safeParse({
      ...completeProductionRunInput,
      ...overrides,
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues).toContainEqual(
        expect.objectContaining({ path, message }),
      );
      expect(result.error.issues).not.toContainEqual(
        expect.objectContaining({
          message:
            "A complete run needs a source bin, moisture %, and wet mass to compute consumed feedstock.",
        }),
      );
    }
  });

  it("reports duplicate bins on the repeated row", () => {
    const result = productionRunFormSchema.safeParse({
      ...completeProductionRunInput,
      feedstockDraws: [
        completeProductionRunInput.feedstockDraws[0],
        completeProductionRunInput.feedstockDraws[0],
      ],
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues).toContainEqual(
        expect.objectContaining({
          path: ["feedstockDraws", 1, "storageLocationId"],
          message: "Each source bin can only be used once per run.",
        }),
      );
    }
  });

  it.each([
    {
      label: "malformed row",
      draw: { storageLocationId: "not-a-uuid", wetMassKg: "abc" },
      paths: [
        ["feedstockDraws", 0, "storageLocationId"],
        ["feedstockDraws", 0, "wetMassKg"],
      ],
    },
  ])("reports field errors for a $label", ({ draw, paths }) => {
    const result = productionRunFormSchema.safeParse({
      ...completeProductionRunInput,
      feedstockDraws: [draw],
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.map((issue) => issue.path)).toEqual(
        expect.arrayContaining(paths),
      );
    }
  });

  it("treats the untouched starter row as a missing terminal draw", () => {
    const result = productionRunFormSchema.safeParse({
      ...completeProductionRunInput,
      feedstockDraws: [{ storageLocationId: "", wetMassKg: "" }],
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues).toContainEqual(
        expect.objectContaining({
          path: ["feedstockDraws"],
          message: "Add at least one feedstock source.",
        }),
      );
    }
  });
});

// QA F-2 — the form's start/end cross-field checks must resolve the entered
// wall clock in the FACILITY's zone, matching what the submit path writes with
// `combineDateAndTime`. Resolving in the browser's zone instead lets the two
// disagree across a DST boundary only the browser's zone observes: on Zurich's
// spring-forward night the nonexistent local 02:30 rolls to 03:30, so a
// 02:30 → 03:30 run at a UTC+3 plant (no DST) is rejected as "end not after
// start" even though the instants it would save are an hour apart.
describe("makeProductionRunFormSchema timezone binding", () => {
  const springForwardRun = {
    ...validProductionRunInput,
    status: "complete" as const,
    startDate: "2026-03-29",
    startTime: "02:30",
    endDate: "2026-03-29",
    endTime: "03:30",
    biocharOutputKg: 10,
    biocharMoisturePercent: 5,
  };

  it("accepts a run that only exists in the facility's zone", () => {
    process.env.TZ = "Europe/Zurich";
    const result = makeProductionRunFormSchema("Africa/Dar_es_Salaam").safeParse(
      springForwardRun,
    );

    expect(result.success).toBe(true);
  });

  it("still rejects an end that is not after the start in the facility's zone", () => {
    process.env.TZ = "UTC";
    const result = makeProductionRunFormSchema("Africa/Dar_es_Salaam").safeParse({
      ...springForwardRun,
      endTime: "02:30",
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            path: ["endTime"],
            message: expect.stringMatching(/End time must be after start time/),
          }),
        ]),
      );
    }
  });
});

// A wall clock inside the facility's spring-forward gap never happened, so the
// schema must refuse it by name instead of letting the submit path silently
// store the hour next door — that window clips the telemetry CSV and, via the
// end time, sets the registry `measured_at` datapoint.
describe("makeProductionRunFormSchema DST gap and fold", () => {
  const NEW_YORK = "America/New_York"; // forward 2026-03-08, back 2026-11-01
  const afterDstFixtures = () => new Date("2026-12-01T00:00:00.000Z");
  const completeRun = {
    ...validProductionRunInput,
    status: "complete" as const,
    biocharOutputKg: 10,
    biocharMoisturePercent: 5,
  };
  const messagesFor = (
    result: ReturnType<ReturnType<typeof makeProductionRunFormSchema>["safeParse"]>,
    field: string,
  ) =>
    result.success
      ? []
      : result.error.issues
          .filter((issue) => issue.path.join(".") === field)
          .map((issue) => issue.message);

  it("rejects a start inside the spring-forward gap, naming the gap", () => {
    process.env.TZ = "UTC";
    const result = makeProductionRunFormSchema(
      NEW_YORK,
      afterDstFixtures,
    ).safeParse({
      ...completeRun,
      startDate: "2026-03-08",
      startTime: "02:30",
      endDate: "2026-03-08",
      endTime: "04:00",
    });

    expect(result.success).toBe(false);
    expect(messagesFor(result, "startTime")).toEqual([
      "02:30 does not exist on 2026-03-08 in America/New York. Clocks move" +
        " forward that day. Enter a time outside the skipped hour.",
    ]);
    // Exactly one message, on the field the operator typed into: an unresolved
    // start must not also fire "End must be after start" or the terminal-run
    // "needs an end time" check.
    expect(messagesFor(result, "endTime")).toEqual([]);
  });

  it("rejects an end inside the spring-forward gap, on the end field", () => {
    process.env.TZ = "Africa/Dar_es_Salaam";
    const result = makeProductionRunFormSchema(
      NEW_YORK,
      afterDstFixtures,
    ).safeParse({
      ...completeRun,
      startDate: "2026-03-08",
      startTime: "01:30",
      endDate: "2026-03-08",
      endTime: "02:30",
    });

    expect(result.success).toBe(false);
    expect(messagesFor(result, "endTime")).toEqual([
      "02:30 does not exist on 2026-03-08 in America/New York. Clocks move" +
        " forward that day. Enter a time outside the skipped hour.",
    ]);
    expect(messagesFor(result, "startTime")).toEqual([]);
  });

  it("rejects an ambiguous fall-back wall clock on its own field", () => {
    process.env.TZ = "Europe/Zurich";
    const result = makeProductionRunFormSchema(
      NEW_YORK,
      afterDstFixtures,
    ).safeParse({
      ...completeRun,
      startDate: "2026-11-01",
      startTime: "01:30",
      endDate: "2026-11-01",
      endTime: "03:00",
    });

    expect(result.success).toBe(false);
    expect(messagesFor(result, "startTime")).toEqual([
      "01:30 occurs twice on 2026-11-01 in America/New York. Clocks move" +
        " back that day. Enter a time outside the repeated hour.",
    ]);
    expect(messagesFor(result, "endTime")).toEqual([]);
  });

  it("leaves a run at a facility without DST unaffected", () => {
    process.env.TZ = "America/New_York";
    const result = makeProductionRunFormSchema(
      "Africa/Dar_es_Salaam",
      afterDstFixtures,
    ).safeParse({
      ...completeRun,
      startDate: "2026-03-08",
      startTime: "02:30",
      endDate: "2026-03-08",
      endTime: "04:00",
    });

    expect(result.success).toBe(true);
  });
});

describe("makeProductionRunFormSchema future instant boundary", () => {
  const NOW = new Date("2026-07-15T12:00:00.000Z");
  const fixedClock = () => NOW;
  const completeRun = {
    ...validProductionRunInput,
    status: "complete" as const,
    biocharOutputKg: 10,
    biocharMoisturePercent: 5,
  };

  it("accepts an exact-now start at a facility ahead of UTC", () => {
    const result = makeProductionRunFormSchema(
      "Pacific/Kiritimati",
      fixedClock,
    ).safeParse({
      ...validProductionRunInput,
      biocharOutputKg: 10,
      startDate: "2026-07-16",
      startTime: "02:00",
    });

    expect(result.success).toBe(true);
  });

  it("rejects a future start at a facility ahead of UTC", () => {
    const result = makeProductionRunFormSchema(
      "Pacific/Kiritimati",
      fixedClock,
    ).safeParse({
      ...validProductionRunInput,
      biocharOutputKg: 10,
      startDate: "2026-07-16",
      startTime: "02:01",
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            path: ["startTime"],
            message:
              "Start time cannot be in the future. Enter a time at or before now.",
          }),
        ]),
      );
    }
  });

  it("accepts an exact-now end at a facility behind UTC", () => {
    const result = makeProductionRunFormSchema(
      "America/Los_Angeles",
      fixedClock,
    ).safeParse({
      ...completeRun,
      startDate: "2026-07-15",
      startTime: "04:00",
      endDate: "2026-07-15",
      endTime: "05:00",
    });

    expect(result.success).toBe(true);
  });

  it("rejects a future end at a facility behind UTC", () => {
    const result = makeProductionRunFormSchema(
      "America/Los_Angeles",
      fixedClock,
    ).safeParse({
      ...completeRun,
      startDate: "2026-07-15",
      startTime: "04:00",
      endDate: "2026-07-15",
      endTime: "05:01",
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            path: ["endTime"],
            message:
              "End time cannot be in the future. Enter a time at or before now.",
          }),
        ]),
      );
    }
  });
});

describe("productionRunFilterSchema", () => {
  it("accepts a credit-batch deep-link filter", () => {
    const creditBatchId = "55555555-5555-4555-8555-555555555555";
    const result = productionRunFilterSchema.parse({ creditBatchId });

    expect(result.creditBatchId).toBe(creditBatchId);
  });
});


describe("complete run output requirements", () => {
  it.each([null, undefined, ""])("reports inline output errors for empty values: %s", (missing) => {
    const result = productionRunFormSchema.safeParse({ ...completeProductionRunInput,
      biocharStorageLocationId: missing, biocharMoisturePercent: missing });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: ["biocharStorageLocationId"], message: "Select a biochar storage bin for a complete run." }),
      expect.objectContaining({ path: ["biocharMoisturePercent"], message: "Enter output moisture for a complete run." }),
    ]));
  });
  it("accepts zero biochar moisture", () => {
    expect(productionRunFormSchema.safeParse({ ...completeProductionRunInput, biocharMoisturePercent: 0 }).success).toBe(true);
  });
  it.each(["running", "cancelled"])("allows empty output for %s", (status) => {
    expect(productionRunFormSchema.safeParse({ ...completeProductionRunInput, status,
      endTime: status === "running" ? undefined : completeProductionRunInput.endTime,
      cancellationReason: "Recorded in error", biocharStorageLocationId: null, biocharMoisturePercent: null }).success).toBe(true);
  });
});

// The schema reads times with the same wall-clock rule as `resolveRunWindow`,
// so a time it accepts always resolves to an instant the window checks see.
describe("makeProductionRunFormSchema wall-clock times", () => {
  it.each([
    ["startTime", "24:00", "Enter a valid start time."],
    ["endTime", "24:00", "Enter a valid end time."],
  ])("refuses %s %s", (field, value, message) => {
    const result = makeProductionRunFormSchema("UTC").safeParse({
      ...completeProductionRunInput,
      [field]: value,
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues).toEqual(
        expect.arrayContaining([expect.objectContaining({ path: [field], message })]),
      );
    }
  });
});

it("reports Failed output prerequisites with status-specific field errors", () => {
  const result = productionRunFormSchema.safeParse({ ...completeProductionRunInput, status: "failed",
    biocharOutputKg: null, biocharStorageLocationId: null, biocharMoisturePercent: null });
  expect(result.success).toBe(false);
  if (!result.success) expect(result.error.issues).toEqual(expect.arrayContaining([
    expect.objectContaining({ path: ["biocharOutputKg"], message: "A failed run needs an output wet mass above zero." }),
    expect.objectContaining({ path: ["biocharStorageLocationId"], message: "Select a biochar storage bin for a failed run." }),
    expect.objectContaining({ path: ["biocharMoisturePercent"], message: "Enter output moisture for a failed run." }),
  ]));
  expect(productionRunFormSchema.safeParse({ ...completeProductionRunInput, status: "failed" }).success).toBe(true);
});
