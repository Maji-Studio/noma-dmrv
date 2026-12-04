import { effectiveContract } from "@/lib/isometric/template-observations/line-sources";
import type { TransportLegsByCategory } from "@/lib/isometric/utils/aggregation";
import type { RemovalSubmissionContext } from "./certify-context-types";
import { tripsForComponent } from "./delivery-component-figures";
import type { LedgerCategoryKey } from "./evidence-ledger/types";

export const TRANSPORT_LEDGER_INPUT_KEY = "mass_distance";

export interface TransportLedgerLine {
  component: { id: string; name: string };
  category: LedgerCategoryKey;
  groupKey: string;
  legs: TransportLegsByCategory;
}

export function transportLedgerLines(ctx: Pick<RemovalSubmissionContext, "removalTemplate" | "lineSources" | "transportLegs">): TransportLedgerLine[] {
  const lines: TransportLedgerLine[] = [];
  for (const group of ctx.removalTemplate?.groups ?? []) {
    for (const component of group.components) {
      const stored = ctx.lineSources[component.id];
      if (!stored || !component.inputs.some(input => input.type === "monitored" && input.input_key === TRANSPORT_LEDGER_INPUT_KEY)) continue;
      const contract = effectiveContract(stored);
      let category: LedgerCategoryKey;
      if (contract.automaticSource === "delivery-transport" || contract.vehicleMappingEntry) category = "biochar";
      else if (contract.automaticSource === "feedstock-transport") category = "feedstock";
      else if (contract.automaticSource === "sample-transport") category = "sample";
      else continue;

      const legs: TransportLegsByCategory = { feedstock: [], biochar: [], sample: [] };
      if (category === "biochar") legs.biochar = tripsForComponent(component.id, contract, ctx.transportLegs.biochar);
      else legs[category] = ctx.transportLegs[category];
      if (legs[category].length) lines.push({
        component: { id: component.id, name: component.display_name }, groupKey: group.key, category, legs,
      });
    }
  }
  return lines.sort((a, b) => a.component.id.localeCompare(b.component.id));
}
