import { VEHICLE_DECISION_ID } from "@/lib/certification/removal-template-setup-vehicles";
import { applyRemovalTemplateSetup, loadRemovalTemplateSetup } from "@/fn/certification/removal-template-setup";
import { decisionQuestion, openDecisions, startState } from "@/lib/certification/removal-template-setup-copy";
import type { SetupComponent, SetupDecision } from "@/lib/certification/removal-template-setup-plan";
import { catalogSourceForRole } from "@/lib/isometric/template-observations/catalog-sources";
import { applyRemovalTemplateSetupSchema, loadRemovalTemplateSetupSchema } from "@/schemas/removal-template-setup";
import { SeedError, unwrap, type SeedCounts } from "./actions";
import { DEMO_REMOVAL_TEMPLATE_ID } from "./constants";

const STEP = "set up Removal template";

function sourceFor({ component, groupKey }: SetupComponent) {
  const monitored = component.inputs.filter((input) => input.type === "monitored");
  if (monitored.length !== 1) return undefined;
  return catalogSourceForRole(component.blueprintKey, monitored[0].key, groupKey, component.displayName);
}

function seedAnswer(decision: SetupDecision) {
  if (decision.id === VEHICLE_DECISION_ID) return undefined;
  if (decision.options.length === 1) return decision.options[0];
  // For components with no UI default, accept only a unique catalog-backed choice.
  const matching = decision.options.filter((option) => decision.components.every((line) => {
    const source = sourceFor(line);
    return source && option.assignments[line.component.id]?.automaticSource === source;
  }));
  return matching.length === 1 ? matching[0] : undefined;
}

export async function seedRemovalTemplate(facilityId: string, counts: SeedCounts) {
  const setup = await unwrap("load Removal template setup", loadRemovalTemplateSetup(loadRemovalTemplateSetupSchema.parse(facilityId)));
  const demoTemplate = setup.fitting.find((candidate) => candidate.id === DEMO_REMOVAL_TEMPLATE_ID && !candidate.blockedReason);
  const { templateId } = startState({ fitting: setup.fitting, templateId: setup.removalTemplateId ?? demoTemplate?.id ?? null, step: null });
  const template = setup.fitting.find((candidate) => candidate.id === templateId);
  if (!template) {
    const reasons = [...setup.fitting.flatMap((candidate) => candidate.blockedReason ?? []), ...setup.notFitting.map((candidate) => candidate.reason)];
    throw new SeedError(`${STEP}: ${reasons.length ? [...new Set(reasons)].join(" ") : "Choose a compatible Removal template in Certification Settings."}`);
  }
  const answers = Object.fromEntries(template.plan.decisions.flatMap((decision) => {
    const answer = seedAnswer(decision);
    return answer ? [[decision.id, answer.id]] : [];
  }));
  const open = openDecisions(template.plan, answers);
  if (open.length) throw new SeedError(`${STEP}: ${open.map(decisionQuestion).join(" ")}`);
  await unwrap(STEP, applyRemovalTemplateSetup(applyRemovalTemplateSetupSchema.parse({
    facilityId, removalTemplateId: template.id,
    fingerprints: { semanticFingerprint: template.semanticFingerprint, fullFingerprint: template.fullFingerprint },
    planFingerprint: template.planFingerprint, answers, overrides: {}, batchVersions: setup.batchVersions,
  })));
  counts.add("Removal template setups");
}
