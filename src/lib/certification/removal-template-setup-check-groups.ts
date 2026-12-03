/**
 * How the Check step groups the choices noma cannot make, one block per thing
 * noma records: delivery lines by vehicle type, a figure several components
 * ask for, the sources that share a choice of components ("Diesel from
 * production runs"), and components added since the last setup. Pure, so the
 * step and its tests share it.
 */
import { optionSource, sourceLabel } from "./removal-template-setup-copy";
import { DELIVERY_TRANSPORT_SOURCE } from "./removal-template-setup-vehicles";
import { TRANSPORT_BLUEPRINT_KEY } from "@/lib/isometric/emission-line-constants";
import type { RemovalTemplateSetupPlan, SetupComponent, SetupDecision } from "./removal-template-setup-plan";

export type CheckGroup =
  | { kind: "vehicles"; key: string; title: string; decision: SetupDecision }
  | { kind: "clash"; key: string; title: string; decision: SetupDecision }
  | { kind: "sources"; key: string; title: string; sources: string[]; decisions: SetupDecision[] }
  | { kind: "added"; key: string; title: string; decisions: SetupDecision[] };

export const ADDED_TITLE = "Added to the template";

/** "Generator diesel" for the row where the block title already says "from production runs". */
export function shortSource(source: string): string {
  return sourceLabel(source).replace(/ from production runs$/, "");
}

function sourcesTitle(sources: readonly string[]): string {
  if (sources.length > 0 && sources.every((source) => source.startsWith("run-") && source.endsWith("-diesel"))) return "Diesel from production runs";
  return sources.map(sourceLabel).join(" and ");
}

export function checkGroups(plan: RemovalTemplateSetupPlan): CheckGroup[] {
  const groups: CheckGroup[] = [];
  for (const decision of plan.decisions) {
    if (decision.kind === "vehicles") groups.push({ kind: "vehicles", key: decision.id, title: sourceLabel(DELIVERY_TRANSPORT_SOURCE), decision });
    if (decision.kind === "clash") groups.push({ kind: "clash", key: decision.id, title: sourceLabel(decision.id.replace("clash:", "")), decision });
  }
  const bySources = new Map<string, Extract<CheckGroup, { kind: "sources" }>>();
  for (const decision of plan.decisions.filter((candidate) => candidate.kind === "source")) {
    const sources = decision.options.flatMap((option) => optionSource(option) ?? []).sort();
    const key = `sources:${sources.join("+")}`;
    const group = bySources.get(key) ?? { kind: "sources" as const, key, title: sourcesTitle(sources), sources, decisions: [] };
    group.decisions.push(decision);
    bySources.set(key, group);
  }
  groups.push(...bySources.values());
  const added = plan.decisions.filter((candidate) => candidate.kind === "added");
  if (added.length > 0) groups.push({ kind: "added", key: "added", title: ADDED_TITLE, decisions: added });
  return groups;
}

/** A component built on the old `transport` blueprint (separate distance and mass inputs) cannot carry delivery legs. */
export const needsMassDistance = (line: SetupComponent): boolean => line.component.blueprintKey === TRANSPORT_BLUEPRINT_KEY;

export const MASS_DISTANCE_WARNING = "This component needs Mass-distance in Isometric before a Removal can be sent.";

/** Joined "A, B and C". */
export function joinWords(words: readonly string[]): string {
  return words.length <= 1 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}
