import { beforeAll, describe, expect, it } from "vitest";
import enrichmentFixture from "../../../tests/fixtures/isometric/sandbox-enrichment-2026-10-15.json";
import templateFixture from "../../../tests/fixtures/isometric/sandbox-template-2026-10-15.json";
import type { IsometricClient } from "../isometric/client";
import type { IsometricComponentBlueprint } from "../isometric/projects";
import type { Datapoint } from "../isometric/submissions";
import { loadTemplateEnrichment } from "../isometric/template-observations/load-enrichment";
import { normalizeTemplateDefinition } from "../isometric/template-observations/normalize";
import type { GhgEntryTemplate, TemplateEnrichment } from "../isometric/template-observations/types";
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
});
