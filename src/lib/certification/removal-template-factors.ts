/**
 * The fixed CO₂e factor of each component of a stored Removal template
 * observation, for Settings → Removal templates (#1722). Read only: the
 * factor is set on the Isometric template, and noma has no factor form.
 */
import { deriveCo2eFactor, readCo2eFactor, type Co2eFactorRead } from "@/lib/isometric/template-observations/factor-emission";
import type { TemplateDefinition, TemplateEnrichment } from "@/lib/isometric/template-observations/types";

export interface TemplateFactorGroup {
  key: string;
  name: string;
  components: ({ id: string; name: string; /** Set when a fixed factor shows but the preview cannot use it: "severalInputs" when the component has more than one monitored input, otherwise "unusable". */ notUsedInPreview?: "severalInputs" | "unusable" } & Co2eFactorRead)[];
}

type Ordered = { templateOrder?: { groupPosition: number; position: number } };

/** Groups and components in the template's own order, as on the Emissions tab. */
export function removalTemplateFactors(observation: { definition: TemplateDefinition; enrichment: TemplateEnrichment; lineSources?: Record<string, Ordered> }): TemplateFactorGroup[] {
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
          const severalInputs = component.inputs.filter((input) => input.type === "monitored").length !== 1;
          return {
            id: component.id,
            name: component.displayName,
            ...read,
            ...(!factor && read.factor ? { notUsedInPreview: severalInputs ? "severalInputs" as const : "unusable" as const } : {}),
          };
        }),
    }));
}
