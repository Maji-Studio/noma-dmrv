import { lookupInputMapping } from "@/lib/isometric/datapoint-mapping";
import type { LineContract } from "@/lib/isometric/template-observations/line-sources";

// Allocation checks template eligibility; submission checks only inputs on components it sends.
export function inputCountsDeliveryTransport(
  type: "monitored" | "fixed", groupKey: string, blueprintKey: string, inputKey: string, contract?: LineContract,
): boolean {
  return type === "monitored" &&
    lookupInputMapping(groupKey, blueprintKey, inputKey, contract)?.source === "biocharTransportMassDistanceTonneKm";
}
