/**
 * The fixed CO₂e factor of each component of a stored Removal template
 * observation, for Settings → Removal templates (#1722). Read only: the
 * factor is set on the Isometric template, and noma has no factor form.
 */
import { deriveCo2eFactor, type Co2eFactor } from "@/lib/isometric/template-observations/factor-emission";
import type { TemplateDefinition, TemplateEnrichment } from "@/lib/isometric/template-observations/types";

export interface TemplateFactorGroup {
  key: string;
  name: string;
  components: { id: string; name: string; factor: Co2eFactor | null }[];
}

type Ordered = { templateOrder?: { groupPosition: number; position: number } };

/** Groups in the template's own order, as the Emissions tab lists them (the stored definition is normalised). */
export function removalTemplateFactors(observation: { definition: TemplateDefinition; enrichment: TemplateEnrichment; lineSources?: Record<string, Ordered> }): TemplateFactorGroup[] {
  const position = (componentId: string) => observation.lineSources?.[componentId]?.templateOrder?.groupPosition ?? Number.MAX_SAFE_INTEGER;
  const groupPosition = (group: TemplateDefinition["groups"][number]) => Math.min(...group.components.map((component) => position(component.id)));
  return [...observation.definition.groups]
    .filter((group) => group.components.length > 0)
    .sort((a, b) => groupPosition(a) - groupPosition(b))
    .map((group) => ({
      key: group.key,
      name: group.displayName,
      components: group.components.map((component) => ({
        id: component.id,
        name: component.displayName,
        factor: deriveCo2eFactor(component, observation.enrichment),
      })),
    }));
}
