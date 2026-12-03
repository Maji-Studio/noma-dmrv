import type { FleetKind } from "@/lib/fleet/messages";

export const fleetKeys = {
  all: ["fleet"] as const,
  kind: (kind: FleetKind) => [...fleetKeys.all, kind] as const,
  list: (kind: FleetKind) => [...fleetKeys.kind(kind), "list"] as const,
  detail: (kind: FleetKind, id: string) => [...fleetKeys.kind(kind), "detail", id] as const,
};
