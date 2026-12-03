import { beforeAll, describe, expect, it } from "vitest";
import enrichmentFixture from "../../../tests/fixtures/isometric/sandbox-enrichment-2026-10-15.json";
import templateFixture from "../../../tests/fixtures/isometric/sandbox-template-2026-10-15.json";
import type { IsometricClient } from "../isometric/client";
import type { IsometricComponentBlueprint } from "../isometric/projects";
import type { Datapoint } from "../isometric/submissions";
import { deriveCo2eFactor } from "../isometric/template-observations/factor-emission";
import { loadTemplateEnrichment } from "../isometric/template-observations/load-enrichment";
import { normalizeTemplateDefinition } from "../isometric/template-observations/normalize";
import type { GhgEntryTemplate, TemplateDefinition, TemplateEnrichment } from "../isometric/template-observations/types";
import { removalTemplateFactors } from "./removal-template-factors";

const template = templateFixture as GhgEntryTemplate;
const definition = normalizeTemplateDefinition(template);
let enrichment: TemplateEnrichment;

beforeAll(async () => {
  const datapoints = enrichmentFixture.datapoints as Record<string, Datapoint>;
  const client = { get: async (path: string) => datapoints[path.split("/").at(-1)!] } as unknown as IsometricClient;
  enrichment = await loadTemplateEnrichment(client, template, enrichmentFixture.blueprints as IsometricComponentBlueprint[]);
});

describe("removalTemplateFactors", () => {
  it("lists every non-empty group with each component's factor, null where there is no single fixed factor", () => {
    const groups = removalTemplateFactors({ definition, enrichment });
    expect(groups.length).toBeGreaterThan(0);
    const components = groups.flatMap((group) => group.components);
    expect(components.some((component) => component.factor !== null)).toBe(true);
    expect(components.some((component) => component.factor === null)).toBe(true);
    expect(groups.every((group) => group.components.length > 0)).toBe(true);
  });

  it("distinguishes an absent factor from an unreadable fixed factor value, unit, or enrichment", () => {
    const activity = { key: "activity", type: "monitored", quantityKind: "energy" } as const;
    const factor = { key: "factor", type: "fixed", quantityKind: "energy_carbon_emission_factor", fixedDatapointId: "factor-id" } as const;
    const component = { id: "grid", displayName: "Grid electricity", description: null, blueprintKey: "grid_electricity_use" };
    const definition: TemplateDefinition = { groups: [{
      id: "power", key: "power", displayName: "Power", description: "",
      components: [
        { ...component, id: "absent", inputs: [activity] },
        ...["unread", "unit", "value"].map((id) => ({ ...component, id, inputs: [activity, factor] })),
      ],
    }] };
    const enrichment: TemplateEnrichment = {
      unread: { activity: { unit: "kWh" } },
      unit: { activity: { unit: "kWh" }, factor: { unit: "unknown", fixedValue: "0.5" } },
      value: { activity: { unit: "kWh" }, factor: { unit: "kgCO2e / kWh", fixedValue: "unknown" } },
    };

    expect(removalTemplateFactors({ definition, enrichment })[0].components).toMatchObject([
      { id: "absent", factor: null, reason: "noSingleFixedFactor" },
      { id: "unread", factor: null, reason: "unreadableFactor" },
      { id: "unit", factor: null, reason: "unreadableFactor" },
      { id: "value", factor: null, reason: "unreadableFactor" },
    ]);
  });

  it("lists a single fixed factor for a component with multiple monitored inputs while the preview stays unavailable", () => {
    const component = {
      id: "grid", displayName: "Grid electricity", description: null, blueprintKey: "grid_electricity_use",
      inputs: [
        { key: "activity", type: "monitored", quantityKind: "energy" },
        { key: "other", type: "monitored", quantityKind: "mass" },
        { key: "factor", type: "fixed", quantityKind: "energy_carbon_emission_factor", fixedDatapointId: "factor-id" },
      ],
    } satisfies TemplateDefinition["groups"][number]["components"][number];
    const definition: TemplateDefinition = { groups: [{
      id: "power", key: "power", displayName: "Power", description: "", components: [component],
    }] };
    const enrichment: TemplateEnrichment = { grid: { factor: { unit: "g_co2e / watt_hour", fixedValue: "5.3100e-1" } } };

    expect(removalTemplateFactors({ definition, enrichment })[0].components[0]).toMatchObject({
      factor: { magnitude: "5.3100e-1", unit: "g_co2e / watt_hour", kgPerInputUnit: 0.000531, inputUnit: "Wh" },
      notUsedInPreview: "severalInputs",
    });
    expect(deriveCo2eFactor(component, enrichment)).toBeNull();
  });

  it("reports the fixed factor per activity unit when the component has one compatible monitored input", () => {
    const component = {
      id: "grid", displayName: "Grid electricity", description: null, blueprintKey: "grid_electricity_use",
      inputs: [
        { key: "activity", type: "monitored", quantityKind: "energy" },
        { key: "factor", type: "fixed", quantityKind: "energy_carbon_emission_factor", fixedDatapointId: "factor-id" },
      ],
    } satisfies TemplateDefinition["groups"][number]["components"][number];
    const definition: TemplateDefinition = { groups: [{
      id: "power", key: "power", displayName: "Power", description: "", components: [component],
    }] };
    const enrichment: TemplateEnrichment = {
      grid: { activity: { unit: "kWh" }, factor: { unit: "g_co2e / watt_hour", fixedValue: "0.5" } },
    };

    expect(removalTemplateFactors({ definition, enrichment })[0].components[0]).toMatchObject({
      factor: { magnitude: "0.5", unit: "g_co2e / watt_hour", kgPerInputUnit: 0.5, inputUnit: "kWh" },
    });
    expect(removalTemplateFactors({ definition, enrichment })[0].components[0]).not.toHaveProperty("notUsedInPreview");
  });

  it("flags a shown factor the preview cannot use for a mismatched input kind", () => {
    const component = {
      id: "grid", displayName: "Grid electricity", description: null, blueprintKey: "grid_electricity_use",
      inputs: [
        { key: "activity", type: "monitored", quantityKind: "mass" },
        { key: "factor", type: "fixed", quantityKind: "energy_carbon_emission_factor", fixedDatapointId: "factor-id" },
      ],
    } satisfies TemplateDefinition["groups"][number]["components"][number];
    const definition: TemplateDefinition = { groups: [{ id: "power", key: "power", displayName: "Power", description: "", components: [component] }] };
    const enrichment: TemplateEnrichment = { grid: { activity: { unit: "kg" }, factor: { unit: "g_co2e / watt_hour", fixedValue: "0.5" } } };
    expect(removalTemplateFactors({ definition, enrichment })[0].components[0]).toMatchObject({ notUsedInPreview: "unusable" });
  });

  it("uses the generic hint for a shown factor with zero monitored inputs", () => {
    const definition: TemplateDefinition = { groups: [{
      id: "power", key: "power", displayName: "Power", description: "",
      components: [{
        id: "grid", displayName: "Grid electricity", description: null, blueprintKey: "grid_electricity_use",
        inputs: [{ key: "factor", type: "fixed", quantityKind: "energy_carbon_emission_factor", fixedDatapointId: "factor-id" }],
      }],
    }] };
    const enrichment: TemplateEnrichment = { grid: { factor: { unit: "kgCO2e / kWh", fixedValue: "0.5" } } };
    expect(removalTemplateFactors({ definition, enrichment })[0].components[0]).toMatchObject({
      factor: { magnitude: "0.5" }, notUsedInPreview: "unusable",
    });
  });

  it.each([
    ["safety-margin", "mass_based_ci_emissions", "mass", "mass_carbon_emission_factor", "kg", "kgCO2e / kg"],
    ["delivery-transport", "mass_distance_based_ci_emissions", "mass_distance", "mass_distance_carbon_emission_factor", "km * tonne", "kgCO2e / kilometer / metric_ton"],
  ] as const)("uses the fixed factor of the %s source in the preview", (automaticSource, blueprintKey, quantityKind, factorKind, unit, factorUnit) => {
    const definition: TemplateDefinition = { groups: [{
      id: "group", key: "group", displayName: "Group", description: "",
      components: [{
        id: "component", displayName: "Component", description: null, blueprintKey,
        inputs: [
          { key: quantityKind, type: "monitored", quantityKind },
          { key: "factor", type: "fixed", quantityKind: factorKind, fixedDatapointId: "factor-id" },
        ],
      }],
    }] };
    const enrichment: TemplateEnrichment = { component: { [quantityKind]: { unit }, factor: { unit: factorUnit, fixedValue: "0.5" } } };
    const contract = { scope: "operating", entryPolicy: "none", automaticSource } as const;
    const components = (origin: "reviewed" | "proposed") => removalTemplateFactors({
      definition, enrichment, lineSources: { component: { ...contract, origin } },
    })[0].components;
    expect(components("reviewed")[0]).toMatchObject({ factor: { kgPerInputUnit: 0.5 } });
    expect(components("reviewed")[0]).not.toHaveProperty("notUsedInPreview");
    expect(components("proposed")[0]).not.toHaveProperty("notUsedInPreview");
  });

  it("orders groups as the template does", () => {
    const groups = removalTemplateFactors({ definition, enrichment });
    const last = groups[groups.length - 1];
    const first = groups[0];
    const lineSources = Object.fromEntries(
      definition.groups.flatMap((group) => group.components.map((component) => [
        component.id,
        { templateOrder: { groupPosition: group.key === first.key ? 9 : group.key === last.key ? 0 : 5, position: 0 } },
      ])),
    );
    const reordered = removalTemplateFactors({ definition, enrichment, lineSources });
    expect(reordered[0].key).toBe(last.key);
  });

  it("restores component positions within a group and keeps normalized order without them", () => {
    const group = definition.groups.find((group) => group.components.length > 1)!;
    const [first, second] = group.components;
    const twoComponents = { groups: [{ ...group, components: [first, second] }] };
    const lineSources = {
      [first.id]: { templateOrder: { groupPosition: 0, position: 1 } },
      [second.id]: { templateOrder: { groupPosition: 0, position: 0 } },
    };
    expect(removalTemplateFactors({ definition: twoComponents, enrichment, lineSources })[0].components.map(({ id }) => id)).toEqual([second.id, first.id]);
    expect(removalTemplateFactors({ definition: twoComponents, enrichment })[0].components.map(({ id }) => id)).toEqual([first.id, second.id]);
  });
});
