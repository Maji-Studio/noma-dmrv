import { expect, it } from "vitest";
import { deliveryRepresentationSchema, representDelivery } from "./deliveries";

const id = "4d766880-6bb2-4dcb-ad62-e00c04bcbb4b";
const at = "2026-10-08T12:00:00.000Z";
const line = { id, position: 0, orderId: id, storageLocationId: id, deliveredWetMassKg: 1234.567, moisturePercent: 12.345678, massDryKg: 1000.123 };
const row = { id, code: "DL-1", version: 1, facilityId: id, customerLocationId: id, lines: [line], deliveryDate: "2026-10-08T15:00:00+03:00", driverId: null, vehicleId: null,
  distanceKmOverride: null, distanceSource: null, distanceNote: null,
  archivedAt: null, createdAt: new Date(at), updatedAt: at };

it("publishes stored delivery fields with UTC instants and no joined or internal fields", () => {
  const data = representDelivery(Object.assign({}, row, { savedProducts: [BigInt(1)], driverName: "hidden", evidenceCount: 3 }));
  expect(data).toEqual({ id, code: "DL-1", version: 1, facilityId: id, customerLocationId: id, lines: [line], deliveredAt: at,
    driverId: null, vehicleId: null, distanceKmOverride: null, distanceSource: null, distanceNote: null,
    destinationCustomerLocationId: id, archivedAt: null, createdAt: at, updatedAt: at });
  expect(Object.keys(data).sort()).toEqual(Object.keys(deliveryRepresentationSchema.shape).sort());
  expect(deliveryRepresentationSchema.safeParse({ ...data, destinationCustomerLocationId: null }).success).toBe(false);
});

it("preserves nullable stored masses and the stored distance precision", () => {
  const data = representDelivery({ ...row, lines: [{ ...line, moisturePercent: null, massDryKg: null }],
    distanceKmOverride: 123.45679, distanceSource: "document" as const, distanceNote: "Route evidence",
    driverId: id, vehicleId: id, archivedAt: new Date(at) });
  expect(data).toMatchObject({ lines: [{ moisturePercent: null, massDryKg: null }],
    distanceKmOverride: 123.45679, destinationCustomerLocationId: id, archivedAt: at });
  expect(deliveryRepresentationSchema.shape.lines.element.shape.moisturePercent.description).toContain("6 decimal places");
  expect(deliveryRepresentationSchema.shape.lines.element.shape.massDryKg.description).toContain("3 decimal places");
});

it("requires delivered wet mass", () => {
  expect(deliveryRepresentationSchema.safeParse({ ...representDelivery(row), lines: [{ ...line, deliveredWetMassKg: null }] }).success).toBe(false);
});
