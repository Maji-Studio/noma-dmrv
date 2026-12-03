import { VEHICLE_DECISION_ID, VEHICLE_UNSET_OPTION_ID, vehicleRowId } from "@/lib/certification/removal-template-setup-vehicles";
import type { SetupAssignment, SetupComponent, SetupDecision, SetupDefault, SetupOption, RemovalTemplateSetupPlan } from "@/lib/certification/removal-template-setup-plan";
import type { SetupData, SetupTemplate } from "./setup-steps";
import { SEMANTIC_BINDING_CATALOG } from "@/lib/isometric/semantic-binding-catalog";

type Source = NonNullable<SetupAssignment["automaticSource"]>;

export function component(id: string, displayName: string): SetupComponent {
  return { component: { id, displayName, blueprintKey: "ghg_electricity" } as SetupComponent["component"], groupKey: "group", contract: undefined };
}

export const operating = (automaticSource?: Source, entryPolicy: SetupAssignment["entryPolicy"] = "none"): SetupAssignment => ({ scope: "operating", automaticSource, entryPolicy });

export function option(id: string, label: string, assignments: Record<string, SetupAssignment>): SetupOption {
  return { id, label, assignments };
}

export const PYROLYZER = component("pyrolyzer", "Pyrolyzer electricity usage");
export const PROCESSING = component("processing", "Biochar processing electricity usage");
export const FUEL = component("fuel", "Biomass processing fuel usage");

export const electricityClash: SetupDecision = {
  id: "clash:run-electricity", kind: "clash", components: [PYROLYZER, PROCESSING],
  options: [
    option("pyrolyzer", "Pyrolyzer electricity usage", { pyrolyzer: operating("run-electricity"), processing: operating(undefined, "additive") }),
    option("processing", "Biochar processing electricity usage", { processing: operating("run-electricity"), pyrolyzer: operating(undefined, "additive") }),
  ],
};

export const dieselSource: SetupDecision = {
  id: "fuel", kind: "source", components: [FUEL],
  options: [
    option("run-genset-diesel", "run-genset-diesel", { fuel: operating("run-genset-diesel") }),
    option("run-startup-diesel", "run-startup-diesel", { fuel: operating("run-startup-diesel") }),
    option("entry", "Manual entry", { fuel: operating(undefined, "additive") }),
  ],
};

const deliveryAssignment = (vehicleTypes: string[]): SetupAssignment => ({ ...operating("delivery-transport"), vehicleTypes });
const MASS_DISTANCE_BLUEPRINT = "mass_distance_based_ci_emissions";
// The input comes from the binding catalog, so this fixture never mirrors a binding tuple (tests/binding-tuple-literal-guard.test.ts).
const [massDistanceInput, massDistanceBinding] = Object.entries(SEMANTIC_BINDING_CATALOG[MASS_DISTANCE_BLUEPRINT])[0];
/** A delivery component as Isometric ships it: the Mass-distance blueprint, in the biochar transport group. */
const deliveryComponent = (id: string, displayName: string): SetupComponent => ({
  component: { id, displayName, blueprintKey: MASS_DISTANCE_BLUEPRINT, inputs: [{ key: massDistanceInput, type: "monitored", quantityKind: massDistanceBinding.datapoint?.expectedQuantityKind }] } as SetupComponent["component"],
  groupKey: "biochar-transport", contract: undefined,
});
/** The old `transport` blueprint: separate mass and distance inputs. */
export const oldTransport = (line: SetupComponent): SetupComponent => ({
  ...line,
  component: { ...line.component, blueprintKey: "transport", inputs: [{ key: "mass", type: "monitored", quantityKind: "mass" }, { key: "distance", type: "monitored", quantityKind: "distance" }] } as SetupComponent["component"],
});
export const TRIKE_LEGS = deliveryComponent("trike-legs", "Biochar transport by trike");
export const TRUCK_LEGS = deliveryComponent("truck-legs", "Biochar transport by truck");

/** Two delivery components compete for the fleet's vehicle types; Trike is mapped, Truck and Van are not. */
export const vehicleDecision: SetupDecision = {
  id: VEHICLE_DECISION_ID, kind: "vehicles", components: [TRIKE_LEGS, TRUCK_LEGS],
  vehicleRows: [
    { id: vehicleRowId("trike"), vehicleType: "trike", currentComponentId: "trike-legs", unsetOptionId: VEHICLE_UNSET_OPTION_ID },
    { id: vehicleRowId("truck"), vehicleType: "truck", unsetOptionId: VEHICLE_UNSET_OPTION_ID },
    { id: vehicleRowId("van"), vehicleType: "van", unsetOptionId: VEHICLE_UNSET_OPTION_ID },
  ],
  options: [
    option("trike-legs", "Biochar transport by trike", { "trike-legs": deliveryAssignment(["trike"]) }),
    option("truck-legs", "Biochar transport by truck", { "truck-legs": deliveryAssignment(["truck"]) }),
  ],
};

/** A component added after setup: noma's proposal first, nothing preselected. */
export const addedComponent: SetupDecision = {
  id: "added", kind: "added", components: [component("added", "Staff transport")],
  options: [
    option("entry", "Manual entry", { added: operating(undefined, "additive") }),
    option("run-electricity", "run-electricity", { added: operating("run-electricity") }),
  ],
};

export const startupDefault: SetupDefault = {
  ...component("startup", "Startup fuel usage"),
  proposal: option("run-startup-diesel", "run-startup-diesel", { startup: operating("run-startup-diesel") }),
  options: [
    option("run-startup-diesel", "run-startup-diesel", { startup: operating("run-startup-diesel") }),
    option("entry", "Manual entry", { startup: operating(undefined, "additive") }),
  ],
};

export function template(id: string, name: string, plan: Partial<RemovalTemplateSetupPlan> = {}, blockedReason: string | null = null): SetupTemplate {
  const full: RemovalTemplateSetupPlan = { decided: [], defaults: [], decisions: [], ...plan };
  return {
    batchesThatSwitch: [], batchesKept: [],
    id, name, componentCount: full.decided.length + full.defaults.length + full.decisions.reduce((sum, decision) => sum + decision.components.length, 0),
    plan: full, ready: full.decisions.length === 0, toDecideCount: full.decisions.length,
    semanticFingerprint: `${id}-semantic`, fullFingerprint: `${id}-full`, planFingerprint: `${id}-plan`, blockedReason,
  };
}

export function setupData(overrides: Partial<SetupData> = {}): SetupData {
  return {
    facility: { id: "11111111-1111-4111-8111-111111111111", name: "Mafinga Facility" },
    projectName: "Tanzania biochar", tier: "1000_year", fitting: [], notFitting: [],
    removalTemplateId: null, currentToDecideCount: 0,
    currentTemplateName: null,
    batchesThatSwitch: [], batchesKept: [],
    batchVersions: [
      { id: "22222222-2222-4222-8222-222222222222", expectedVersion: 3, removalTemplateId: null },
      { id: "33333333-3333-4333-8333-333333333333", expectedVersion: 1, removalTemplateId: null },
    ],
    viewerCanManage: true, ...overrides,
  } as SetupData;
}
