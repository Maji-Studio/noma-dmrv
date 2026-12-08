import type { ActivityChanges } from "@/db/schema/activity";

export interface DeliveryLineActivity {
  orderCode: string;
  bin: string | null;
  deliveredWetMassKg: number;
  moisturePercent: number | null;
  sources: string | null;
  position: number;
}

export const deliveryLineActivityLabels = {
  bin: "Source bin",
  deliveredWetMassKg: "Wet mass",
  moisturePercent: "Moisture",
  sources: "Sources",
  position: "Order position",
} as const;

export function deliveryLineChanges(before: DeliveryLineActivity[], after: DeliveryLineActivity[]): ActivityChanges {
  const changes: ActivityChanges = {};
  const oldLines = new Map(before.map(line => [line.orderCode, line]));
  const newLines = new Map(after.map(line => [line.orderCode, line]));
  for (const order of new Set([...oldLines.keys(), ...newLines.keys()])) {
    for (const field of Object.keys(deliveryLineActivityLabels) as (keyof typeof deliveryLineActivityLabels)[]) {
      const from = oldLines.get(order)?.[field] ?? null;
      const to = newLines.get(order)?.[field] ?? null;
      if (from !== to) changes[`line.${order}.${field}`] = { from, to };
    }
  }
  return changes;
}

export function deliveryLineActivityField(key: string) {
  if (!key.startsWith("line.")) return null;
  const separator = key.lastIndexOf(".");
  const field = key.slice(separator + 1) as keyof typeof deliveryLineActivityLabels;
  if (!Object.hasOwn(deliveryLineActivityLabels, field)) return null;
  return { field, label: `${key.slice("line.".length, separator)} · ${deliveryLineActivityLabels[field]}` };
}
