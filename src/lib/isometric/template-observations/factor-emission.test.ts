import { beforeAll, describe, expect, it } from "vitest";
import enrichmentFixture from "../../../../tests/fixtures/isometric/sandbox-enrichment-2026-10-15.json";
import templateFixture from "../../../../tests/fixtures/isometric/sandbox-template-2026-10-15.json";
import type { IsometricClient } from "../client";
import type { IsometricComponentBlueprint } from "../projects";
import type { Datapoint } from "../submissions";
import { deriveCo2eFactor, factorEmissionKg } from "./factor-emission";
import { loadTemplateEnrichment } from "./load-enrichment";
import { normalizeTemplateDefinition } from "./normalize";
import { timeBasedEmissionsFixture } from "./test-support";
import { timeEmissionKg, timeEmissionRatePerHour } from "./time-emission";
import type { GhgEntryTemplate, InputEnrichment, TemplateEnrichment } from "./types";
import { ATOM_MAGNITUDE_SCALES, canonicalAtoms } from "./units";

const template = templateFixture as GhgEntryTemplate;
const components = normalizeTemplateDefinition(template).groups.flatMap((group) => group.components);
const componentFor = (blueprint: string, displayName?: string) => components.find((component) =>
  component.blueprintKey === blueprint && (displayName === undefined || component.displayName === displayName),
)!;
let enrichment: TemplateEnrichment;

beforeAll(async () => {
  const datapoints = enrichmentFixture.datapoints as Record<string, Datapoint>;
  const client = { get: async (path: string) => datapoints[path.split("/").at(-1)!] } as unknown as IsometricClient;
  enrichment = await loadTemplateEnrichment(client, template, enrichmentFixture.blueprints as IsometricComponentBlueprint[]);
});

describe("deriveCo2eFactor", () => {
  it.each([
    ["Generator diesel usage", "fuel_usage_by_volume", "volume", "2.7", "kgCO2e / liter", "L", 2.7],
    ["Metered electricity use emissions", "grid_electricity_use", "energy", "0.531", "kgCO2e / kilowatt_hour", "kWh", 0.531],
    ["Biomass transportations to processing site via truck", "mass_distance_based_ci_emissions", "mass_distance", "0.27206", "kgCO2e / kilometer / metric_ton", "km * tonne", 0.27206],
    ["Sampling consumables", "mass_based_ci_emissions", "mass", "2.9", "kgCO2e / kilogram", "kg", 2.9],
    ["Staff travel flights", "distance_based_ci_emissions", "distance", "0.14165", "kgCO2e / kilometer", "km", 0.14165],
  ] as const)("reads the fixed factor of %s from the sandbox template", (name, blueprint, inputKind, magnitude, unit, inputUnit, kgPerInputUnit) => {
    const component = componentFor(blueprint, name);
    const factor = deriveCo2eFactor(component, enrichment);
    expect(factor).toMatchObject({ magnitude, unit, inputUnit, inputKind });
    expect(factor?.kgPerInputUnit).toBeCloseTo(kgPerInputUnit, 12);
    expect(factorEmissionKg({ magnitude: "2", unit: inputUnit }, factor)).toBeCloseTo(2 * kgPerInputUnit, 12);
  });

  it("looks at quantity kinds and preserves the fixed value's spelling", () => {
    const component = { ...componentFor("grid_electricity_use"), blueprintKey: "new_blueprint" };
    const observed = { [component.id]: {
      electricity_use: { unit: "kilowatt_hour" },
      grid_carbon_intensity: { unit: "g_co2e / watt_hour", fixedValue: "5.3100e-1" },
    } };
    expect(deriveCo2eFactor(component, observed)).toEqual({
      magnitude: "5.3100e-1", unit: "g_co2e / watt_hour", inputKind: "energy", inputUnit: "kWh", kgPerInputUnit: 0.531,
    });
  });

  it("requires exactly one monitored input and one carbon factor", () => {
    const direct = componentFor("ghg_direct_emissions");
    const component = componentFor("grid_electricity_use");
    const monitored = component.inputs.find((input) => input.type === "monitored")!;
    const fixed = component.inputs.find((input) => input.type === "fixed")!;
    expect(deriveCo2eFactor(direct, enrichment)).toBeNull();
    expect(deriveCo2eFactor({ ...direct, inputs: direct.inputs.filter((input) => input.key !== "concentration") }, enrichment)).toBeNull();
    expect(deriveCo2eFactor({ ...component, inputs: [...component.inputs, { ...fixed, key: "second_factor" }] }, enrichment)).toBeNull();
    expect(deriveCo2eFactor({ ...component, inputs: [...component.inputs, { ...monitored, key: "second_activity" }] }, enrichment)).toBeNull();
    expect(deriveCo2eFactor({ ...component, inputs: [fixed] }, enrichment)).toBeNull();
  });

  it.each<[string, InputEnrichment | undefined]>([
    ["absent enrichment", undefined],
    ["unknown enrichment", { status: "unknown" }],
    ["no fixed value", { unit: "kgCO2e / kWh" }],
    ["null fixed value", { unit: "kgCO2e / kWh", fixedValue: null }],
    ["unreadable fixed value", { unit: "kgCO2e / kWh", fixedValue: "1,23" }],
    ["non-finite normalized rate", { unit: "kgCO2e / kWh", fixedValue: "1e400" }],
    ["missing unit", { unit: "", fixedValue: 1 }],
    ["unknown unit", { unit: "kgCO2e / furlong", fixedValue: 1 }],
    ["different dimensions", { unit: "kgCO2e / kg", fixedValue: 1 }],
    ["non-carbon numerator", { unit: "kg / kWh", fixedValue: 1 }],
    ["extra factors with cancelling dimensions", { unit: "kgCO2e * m / (m * kWh)", fixedValue: 1 }],
  ])("refuses a factor with %s", (_name, fixed) => {
    const component = componentFor("grid_electricity_use");
    const observed = { [component.id]: { electricity_use: { unit: "kWh" }, ...(fixed ? { grid_carbon_intensity: fixed } : {}) } };
    expect(deriveCo2eFactor(component, observed)).toBeNull();
  });

  it.each<InputEnrichment | undefined>([undefined, { status: "unknown" }, { unit: "" }, { unit: "kg" }])(
    "requires readable monitored enrichment (%j)", (monitored) => {
      const component = componentFor("grid_electricity_use");
      const observed = { [component.id]: {
        grid_carbon_intensity: { unit: "kgCO2e / kWh", fixedValue: 1 },
        ...(monitored ? { electricity_use: monitored } : {}),
      } };
      expect(deriveCo2eFactor(component, observed)).toBeNull();
    },
  );
});

describe("factorEmissionKg", () => {
  it.each([
    ["fuel_usage_by_volume", "liter", "m^3", 1000],
    ["grid_electricity_use", "kWh", "megawatt_hour", 1000],
    ["grid_electricity_use", "kWh", "MJ", 1 / 3.6],
    ["mass_based_ci_emissions", "kg", "tonne", 1000],
    ["distance_based_ci_emissions", "km", "mi", 1.609344],
    ["mass_distance_based_ci_emissions", "tonne * km", "kg * km", 0.001],
  ] as const)("converts %s between %s and %s in both directions", (blueprint, first, second, secondInFirst) => {
    const component = componentFor(blueprint);
    const monitored = component.inputs.find((input) => input.type === "monitored")!;
    const fixed = component.inputs.find((input) => input.type === "fixed")!;
    const factorFor = (denominator: string) => deriveCo2eFactor(component, { [component.id]: {
      [monitored.key]: { unit: first },
      [fixed.key]: { unit: `kgCO2e / (${denominator})`, fixedValue: 1 },
    } });
    expect(factorEmissionKg({ magnitude: "1", unit: second }, factorFor(first))).toBeCloseTo(secondInFirst, 12);
    expect(factorEmissionKg({ magnitude: "1", unit: first }, factorFor(second))).toBeCloseTo(1 / secondInFirst, 12);
  });

  it.each([
    ["kgCO2e / hour", "0.41264", "12.5", "h"],
    ["gCO2e / day", "500", "12", "hour"],
    ["tCO2e / hour", "0.002", "2", "day"],
    ["kg_co2e / min", "2", "90", "s"],
  ])("matches the legacy time preview for %s", (unit, fixedValue, magnitude, timeUnit) => {
    const { template } = timeBasedEmissionsFixture();
    const component = normalizeTemplateDefinition(template).groups[0].components[0];
    const factor = deriveCo2eFactor(component, { [component.id]: {
      time: { unit: "hour" },
      emissions_per_unit_time: { unit, fixedValue },
    } });
    const rate = timeEmissionRatePerHour(unit, fixedValue);
    const figure = { magnitude, unit: timeUnit };
    expect(factor).toMatchObject({ magnitude: fixedValue, unit, inputUnit: "h", inputKind: "time", kgPerInputUnit: rate });
    expect(factorEmissionKg(figure, factor)).toBe(timeEmissionKg(figure, rate));
  });

  it("returns null for unreadable figures and keeps zero as a preview", () => {
    const factor = deriveCo2eFactor(componentFor("grid_electricity_use"), enrichment);
    expect(factorEmissionKg({ magnitude: "0", unit: "MWh" }, factor)).toBe(0);
    expect(factorEmissionKg({ magnitude: "x", unit: "MWh" }, factor)).toBeNull();
    expect(factorEmissionKg({ magnitude: "1e400", unit: "MWh" }, factor)).toBeNull();
    expect(factorEmissionKg({ magnitude: "2", unit: "" }, factor)).toBeNull();
    expect(factorEmissionKg({ magnitude: "2", unit: "kg" }, factor)).toBeNull();
    expect(factorEmissionKg({ magnitude: "2", unit: "kWh" }, null)).toBeNull();
  });
});

it("has a magnitude scale for every canonical atom in a preview dimension", () => {
  for (const [dimension, scales] of Object.entries(ATOM_MAGNITUDE_SCALES)) {
    expect(Object.keys(scales).sort()).toEqual(canonicalAtoms(dimension).sort());
  }
});
