import { VEHICLE_DECISION_ID, VEHICLE_UNSET_OPTION_ID, vehicleRowId, isDeliveryTransportCandidate } from "@/lib/certification/removal-template-setup-vehicles";
import type { IsometricGhgEntryTemplate } from "@/lib/isometric";
import { SafeError } from "@/lib/errors";
import { expectedSequestrationBlueprintKeys, isSequestrationBlueprintFamily, isStorageBlueprintKey, type DurabilityTier } from "@/lib/isometric/storage-blueprints";
import { sequestrationTemplateSelectionError } from "@/lib/isometric/sequestration-template-selection";
import { catalogCandidates, namedCatalogSource, hasCatalogDisambiguation, type AutomaticSourceId } from "@/lib/isometric/template-observations/catalog-sources";
import { allowedEntryPolicies } from "@/lib/isometric/template-observations/entry-policies";
import { effectiveContract, isAcceptableProposal, lineNeedsReview, type LineContract, type LineSources, type LineSourceProblem } from "@/lib/isometric/template-observations/line-sources";
import type { TemplateComponent, TemplateDefinition } from "@/lib/isometric/template-observations";
import { acceptsDeliveryVehicle, disjointDeliveryOwners, normalizeVehicleTypes } from "./delivery-vehicle-types";
import { SOURCE_LABELS } from "./removal-template-source-labels";
import { REMOVAL_TEMPLATE_BLOCKERS } from "./removal-template-blockers";

export type SetupAssignment = Pick<LineContract, "scope" | "automaticSource" | "entryPolicy" | "vehicleTypes" | "vehicleMappingEntry">;
export interface SetupOption { id: string; label: string; assignments: Record<string, SetupAssignment> }
export interface SetupComponent { component: TemplateComponent; groupKey: string; contract: LineContract | undefined }
export interface SetupDefault extends SetupComponent { proposal: SetupOption; options: SetupOption[] }
export interface SetupDecision { id: string; vehicleRows?: { id: string; vehicleType: string; currentComponentId?: string; unsetOptionId?: string }[]; kind: "vehicles" | "clash" | "source" | "added"; components: SetupComponent[]; options: SetupOption[] }
export interface RemovalTemplateSetupPlan { decided: SetupComponent[]; defaults: SetupDefault[]; decisions: SetupDecision[] }

export function templateFitsFacility(template: IsometricGhgEntryTemplate, durabilityOption: DurabilityTier | null): { fits: true } | { reason: string } {
  if (template.credit_type !== "REMOVAL") return { reason: "This is not a Removal template." };
  if (sequestrationTemplateSelectionError(template)) return { reason: REMOVAL_TEMPLATE_BLOCKERS.unsupportedSequestration };
  const keys = template.groups.flatMap((group) => group.components.map((component) => component.blueprint_key));
  if (!keys.some(isStorageBlueprintKey)) return { reason: "This template has no storage component." };
  if (durabilityOption && keys.some((key) => isSequestrationBlueprintFamily(key) && !expectedSequestrationBlueprintKeys(durabilityOption).has(key))) {
    return { reason: "The storage component does not match this facility's durability tier." };
  }
  return { fits: true };
}

function componentOptions(line: SetupComponent): SetupOption[] {
  const { component, groupKey } = line;
  const entryPolicy = allowedEntryPolicies(component).find((policy) => policy !== "none") ?? "none";
  const options: SetupOption[] = catalogCandidates(component, groupKey).map((source) => ({
    id: source, label: source,
    assignments: { [component.id]: { scope: "operating", automaticSource: source, entryPolicy: entryPolicy === "single" ? "none" : entryPolicy } },
  }));
  options.push({ id: "entry", label: "Manual entry", assignments: { [component.id]: { scope: "operating", entryPolicy } } });
  return options;
}

/** A clash is one joint choice. Reviewed vehicle assignments remain editable. */
export function setupPlan(definition: TemplateDefinition, lineSources: LineSources, problems: readonly LineSourceProblem[], fleetTypes: readonly string[] = []): RemovalTemplateSetupPlan {
  const plan: RemovalTemplateSetupPlan = { decided: [], defaults: [], decisions: [] };
  const pending: SetupComponent[] = [];
  for (const group of definition.groups) for (const component of group.components) {
    const line = { component, groupKey: group.key, contract: lineSources[component.id] };
    (lineNeedsReview(component.id, line.contract, problems) ? pending : plan.decided).push(line);
  }
  const deliveryCandidates = [...pending, ...plan.decided].filter(line =>
    isDeliveryTransportCandidate(line.component, line.groupKey));
  const hasVehicleMapping = deliveryCandidates.some(line => line.contract?.vehicleTypes || line.contract?.vehicleMappingEntry);
  if (hasVehicleMapping || deliveryCandidates.length > 1) {
    for (const line of deliveryCandidates) {
      if (pending.includes(line)) continue;
      // Reviewed owners remain decided for the settings summary and can be reassigned.
      pending.push(line);
    }
  }
  const hasReviewed = Object.values(lineSources).some((line) => line.origin === "reviewed" || line.origin === "carried");
  const usedSources = new Set(plan.decided.filter(line => !pending.includes(line)).flatMap((line) => line.contract?.automaticSource ?? []));
  const availableCandidates = (line: SetupComponent) =>
    catalogCandidates(line.component, line.groupKey).filter((source) => !usedSources.has(source));
  const preferredSource = (line: SetupComponent) => {
    const candidates = availableCandidates(line);
    return candidates.length === 1 ? candidates[0] : namedCatalogSource(line.component, line.groupKey, candidates);
  };
  const consumed = new Set<string>();
  for (const line of pending) {
    const id = line.component.id;
    if (consumed.has(id)) continue;
    const candidates = availableCandidates(line);
    const preferred = preferredSource(line);
    const competitors = preferred ? pending.filter(other => preferredSource(other) === preferred) : [];
    if (competitors.length > 1 || (hasVehicleMapping && preferred === "delivery-transport")) {
      competitors.forEach((other) => consumed.add(other.component.id));
      if (preferred === "delivery-transport") {
        const unfilteredOwner = competitors.find(line => plan.decided.includes(line) &&
          line.contract?.automaticSource === "delivery-transport" && !line.contract.vehicleTypes);
        plan.decisions.push({ id: VEHICLE_DECISION_ID, kind: "vehicles", components: competitors,
          vehicleRows: normalizeVehicleTypes(fleetTypes).map(vehicleType => ({ id: vehicleRowId(vehicleType), vehicleType,
            unsetOptionId: VEHICLE_UNSET_OPTION_ID,
            currentComponentId: competitors.find(line => line.contract?.vehicleTypes && acceptsDeliveryVehicle(line.contract.vehicleTypes, vehicleType))?.component.id
              ?? unfilteredOwner?.component.id })),
          options: competitors.map(line => ({ id: line.component.id, label: line.component.displayName,
            assignments: componentOptions(line).find(option => option.id === "delivery-transport")!.assignments })),
        });
        continue;
      }
      plan.decisions.push({ id: `clash:${preferred}`, kind: "clash", components: competitors,
        options: competitors.map((winner) => ({ id: winner.component.id, label: winner.component.displayName,
          assignments: Object.assign({}, ...competitors.map((other) => componentOptions(other).find((option) => option.id === (other === winner ? preferred : "entry"))!.assignments)),
        })),
      });
      continue;
    }
    const options = componentOptions(line).filter((option) => !usedSources.has(option.id as NonNullable<LineContract["automaticSource"]>));
    const acceptable = isAcceptableProposal(definition, lineSources, id);
    const proposal = acceptable
      ? options.find((option) => option.id === line.contract?.automaticSource) ?? options[0]
      : options[0];
    if (!acceptable && hasCatalogDisambiguation(line.component.blueprintKey) && candidates.length > 1) {
      plan.decisions.push({ id, kind: "source", components: [line], options });
    } else if (hasReviewed && !(acceptable && line.contract?.automaticSource && line.contract.automaticSource === namedCatalogSource(line.component, line.groupKey, candidates))) {
      // Pending additions stay explicit across later, unrelated observations.
      plan.decisions.push({ id, kind: "added", components: [line],
        options: [proposal, ...options.filter((option) => option !== proposal)] });
    } else {
      plan.defaults.push({ ...line, proposal, options });
    }
  }
  return plan;
}

export function vehicleAssignments(decision: SetupDecision, answers: Record<string, string>): Record<string, SetupAssignment> {
  const assignments: Record<string, SetupAssignment> = {};
  const rows = decision.vehicleRows ?? [];
  const offeredTypes = new Set(rows.map(row => row.vehicleType));
  const assignedTypes = new Map<string, string[]>();
  for (const line of decision.components) {
    // Keep historic types that are no longer represented in the fleet.
    assignedTypes.set(line.component.id, normalizeVehicleTypes(line.contract?.vehicleTypes ?? []).filter(type => !offeredTypes.has(type)));
  }
  for (const row of rows) {
    const choice = Object.hasOwn(answers, row.id) ? answers[row.id] : row.currentComponentId;
    if (choice === undefined || choice === row.unsetOptionId) continue;
    const types = assignedTypes.get(choice);
    if (!types || !decision.options.some(option => option.id === choice)) throw new SafeError("Choose an offered component for this vehicle type.");
    types.push(row.vehicleType);
  }
  for (const line of decision.components) {
    const id = line.component.id;
    const types = assignedTypes.get(id)!;
    const source = types.length ? "delivery-transport" : "entry";
    const option = componentOptions(line).find(option => option.id === source)!;
    const stored = line.contract && effectiveContract(line.contract);
    // Automatic components can keep manual entry disabled when their vehicle rows change.
    const entryPolicy = stored?.automaticSource === source && stored.entryPolicy === "none"
      ? stored.entryPolicy : option.assignments[id].entryPolicy;
    assignments[id] = { ...option.assignments[id], entryPolicy,
      ...(types.length ? { vehicleTypes: normalizeVehicleTypes(types) } : { vehicleMappingEntry: true }) };
  }
  return assignments;
}

/** Only server-offered option IDs are accepted, never client-supplied contracts. */
export function assignmentsFromPlan(plan: RemovalTemplateSetupPlan, answers: Record<string, string>, overrides: Record<string, string>): Record<string, SetupAssignment> {
  const assignments: Record<string, SetupAssignment> = {};
  if (Object.keys(answers).some((id) => !plan.decisions.some((decision) => (decision.kind === "vehicles" ? decision.vehicleRows?.some(row => row.id === id) : decision.id === id))) ||
      Object.keys(overrides).some((id) => !plan.defaults.some((line) => line.component.id === id))) {
    throw new SafeError("Choose only the component options offered in this setup.");
  }
  for (const decision of plan.decisions) {
    if (decision.kind === "vehicles") {
      Object.assign(assignments, vehicleAssignments(decision, answers));
      continue;
    }
    const option = resolvedDecisionOption(plan, decision, answers, overrides);
    if (!option) throw new SafeError("Answer every component decision before applying setup.");
    Object.assign(assignments, option.assignments);
  }
  for (const line of plan.defaults) {
    const optionId = overrides[line.component.id] ?? line.proposal.id;
    const option = line.options.find((candidate) => candidate.id === optionId);
    if (!option) throw new SafeError("Choose an offered option for this component.");
    Object.assign(assignments, option.assignments);
  }
  const usedSources = new Set<AutomaticSourceId>();
  const allAssignments = { ...Object.fromEntries(plan.decided.map((line) => [line.component.id, line.contract])), ...assignments };
  const deliveryOwners = Object.values(allAssignments).flatMap(assignment => assignment?.automaticSource === "delivery-transport" ? [assignment] : []);
  const deliveryDisjoint = disjointDeliveryOwners(deliveryOwners);
  for (const assignment of Object.values(allAssignments)) {
    const source = assignment?.automaticSource;
    if (!source) continue;
    if (source === "delivery-transport" && deliveryDisjoint) continue;
    if (usedSources.has(source)) {
      const label = SOURCE_LABELS[source];
      throw new SafeError(`${label ? `${label} is selected more than once. ` : ""}Each source can fill only one component. Choose a different source or Manual entry.`);
    }
    usedSources.add(source);
  }
  return assignments;
}

export function resolvedDecisionOption(plan: RemovalTemplateSetupPlan, decision: SetupDecision, answers: Record<string, string>, overrides: Record<string, string>) {
  if (decision.kind !== "source" || Object.hasOwn(answers, decision.id)) {
    return decision.options.find(option => option.id === answers[decision.id]);
  }
  const taken = sourcesTakenElsewhere(plan, answers, overrides, decision.id);
  if (decision.options.every(option => option.id === "entry" || taken.has(option.id as AutomaticSourceId))) {
    return decision.options.find(option => option.id === "entry");
  }
}

/** An unresolved clash already owns its source regardless of which component wins. */
export function sourcesTakenElsewhere(plan: RemovalTemplateSetupPlan, answers: Record<string, string>, overrides: Record<string, string>, componentOrDecisionId: string): Set<AutomaticSourceId> {
  const assignments: Record<string, SetupAssignment | undefined> = Object.fromEntries(plan.decided.map((line) => [line.component.id, line.contract]));
  for (const decision of plan.decisions) {
    Object.assign(assignments, decision.kind === "vehicles" ? vehicleAssignments(decision, answers)
      : decision.options.find(option => option.id === answers[decision.id])?.assignments);
  }
  for (const line of plan.defaults) {
    Object.assign(assignments, line.options.find((option) => option.id === (overrides[line.component.id] ?? line.proposal.id))?.assignments);
  }
  const excluded = new Set(plan.decisions.find((decision) => decision.id === componentOrDecisionId)?.components.map((line) => line.component.id) ?? [componentOrDecisionId]);
  const reserved = plan.decisions.flatMap(decision => decision.kind === "clash" && decision.id !== componentOrDecisionId && !answers[decision.id]
    ? Object.values(decision.options[0].assignments).flatMap(assignment => assignment.automaticSource ?? []) : []);
  return new Set([...reserved, ...Object.entries(assignments).flatMap(([componentId, assignment]) =>
    !excluded.has(componentId) && assignment?.automaticSource ? [assignment.automaticSource] : [])]);
}
