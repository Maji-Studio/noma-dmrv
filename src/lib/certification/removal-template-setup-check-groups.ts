/**
 * How the Check step groups the choices noma cannot make, one block per thing
 * noma records: delivery lines by vehicle type, a figure several components
 * ask for, the sources that share a choice of components ("Diesel from
 * production runs"), and components added since the last setup. Pure, so the
 * step and its tests share it.
 */
import { openDecisions, optionSource, sourceLabel, type Answers } from "./removal-template-setup-copy";
import { DELIVERY_TRANSPORT_SOURCE } from "./removal-template-setup-vehicles";
import { TRANSPORT_BLUEPRINT_KEY } from "@/lib/isometric/emission-line-constants";
import { sourcesTakenElsewhere, type RemovalTemplateSetupPlan, type SetupComponent, type SetupDecision } from "./removal-template-setup-plan";
import { NO_COMPONENT_LABEL } from "./removal-template-setup-vehicles";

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

/**
 * Sources a block cannot offer because a component outside it already owns
 * them (a default, a decided line, another block's pick), with that
 * component's name. The block's own answers do not count, so reassigning
 * inside the block keeps working.
 */
export function ownedOutside(plan: RemovalTemplateSetupPlan, answers: Answers, block: readonly SetupDecision[]): Map<string, string> {
  const blockIds = new Set(block.map((decision) => decision.id));
  const rest = Object.fromEntries(Object.entries(answers).filter(([id]) => !blockIds.has(id)));
  const taken = sourcesTakenElsewhere(plan, rest, {}, block[0].id);
  const owners = new Map<string, string>();
  const note = (line: SetupComponent, source: string | undefined) => {
    if (source && taken.has(source as never) && !owners.has(source)) owners.set(source, line.component.displayName);
  };
  for (const line of plan.decided) note(line, line.contract?.automaticSource);
  for (const line of plan.defaults) note(line, line.proposal.assignments[line.component.id]?.automaticSource);
  for (const decision of plan.decisions) {
    if (blockIds.has(decision.id) || decision.kind === "vehicles") continue;
    const chosen = decision.options.find((option) => option.id === rest[decision.id]);
    for (const line of decision.components) note(line, chosen?.assignments[line.component.id]?.automaticSource);
  }
  for (const source of taken) if (!owners.has(source)) owners.set(source, "Another component");
  return owners;
}

/** A "No component" pick in a source block; it is stored as the components' manual entry once every row is set. */
export const NO_SOURCE_COMPONENT = "none";

/**
 * A source block keeps one pick per row in the flow's answers, under ids that
 * are never decision ids, so the red rows and the notice read the same picks.
 * `answersForServer` drops them before anything is sent.
 */
const PICK_PREFIX = "pick:";
export const pickKey = (source: string): string => `${PICK_PREFIX}${source}`;
export function answersForServer(answers: Answers): Answers {
  return Object.fromEntries(Object.entries(answers).filter(([id]) => !id.startsWith(PICK_PREFIX)));
}

/**
 * The rows a source block shows as pickable (the sources no outside component
 * owns) and the pick on each. A row with no stored pick reads back from the
 * decisions' answers; an empty value is a row nobody has answered.
 */
export function sourcePicks(plan: RemovalTemplateSetupPlan, answers: Answers, sources: readonly string[], decisions: readonly SetupDecision[]): { free: string[]; picks: Record<string, string | undefined> } {
  const owners = ownedOutside(plan, answers, decisions);
  const free = sources.filter((source) => !owners.has(source));
  const answered = decisions.every((decision) => answers[decision.id]);
  const picks = Object.fromEntries(free.map((source) => {
    const stored = answers[pickKey(source)];
    const read = decisions.find((decision) => answers[decision.id] === source)?.id ?? (answered ? NO_SOURCE_COMPONENT : undefined);
    return [source, (Object.hasOwn(answers, pickKey(source)) ? stored : read) || undefined];
  }));
  return { free, picks };
}

/** The rows of a source block nobody has answered: the red rows and the notice read this one list. */
export const blankSources = (free: readonly string[], picks: Record<string, string | undefined>): string[] => free.filter((source) => !picks[source]);

/**
 * What still blocks Set template. A source block is complete only when every
 * free row has a component or "No component", so its decisions stay
 * outstanding until then, even when one of them is already answered.
 */
export function outstandingDecisions(plan: RemovalTemplateSetupPlan, answers: Answers): SetupDecision[] {
  const open = new Set(openDecisions(plan, answers).map((decision) => decision.id));
  for (const group of checkGroups(plan)) {
    if (group.kind !== "sources") continue;
    const { free, picks } = sourcePicks(plan, answers, group.sources, group.decisions);
    if (blankSources(free, picks).length > 0) for (const decision of group.decisions) open.add(decision.id);
  }
  return plan.decisions.filter((decision) => open.has(decision.id));
}

/** The notice under Set template, worded from the rows that show a field error: their labels, not the old per-component questions. */
export function unansweredNotice(plan: RemovalTemplateSetupPlan, answers: Answers): string {
  const open = new Set(outstandingDecisions(plan, answers).map((decision) => decision.id));
  const lines: string[] = [];
  for (const group of checkGroups(plan)) {
    if (group.kind === "clash" && open.has(group.decision.id)) lines.push(`Pick a component for ${group.title}.`);
    if (group.kind === "sources" && group.decisions.some((decision) => open.has(decision.id))) {
      const { free, picks } = sourcePicks(plan, answers, group.sources, group.decisions);
      const blank = blankSources(free, picks);
      if (blank.length > 0) lines.push(`Pick a component or ${NO_COMPONENT_LABEL} for ${joinWords(blank.map(shortSource))}.`);
    }
    if (group.kind === "added") {
      const names = group.decisions.filter((decision) => open.has(decision.id)).map((decision) => decision.components[0].component.displayName);
      if (names.length > 0) lines.push(`Pick what fills ${joinWords(names)}.`);
    }
  }
  return lines.join(" ");
}

/**
 * How many controls the Check step first shows unanswered: each free source
 * row, each clash and each added-component selector. Vehicle rows are not
 * counted (a vehicle type may stay on "No component"). The template card reads this.
 */
export function initialControlCount(plan: RemovalTemplateSetupPlan): number {
  const open = new Set(openDecisions(plan, {}).map((decision) => decision.id));
  let count = 0;
  for (const group of checkGroups(plan)) {
    if (group.kind === "clash" && open.has(group.decision.id)) count += 1;
    if (group.kind === "added") count += group.decisions.filter((decision) => open.has(decision.id)).length;
    if (group.kind === "sources") {
      const { free, picks } = sourcePicks(plan, {}, group.sources, group.decisions);
      count += blankSources(free, picks).length;
    }
  }
  return count;
}

/** Vehicle types that start without a component. They may stay that way, so they are not "to decide", but the template card names them. */
export function unmappedVehicleCount(plan: RemovalTemplateSetupPlan): number {
  return plan.decisions.reduce((total, decision) => total + (decision.vehicleRows ?? [])
    .filter((row) => row.currentComponentId === undefined || row.currentComponentId === row.unsetOptionId).length, 0);
}
