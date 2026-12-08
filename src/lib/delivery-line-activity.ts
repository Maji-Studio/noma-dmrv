import type { ActivityChanges } from "@/db/schema/activity";

import { MOISTURE_FIELD_LABEL, WET_MASS_FIELD_LABEL } from "./mass-moisture";

export interface DeliveryLineActivity {
  orderCode: string;
  bin: string | null;
  deliveredWetMassKg: number;
  moisturePercent: number | null;
  sources: { layerId: string; code: string; moisturePercent: number }[];
  position: number;
}

export const deliveryLineActivityLabels = {
  bin: "Source bin",
  deliveredWetMassKg: WET_MASS_FIELD_LABEL,
  moisturePercent: MOISTURE_FIELD_LABEL,
  drawOrder: "Draw order",
  position: "Order position",
} as const;

export function deliveryLineChanges(before: DeliveryLineActivity[], after: DeliveryLineActivity[]): ActivityChanges {
  const changes: ActivityChanges = {};
  const oldLines = new Map(before.map(line => [line.orderCode, line]));
  const newLines = new Map(after.map(line => [line.orderCode, line]));
  for (const order of new Set([...oldLines.keys(), ...newLines.keys()])) {
    for (const field of Object.keys(deliveryLineActivityLabels) as (keyof typeof deliveryLineActivityLabels)[]) {
      if (field === "drawOrder") continue;
      const from = oldLines.get(order)?.[field] ?? null;
      const to = newLines.get(order)?.[field] ?? null;
      if (from !== to) changes[`line.${order}.${field}`] = { from, to };
    }
    const beforeSources = oldLines.get(order)?.sources ?? [];
    const afterSources = newLines.get(order)?.sources ?? [];
    const oldReadings = new Map(beforeSources.map(s => [s.layerId, s]));
    const newReadings = new Map(afterSources.map(s => [s.layerId, s]));
    for (const id of new Set([...oldReadings.keys(), ...newReadings.keys()])) {
      const previous = oldReadings.get(id);
      const next = newReadings.get(id);
      const from = previous?.moisturePercent ?? null;
      const to = next?.moisturePercent ?? null;
      if (from !== to) changes[`line.${order} · ${next?.code ?? previous!.code}.moisturePercent`] = { from, to };
    }
    const sharedBefore = beforeSources.filter(s => newReadings.has(s.layerId));
    const sharedAfter = afterSources.filter(s => oldReadings.has(s.layerId));
    if (sharedBefore.some((s, index) => s.layerId !== sharedAfter[index].layerId)) {
      changes[`line.${order}.drawOrder`] = { from: beforeSources.map(s => s.code).join(", "), to: afterSources.map(s => s.code).join(", ") };
    }
  }
  return changes;
}

export function deliveryLineActivityField(key: string) {
  if (!key.startsWith("line.")) return null;
  const separator = key.lastIndexOf(".");
  // Earlier delivery edits stored a single Sources value.
  if (key.slice(separator + 1) === "sources") return { field: "sources", label: `${key.slice("line.".length, separator)} · Sources` };
  const field = key.slice(separator + 1) as keyof typeof deliveryLineActivityLabels;
  if (!Object.hasOwn(deliveryLineActivityLabels, field)) return null;
  return { field, label: `${key.slice("line.".length, separator)} · ${deliveryLineActivityLabels[field]}` };
}
