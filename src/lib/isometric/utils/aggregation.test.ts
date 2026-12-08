import { describe, expect, it } from "vitest";
import { TEST_ORG_ID } from "../../../../tests/helpers/test-org";

import type { TransportLeg } from "@/db/schema";
import {
  aggregateProductionRuns,
  aggregateTransportMassDistance,
  productionRunsBlocker,
  transportVehicleAdvisories,
  type ProductionRunForCertification,
} from "./aggregation";

function leg(
  id: string,
  overrides: Partial<TransportLeg> = {},
): TransportLeg {
  return {
    version: 1,
    organizationId: TEST_ORG_ID,
    id,
    entityType: "feedstock",
    entityId: `00000000-0000-0000-0000-0000000000${id.slice(-2)}`,
    originGpsLatitude: null,
    originGpsLongitude: null,
    originName: null,
    destinationGpsLatitude: null,
    destinationGpsLongitude: null,
    destinationName: null,
    distanceKm: 10,
    distanceSource: null,
    transportMethodType: "road",
    vehicleType: "truck",
    modelYear: null,
    loadMassKg: 100,
    calculationMethodType: "distance_based",
    isDerived: false,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  };
}

describe("aggregateTransportMassDistance", () => {
  it("returns null mass-distance and no warning for an empty leg list", () => {
    const result = aggregateTransportMassDistance([], "Feedstock");

    expect(result.massDistanceTonneKm).toBeNull();
    expect(result.warning).toBeNull();
  });

  it("counts each leg's one-way distance once", () => {
    const result = aggregateTransportMassDistance(
      [
        leg("00000000-0000-0000-0000-000000000001", {
          distanceKm: 100,
          loadMassKg: 50,
        }),
        leg("00000000-0000-0000-0000-000000000002", {
          distanceKm: 200,
          loadMassKg: 100,
        }),
      ],
      "Feedstock",
    );

    // 100 km × 0.05 t + 200 km × 0.1 t = 25 t·km
    expect(result.massDistanceTonneKm).toBeCloseTo(25, 6);
    expect(result.warning).toBeNull();
  });

  it("uses the one-way distance for the seeded Mafinga delivery", () => {
    // The seeded coffee farm delivery: 240 km one way, 800 kg dry biochar.
    const result = aggregateTransportMassDistance(
      [
        leg("00000000-0000-0000-0000-000000000001", {
          entityType: "biochar",
          distanceKm: 240,
          loadMassKg: 800,
        }),
      ],
      "Biochar",
    );

    // 240 km × 0.8 t = 192 t·km
    expect(result.massDistanceTonneKm).toBeCloseTo(192, 6);
    expect(result.warning).toBeNull();
  });

  it("returns null and names a single leg missing load mass", () => {
    const result = aggregateTransportMassDistance(
      [leg("00000000-0000-0000-0000-000000000003", { loadMassKg: null })],
      "Feedstock",
    );

    expect(result.massDistanceTonneKm).toBeNull();
    expect(result.warning).toBe("Feedstock transport has 1 leg without a load mass (00000000-0000-0000-0000-000000000003). Record a load mass for each leg before submitting.");
  });

  it("identifies a leg missing load mass by its named route", () => {
    const result = aggregateTransportMassDistance(
      [
        leg("00000000-0000-0000-0000-000000000003", {
          originName: "Farm A",
          destinationName: "Plant Gate",
          loadMassKg: null,
        }),
      ],
      "Feedstock",
    );

    expect(result.warning).toBe("Feedstock transport has 1 leg without a load mass (Farm A to Plant Gate). Record a load mass for each leg before submitting.");
  });

  it.each([
    { vehicleType: "tractor" },
    { modelYear: 2020 },
    { vehicleType: "tractor", modelYear: 2020 },
  ])("aggregates mixed vehicle records with advisories: %j", (overrides) => {
    const legs = [leg("01", { isDerived: true }), leg("02", { isDerived: true, ...overrides })];
    const result = aggregateTransportMassDistance(legs, "Feedstock");
    expect(result.massDistanceTonneKm).toBe(2);
    expect(result.warning).toBeNull();
    expect(transportVehicleAdvisories(legs, "Feedstock")).toEqual([
      ...(overrides.vehicleType ? ["Feedstock transport uses more than one vehicle type. Check that the removal template's transport factor covers every vehicle used."] : []),
      ...(overrides.modelYear ? ["Feedstock transport has different or unrecorded model years. Check that the removal template's transport factor covers every vehicle used."] : []),
    ]);
  });

  it.each([
    { transportMethodType: "rail" },
    // Defensive check for inconsistent persisted data outside the current enum.
    { calculationMethodType: "energy_usage" as TransportLeg["calculationMethodType"] },
    { loadMassKg: null },
    { loadMassKg: 0 },
    { loadMassKg: -1 },
  ] satisfies Partial<TransportLeg>[])("still blocks incompatible methods, modes or missing mass: %j", (overrides) => {
    const result = aggregateTransportMassDistance(
      [leg("01"), leg("02", { vehicleType: "tractor", ...overrides })],
      "Feedstock",
    );
    expect(result.massDistanceTonneKm).toBeNull();
    expect(result.warning).toBe(
      "transportMethodType" in overrides
        ? "Feedstock transport legs use different transport modes. Check the recorded modes against the removal template."
        : "calculationMethodType" in overrides
          ? "Feedstock transport legs use different calculation methods. Check the recorded methods against the removal template."
          : "Feedstock transport has 1 leg without a load mass (02). Record a load mass for each leg before submitting.",
    );
  });

  it.each(["feedstock", "biochar", "sample"] as const)(
    "still reports missing vehicle types on manual %s legs",
    (entityType) => {
      expect(transportVehicleAdvisories([
        leg("01", { entityType, vehicleType: null }),
      ], "Transport")).toEqual([
        "Transport transport has 1 leg without a vehicle type (01). Record the vehicle type on each leg when it is known.",
      ]);
    },
  );

  it("allows mixed vehicle types on derived delivery legs", () => {
    expect(transportVehicleAdvisories(["truck", "trike"].map(vehicleType =>
      leg(vehicleType, { vehicleType, entityType: "biochar", isDerived: true })), "Biochar")).toEqual([]);
  });

  it("names only legs missing a vehicle type, with route and ID labels", () => {
    expect(transportVehicleAdvisories([
      leg("01", { vehicleType: null, originName: "Farm A", destinationName: "Plant Gate" }),
      leg("02", { vehicleType: null, originName: "Farm B" }),
      leg("03"),
      leg("04", { vehicleType: null, entityType: "biochar", isDerived: true }),
    ], "Feedstock")).toEqual([
      "Feedstock transport has 2 legs without a vehicle type (Farm A to Plant Gate, 02). Record the vehicle type on each leg when it is known.",
    ]);
  });

  it("still reports a missing vehicle type on derived feedstock legs", () => {
    expect(transportVehicleAdvisories([
      leg("01", { vehicleType: null, isDerived: true }),
    ], "Feedstock")).toEqual([
      "Feedstock transport has 1 leg without a vehicle type (01). Record the vehicle type on each leg when it is known.",
    ]);
  });

  it.each(["feedstock", "biochar", "sample"] as const)(
    "does not treat a manual %s leg's absent model year as unrecorded",
    (entityType) => {
      expect(transportVehicleAdvisories([
        leg("01", { entityType, isDerived: false }),
        leg("02", { isDerived: true, modelYear: 2020 }),
      ], "Feedstock")).toEqual([]);
    },
  );

  it("keeps comparing recorded model years on manual legs", () => {
    expect(transportVehicleAdvisories([
      leg("01", { modelYear: 2020 }),
      leg("02", { modelYear: 2021 }),
    ], "Feedstock")).toEqual([
      "Feedstock transport has different or unrecorded model years. Check that the removal template's transport factor covers every vehicle used.",
    ]);
  });

  it("has no vehicle advisory for empty or matching records", () => {
    expect(transportVehicleAdvisories([], "Sample")).toEqual([]);
    expect(transportVehicleAdvisories([leg("01"), leg("02")], "Feedstock")).toEqual([]);
  });

  it("reports all legs missing load mass in one warning", () => {
    const result = aggregateTransportMassDistance(
      [
        leg("00000000-0000-0000-0000-000000000001", { loadMassKg: null }),
        leg("00000000-0000-0000-0000-000000000002", { loadMassKg: 0 }),
      ],
      "Feedstock",
    );

    expect(result.massDistanceTonneKm).toBeNull();
    expect(result.warning).toBe(
      "Feedstock transport has 2 legs without a load mass (00000000-0000-0000-0000-000000000001, 00000000-0000-0000-0000-000000000002). Record a load mass for each leg before submitting.",
    );
  });
});

describe("aggregateProductionRuns production claims", () => {
  it("keeps stored mass from every run but includes production inputs only once", () => {
    const run = (
      id: string,
      feedstockMassDryKg: number,
      dieselOperationLiters: number,
    ) =>
      ({
        id,
        code: id,
        startTime: new Date("2026-01-01T08:00:00Z"),
        endTime: new Date("2026-01-01T12:00:00Z"),
        biocharDryMassKg: 100,
        feedstockMassDryKg,
        dieselOperationLiters,
        dieselGensetLiters: 0,
        preprocessingFuelLiters: 0,
        electricityKwh: 10,
        samples: [],
      }) as unknown as ProductionRunForCertification;

    const result = aggregateProductionRuns(
      [run("run-a", 500, 5), run("run-b", 700, 7)],
      new Map([
        ["run-a", 0.5],
        ["run-b", 0.25],
      ]),
      { productionRunIds: new Set(["run-b"]) },
    );

    expect(result.totalBiocharDryMassKg).toBe(75);
    expect(result.totalFeedstockDryMassKg).toBe(700);
    expect(result.totalStartupDieselLitres).toBe(7);
    expect(result.totalElectricityKwh).toBe(10);
  });

  it("counts an unapplied member run in production while its stored mass stays zero", () => {
    const run = (id: string, biocharDryMassKg: number, feedstockMassDryKg: number) =>
      ({
        id,
        code: id,
        startTime: new Date("2026-01-01T08:00:00Z"),
        endTime: new Date("2026-01-01T12:00:00Z"),
        biocharDryMassKg,
        feedstockMassDryKg,
        dieselOperationLiters: 1,
        dieselGensetLiters: 0,
        preprocessingFuelLiters: 0,
        electricityKwh: 2,
        samples: [],
      }) as unknown as ProductionRunForCertification;

    const result = aggregateProductionRuns(
      [run("run-applied", 100, 500), run("run-unapplied", 200, 700)],
      new Map([
        ["run-applied", 0.5],
        ["run-unapplied", 0],
      ]),
      { productionRunIds: new Set(["run-applied", "run-unapplied"]) },
    );

    expect(result.totalBiocharDryMassKg).toBe(50);
    expect(result.totalFeedstockDryMassKg).toBe(1_200);
    expect(result.totalStartupDieselLitres).toBe(2);
    expect(result.totalElectricityKwh).toBe(4);
  });
});


it("returns a real zero only for empty transport owned elsewhere", () => {
  expect(aggregateTransportMassDistance([], "Feedstock", true)).toEqual({ massDistanceTonneKm: 0, warning: null });
  expect(aggregateTransportMassDistance([], "Feedstock", false)).toEqual({ massDistanceTonneKm: null, warning: null });
  const missingMass = aggregateTransportMassDistance([leg("01", { loadMassKg: null })], "Feedstock", true);
  expect(missingMass.massDistanceTonneKm).toBeNull();
  expect(missingMass.warning).toContain("without a load mass");
  const mixed = aggregateTransportMassDistance([leg("01"), leg("02", { transportMethodType: "rail" })], "Feedstock", true);
  expect(mixed.massDistanceTonneKm).toBeNull();
  expect(mixed.warning).not.toBeNull();
});

it("keeps failed output and dates out of material aggregation while front-loading inputs", () => {
  const material = { id: "material", code: "M", status: "complete", startTime: new Date("2026-03-10"), endTime: new Date("2026-03-11"),
    biocharDryMassKg: 100, feedstockMassDryKg: 200, dieselOperationLiters: 1 } as ProductionRunForCertification;
  const failed = { ...material, id: "failed", code: "F", status: "failed", startTime: new Date("2026-02-01"), endTime: new Date("2026-03-31"),
    biocharDryMassKg: 999, dieselOperationLiters: 2, dieselGensetLiters: 3, preprocessingFuelLiters: 4, electricityKwh: 5 } as ProductionRunForCertification;
  const result = aggregateProductionRuns([material, material], new Map([[material.id, 0.5]]), { failedContributors: [failed, failed] });
  expect(result).toMatchObject({ totalBiocharDryMassKg: 50, totalFeedstockDryMassKg: 400, totalStartupDieselLitres: 3,
    totalGensetDieselLitres: 7, totalElectricityKwh: 5, earliestStartTime: material.startTime, latestEndTime: material.endTime, warnings: [] });
  expect(result.sourceProductionRunIds).toEqual(["material", "failed"]);
  const followup = aggregateProductionRuns([material], undefined, { productionRunIds: new Set(), failedContributors: [] });
  expect(followup.totalFeedstockDryMassKg).toBe(0);
  expect(followup.totalBiocharDryMassKg).toBe(100);
});

describe("productionRunsBlocker", () => {
  const closed = (id: string, status: ProductionRunForCertification["status"]) => ({
    id, code: id, status, startTime: new Date("2026-01-01"), endTime: new Date("2026-01-02"), samples: [],
  }) as unknown as ProductionRunForCertification;
  const open = (id: string) => ({ ...closed(id, "running"), endTime: null }) as ProductionRunForCertification;

  const NONE_COMPLETE = "No complete production runs are available. Complete a production run before certification.";
  const openMessage = (code: string) => `Production run ${code} has no end time. Complete the run before certification.`;
  it.each([
    ["no runs", [], [], "no-runs", "aggregateProductionRuns: no production runs supplied"],
    ["an open run", [open("open")], [], "open-run", openMessage("open")],
    ["only a failed run", [closed("failed", "failed")], [], "no-complete-run", NONE_COMPLETE],
    ["a complete run beside an open one", [closed("done", "complete"), open("open")], [], "open-run", openMessage("open")],
    ["a complete run beside a failed one", [closed("done", "complete"), closed("failed", "failed")], [], null, null],
    ["a complete run with an open failed contributor", [closed("done", "complete")], [{ ...open("late"), status: "failed" }], "open-run", openMessage("late")],
    ["an open run before an open failed contributor", [open("first")], [{ ...open("late"), status: "failed" }], "open-run", openMessage("first")],
  ] as const)("refuses aggregation exactly when it names a blocker: %s", (_label, runs, failedContributors, reason, message) => {
    expect(productionRunsBlocker([...runs, ...failedContributors])?.reason ?? null).toBe(reason);
    const aggregate = () => aggregateProductionRuns([...runs], undefined, { failedContributors: [...failedContributors] as ProductionRunForCertification[] });
    if (message === null) expect(aggregate).not.toThrow();
    else expect(aggregate).toThrow(message);
  });
});
