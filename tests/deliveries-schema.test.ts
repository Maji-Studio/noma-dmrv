import { describe, expect, it } from "vitest";
import {
  createDeliverySchema,
  updateDeliverySchema,
} from "@/schemas/deliveries";

const UUID_A = "00000000-0000-4000-8000-000000000001";
const UUID_B = "00000000-0000-4000-8000-000000000002";
const line = { orderId: UUID_A, storageLocationId: UUID_B, deliveredWetMassKg: 1, moisturePercent: 20 };
const POSTING_FIELDS = {
  vehicleId: UUID_A,
  customerLocationId: UUID_A,
  lines: [line],
  idempotencyKey: "delivery-request",
  basisFingerprint: "delivery-preview",
};

describe("delivery moisture precision", () => {
  it.each([-1, 100, 101])(
    "rejects out-of-range moisture at the create boundary (%s)",
    (moistureContentPercent) => {
      const result = createDeliverySchema.safeParse({
        ...POSTING_FIELDS,
        code: "DEL-001",
        facilityId: UUID_B,
        deliveryDate: new Date("2026-07-26T00:00:00Z"),
        lines: [{ ...line, moisturePercent: moistureContentPercent }],
      });

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ path: ["lines", 0, "moisturePercent"] }),
          ]),
        );
      }
    },
  );

  it.each([-1, 100, 101])(
    "rejects out-of-range moisture at the update boundary (%s)",
    (moistureContentPercent) => {
      const result = updateDeliverySchema.safeParse({ expectedVersion: 1,
        vehicleId: UUID_A, deliveryId: UUID_A,
        lines: [{ ...line, moisturePercent: moistureContentPercent }],
      });

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ path: ["lines", 0, "moisturePercent"] }),
          ]),
        );
      }
    },
  );
});

describe("delivery wet mass", () => {
  const createBase = {
    ...POSTING_FIELDS,
    code: "DEL-001",
    facilityId: UUID_B,
    deliveryDate: new Date("2026-07-26T00:00:00Z"),
  };

  it("rejects zero at the create and update server boundaries", () => {
    expect(
      createDeliverySchema.safeParse({
        ...createBase,
        lines: [{ ...line, deliveredWetMassKg: 0 }],
      }).success,
    ).toBe(false);
    expect(
      updateDeliverySchema.safeParse({ expectedVersion: 1,
        vehicleId: UUID_A, deliveryId: UUID_A,
        lines: [{ ...line, deliveredWetMassKg: 0 }],
      }).success,
    ).toBe(false);
  });

  it("rejects an upcoming delivery even when its observations are complete", () => {
    const result = createDeliverySchema.safeParse({ ...createBase, status: "upcoming" });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ path: ["status"] }),
        ]),
      );
    }
  });

  it("requires the measured wet mass even when status is omitted", () => {
    const result = createDeliverySchema.safeParse({ ...createBase, lines: [{ ...line, deliveredWetMassKg: undefined }] });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ path: ["lines", 0, "deliveredWetMassKg"] }),
        ]),
      );
    }
  });

  it.each(["vehicleId", "storageLocationId", "idempotencyKey", "basisFingerprint"] as const)("requires %s at the posting boundary", (field) => {
    const result = createDeliverySchema.safeParse({ ...createBase, ...(field === "storageLocationId" ? { lines: [{ ...line, storageLocationId: undefined }] } : { [field]: undefined }) });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ path: field === "storageLocationId" || field === "basisFingerprint" ? ["lines", 0, field] : [field] }),
        ]),
      );
    }
  });

  it("rejects an upcoming status in a partial update", () => {
    const result = updateDeliverySchema.safeParse({ expectedVersion: 1, vehicleId: UUID_A, deliveryId: UUID_A, status: "upcoming" });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ path: ["status"] }),
        ]),
      );
    }
  });

  it("requires a positive wet mass when a delivery is delivered", () => {
    for (const deliveredWetMassKg of [undefined, null, 0]) {
      expect(
        createDeliverySchema.safeParse({
          ...createBase,
          status: "delivered",
          lines: [{ ...line, deliveredWetMassKg: deliveredWetMassKg }],
        }).success,
      ).toBe(false);
    }

    expect(
      createDeliverySchema.safeParse({
        ...createBase,
        status: "delivered",
        lines: [line],
      }).success,
    ).toBe(true);
  });

  it("allows a metadata-only update and refuses a null wet mass on a supplied line", () => {
    expect(
      updateDeliverySchema.safeParse({ expectedVersion: 1,
        vehicleId: UUID_A, deliveryId: UUID_A,
        status: "delivered",
      }).success,
    ).toBe(true);
    expect(
      updateDeliverySchema.safeParse({ expectedVersion: 1,
        vehicleId: UUID_A, deliveryId: UUID_A,
        status: "delivered",
        lines: [{ ...line, deliveredWetMassKg: null }],
      }).success,
    ).toBe(false);
  });
});

describe("delivery action instant and distance contract", () => {
  it.each(["2026-10-14", "2026-10-14T12:00:00", 0, null])("refuses ambiguous instant %s", deliveryDate => {
    expect(updateDeliverySchema.safeParse({ vehicleId: UUID_A, deliveryId: UUID_A, expectedVersion: 1, deliveryDate }).success).toBe(false);
  });
  it("decodes explicit offsets to native Date", () => {
    expect(updateDeliverySchema.parse({ vehicleId: UUID_A, deliveryId: UUID_A, expectedVersion: 1, deliveryDate: "2026-10-14T12:00:00+02:00" }).deliveryDate).toEqual(new Date("2026-10-14T10:00:00Z"));
  });
  it("refuses zero distance and sub-gram mass on partial updates", () => {
    expect(updateDeliverySchema.safeParse({ vehicleId: UUID_A, deliveryId: UUID_A, expectedVersion: 1, distanceKmOverride: 0 }).success).toBe(false);
    expect(updateDeliverySchema.safeParse({ vehicleId: UUID_A, deliveryId: UUID_A, expectedVersion: 1, lines: [{ ...line, deliveredWetMassKg: 5e-324 }] }).success).toBe(false);
  });
});

it("shows required delivery date copy when the date is cleared", () => {
  const result = createDeliverySchema.safeParse({ ...POSTING_FIELDS, facilityId: UUID_B,
    deliveryDate: "" });
  expect(result.success).toBe(false);
  if (!result.success) expect(result.error.issues).toContainEqual(expect.objectContaining({ path: ["deliveryDate"], message: "Delivery date is required" }));
});
