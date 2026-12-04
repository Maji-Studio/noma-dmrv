import {
  ownValue, PYROLYSIS_DIESEL_SPLIT, SAFETY_MARGIN_CARVE_OUT, SEMANTIC_BINDING_CATALOG,
  type BindingRole, type SourceFactKey,
} from "../semantic-binding-catalog";
import { compareIds } from "./normalize";
import type { TemplateComponent, TemplateInput } from "./types";
import { RETIRED_SOURCE_FACT, sourceFactAvailable } from "./source-fact-availability";

export { sourceFactAvailable } from "./source-fact-availability";

/** Stable persisted IDs. Tuples and group permissions stay in the catalog. */
export const SOURCE_IDS = {
  totalGensetDieselLitres: "run-genset-diesel",
  totalStartupDieselLitres: "run-startup-diesel",
  totalElectricityKwh: "run-electricity",
  feedstockTransportMassDistanceTonneKm: "feedstock-transport",
  biocharTransportMassDistanceTonneKm: "delivery-transport",
  [RETIRED_SOURCE_FACT]: "sample-transport",
  totalFeedstockDryMassKg: "feedstock-dry-mass",
  totalBiocharDryMassKg: "biochar-dry-mass",
  weightedOrganicCarbonPercent: "sequestration",
} as const satisfies Partial<Record<SourceFactKey, string>>;

export type AutomaticSourceId = typeof SOURCE_IDS[keyof typeof SOURCE_IDS] | "safety-margin";

/** Runtime availability is separate from the stable catalog/hash projections. */
export function automaticSourceAvailable(source: AutomaticSourceId): boolean {
  return source !== SOURCE_IDS[RETIRED_SOURCE_FACT] || sourceFactAvailable(RETIRED_SOURCE_FACT);
}

function roleSources(role: BindingRole, groupKey: string): AutomaticSourceId[] {
  if (role.strategy === "project-scope-forbidden") return [];
  if (role.strategy === "measurement-sample" || groupKey === "co2-stored") return ["sequestration"];
  if (role.disambiguation?.name === SAFETY_MARGIN_CARVE_OUT.name) return ["safety-margin"];
  const facts = role.disambiguation ? Object.values(role.disambiguation.sources) : [role.source];
  return facts.flatMap((fact) => {
    const id = ownValue<AutomaticSourceId>(SOURCE_IDS, fact);
    return id ? [id] : [];
  });
}

/** Resolve one catalog role, using declared display names only to disambiguate it. */
export function catalogSourceForRole(
  blueprintKey: string,
  inputKey: string,
  groupKey: string,
  componentDisplayName?: string,
): AutomaticSourceId | undefined {
  const inputs = ownValue(SEMANTIC_BINDING_CATALOG, blueprintKey);
  const binding = inputs && ownValue(inputs, inputKey);
  const role = binding && ownValue(binding.roles, groupKey);
  if (!role) return undefined;
  const sources = roleSources(role, groupKey);
  if (role.strategy === "aggregated-datapoint" && role.disambiguation) {
    const fact = componentDisplayName && ownValue(role.disambiguation.sources, componentDisplayName);
    return sources.find((source) => automaticSourceFact(source) === fact);
  }
  return sources.length === 1 ? sources[0] : undefined;
}

/** Only IDs with an operative catalog role are offered. */
export const AUTOMATIC_SOURCE_IDS: readonly AutomaticSourceId[] = [...new Set(
  Object.values(SEMANTIC_BINDING_CATALOG).flatMap((inputs) => Object.values(inputs).flatMap((binding) =>
    Object.entries(binding.roles).flatMap(([groupKey, role]) => roleSources(role, groupKey)),
  )),
)].sort(compareIds);

function inputCandidates(blueprintKey: string, input: TemplateInput, groupKey: string): AutomaticSourceId[] {
  const binding = ownValue(SEMANTIC_BINDING_CATALOG, blueprintKey);
  const inputBinding = binding && ownValue(binding, input.key);
  const role = inputBinding && ownValue(inputBinding.roles, groupKey);
  if (!role || (inputBinding?.datapoint && inputBinding.datapoint.expectedQuantityKind !== input.quantityKind)) return [];
  if (role.strategy === "measurement-sample" && role.source === "direct-datapoint" && role.quantityKind !== input.quantityKind) return [];
  return roleSources(role, groupKey);
}

/** No display-name resolution: disambiguated roles expose all review choices. */
export function catalogCandidates(component: TemplateComponent, groupKey: string): AutomaticSourceId[] {
  const monitored = component.inputs.filter((input) => input.type === "monitored");
  if (monitored.length === 0) return [];
  // Legacy trucks use paired mass/distance. Their source choices are the same
  // catalog transport roles as the replacement mass-distance blueprint (#1020).
  if (component.blueprintKey === "transport" && monitored.length === 2 &&
      monitored.some((input) => input.key === "mass" && input.quantityKind === "mass") &&
      monitored.some((input) => input.key === "distance" && input.quantityKind === "distance")) {
    return [...new Set(Object.values(SEMANTIC_BINDING_CATALOG).flatMap((inputs) =>
      Object.values(inputs).flatMap((binding) => {
        const role = ownValue(binding.roles, groupKey);
        return binding.datapoint?.expectedQuantityKind === "mass_distance" && role ? roleSources(role, groupKey) : [];
      }),
    ))].filter(automaticSourceAvailable).sort(compareIds);
  }
  const candidates = monitored.map((input) => inputCandidates(component.blueprintKey, input, groupKey));
  return [...new Set(candidates[0].filter((id) => automaticSourceAvailable(id) && candidates.every((options) => options.includes(id))))].sort(compareIds);
}

/** Match declared names only among the sources supported by every monitored input. */
export function namedCatalogSource(component: TemplateComponent, groupKey: string, candidates: AutomaticSourceId[]) {
  const bindings = ownValue(SEMANTIC_BINDING_CATALOG, component.blueprintKey);
  const inputs = component.inputs.filter(input => input.type === "monitored");
  if (!inputs.some(input => {
    const binding = bindings && ownValue(bindings, input.key);
    const role = binding && ownValue(binding.roles, groupKey);
    return role?.strategy === "aggregated-datapoint" && role.disambiguation?.name === PYROLYSIS_DIESEL_SPLIT.name;
  })) return undefined;
  return candidates.find(candidate => inputs.every(input =>
    catalogSourceForRole(component.blueprintKey, input.key, groupKey, component.displayName) === candidate));
}

export function hasCatalogDisambiguation(blueprintKey: string): boolean {
  const bindings = ownValue(SEMANTIC_BINDING_CATALOG, blueprintKey);
  return Object.values(bindings ?? {}).some((binding) => Object.values(binding.roles).some((role) =>
    role.strategy === "aggregated-datapoint" && role.disambiguation !== undefined,
  ));
}

/** The stable contract ID selects a catalog fact, never a display label. */
export function automaticSourceFact(source: AutomaticSourceId): SourceFactKey {
  if (source === "safety-margin") return "totalBiocharDryMassKg";
  const match = Object.entries(SOURCE_IDS).find(([, id]) => id === source);
  if (!match) throw new Error("Unknown automatic source");
  return match[0] as SourceFactKey;
}
