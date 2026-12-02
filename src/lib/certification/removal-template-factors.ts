/**
 * The fixed CO₂e factor of each component of a stored Removal template
 * observation, for Settings → Removal templates (#1722). Read only: the
 * factor is set on the Isometric template, and noma has no factor form.
 */
import { deriveCo2eFactor, readCo2eFactor, type Co2eFactorRead } from "@/lib/isometric/template-observations/factor-emission";
import { effectiveContract, type LineContract } from "@/lib/isometric/template-observations/line-sources";
import type { TemplateDefinition, TemplateEnrichment } from "@/lib/isometric/template-observations/types";
import { activityUsesUnappliedMass } from "./emission-co2e-preview";

type UnusedFactorReason = "appliedShare" | "severalInputs" | "unusable";

export interface TemplateFactorGroup {
  key: string;
  name: string;
  components: ({ id: string; name: string; notUsedInPreview?: UnusedFactorReason } & Co2eFactorRead)[];
}

type FactorLineSource = LineContract | Pick<LineContract, "templateOrder">;

/** Groups and components in the template's own order, as on the Emissions tab. */
export function removalTemplateFactors(observation: { definition: TemplateDefinition; enrichment: TemplateEnrichment; lineSources?: Record<string, FactorLineSource> }): TemplateFactorGroup[] {
  const templateOrder = (componentId: string) => observation.lineSources?.[componentId]?.templateOrder;
  const groupPosition = (group: TemplateDefinition["groups"][number]) => Math.min(
    ...group.components.map((component) => templateOrder(component.id)?.groupPosition ?? Number.MAX_SAFE_INTEGER),
  );
  return [...observation.definition.groups]
    .filter((group) => group.components.length > 0)
    .sort((a, b) => groupPosition(a) - groupPosition(b))
    .map((group) => ({
      key: group.key,
      name: group.displayName,
      components: group.components
        .map((component, index) => ({ component, position: templateOrder(component.id)?.position ?? index }))
        .sort((a, b) => a.position - b.position)
        .map(({ component }) => {
          const factor = deriveCo2eFactor(component, observation.enrichment);
          const read = factor ? { factor } : readCo2eFactor(component, observation.enrichment);
          let notUsedInPreview: UnusedFactorReason | undefined;
          if (read.factor) {
            const source = observation.lineSources?.[component.id];
            const contract = source && "origin" in source ? effectiveContract(source) : undefined;
            if (activityUsesUnappliedMass({ contract })) notUsedInPreview = "appliedShare";
            else if (!factor) {
              const severalInputs = component.inputs.filter((input) => input.type === "monitored").length > 1;
              notUsedInPreview = severalInputs ? "severalInputs" : "unusable";
            }
          }
          return {
            id: component.id,
            name: component.displayName,
            ...read,
            ...(notUsedInPreview ? { notUsedInPreview } : {}),
          };
        }),
    }));
}
