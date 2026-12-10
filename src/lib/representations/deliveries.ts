import { z } from "zod";
import { distanceSources } from "@/schemas/distance-source";
import { lookupFields, lookupInstants, lookupVersion, type LookupRepresentationInput } from "./lookup-fields";

export const deliveryRepresentationSchema = z.object({
  ...lookupFields,
  version: lookupVersion,
  facilityId: z.uuid().describe("Owning facility identifier, UUID."),
  customerLocationId: z.uuid().describe("Destination customer location identifier, UUID."),
  deliveredAt: z.iso.datetime().describe("Delivery event instant in UTC, RFC 3339."),
  lines: z.array(z.object({
    id: z.uuid().describe("Delivery line identifier, UUID."),
    position: z.number().int().nonnegative().describe("Zero-based position on the delivery."),
    orderId: z.uuid().describe("Delivered order identifier, UUID."),
    storageLocationId: z.uuid().describe("Source product bin identifier, UUID."),
    deliveredWetMassKg: z.number().describe("Wet product kilograms delivered on this line."),
    moisturePercent: z.number().nullable().describe("Water as percent of the line's wet mass, up to 6 decimal places, or null when unavailable."),
    massDryKg: z.number().nullable().describe("Derived dry biochar kilograms on this line, to 3 decimal places, or null when unavailable."),
  })).describe("Orders carried on the delivery, sorted by position."),
  driverId: z.uuid().nullable().describe("Driver identifier, UUID, or null when unspecified."),
  vehicleId: z.uuid().nullable().describe("Vehicle identifier, UUID, or null when unspecified."),
  distanceKmOverride: z.number().nullable().describe("One-way distance override in kilometres. Null uses the destination distance. Stored as 32-bit floating-point real, about 6 significant decimal digits."),
  distanceSource: z.literal([...distanceSources, null]).describe("Distance provenance, or null when unspecified. Documentary evidence may be stored without an override."),
  distanceNote: z.string().nullable().describe("Distance evidence note, or null when unspecified."),
  destinationCustomerLocationId: z.uuid().describe("Destination customer location identifier, UUID."),
}).omit({ name: true });
export type DeliveryRepresentation = z.infer<typeof deliveryRepresentationSchema>;
export type DeliveryRepresentationInput = LookupRepresentationInput<Omit<DeliveryRepresentation,
  "deliveredAt" | "destinationCustomerLocationId">> & { deliveryDate: Date | string };

export function representDelivery(row: DeliveryRepresentationInput): DeliveryRepresentation {
  return deliveryRepresentationSchema.parse({ ...row, ...lookupInstants(row),
    deliveredAt: new Date(row.deliveryDate).toISOString(), destinationCustomerLocationId: row.customerLocationId });
}
