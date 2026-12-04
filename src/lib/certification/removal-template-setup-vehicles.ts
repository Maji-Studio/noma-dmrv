import { catalogCandidates } from "@/lib/isometric/template-observations/catalog-sources";
import type { TemplateComponent } from "@/lib/isometric/template-observations/types";

/** Words and ids of the vehicle rows in the Check step. */
export const DELIVERY_TRANSPORT_SOURCE = "delivery-transport";
export const NO_COMPONENT_LABEL = "No component";
export const DELIVERY_HINT = "Each delivery's transport legs fill the component its vehicle type points to.";
export const NO_COMPONENT_HINT = "No component is set for this vehicle type, so Removals with its deliveries wait until it is mapped.";

export const VEHICLE_DECISION_ID = "vehicles:delivery-transport";
export const VEHICLE_UNSET_OPTION_ID = "vehicle:unset";

export function vehicleRowId(type: string) {
  return `vehicle:${type}`;
}

export function isDeliveryTransportCandidate(component: TemplateComponent, groupKey: string) {
  return catalogCandidates(component, groupKey).includes(DELIVERY_TRANSPORT_SOURCE);
}
