import { describe, expect, it } from "vitest";
import { DELIVERY_CODE_MAX_LENGTH, DELIVERY_DISTANCE_MESSAGE, DELIVERY_DISTANCE_NOTE_MAX_LENGTH, updateDeliveryApiInput } from "./delivery-input";
import {
  createDeliverySchema,
  deliveryOperationInput,
  deliveryFormLines,
  deliveryFormSchema,
  updateDeliverySchema,
  resolveDeliveryDistanceSource,
} from "./deliveries";

const ORDER_ID = "00000000-0000-4000-8000-000000000001";

it("keeps app and API delivery code and distance note limits aligned", () => {
  const input = { vehicleId: ORDER_ID, deliveryId: ORDER_ID, expectedVersion: 1 };
  for (const schema of [updateDeliverySchema, updateDeliveryApiInput]) {
    expect(schema.safeParse({ ...(schema === updateDeliverySchema ? input : { vehicleId: ORDER_ID, expectedVersion: 1 }), code: "A".repeat(DELIVERY_CODE_MAX_LENGTH), distanceNote: "a".repeat(DELIVERY_DISTANCE_NOTE_MAX_LENGTH) }).success).toBe(true);
    for (const changes of [{ code: "A".repeat(DELIVERY_CODE_MAX_LENGTH + 1) }, { code: "lowercase" }, { distanceNote: "a".repeat(DELIVERY_DISTANCE_NOTE_MAX_LENGTH + 1) }]) {
      expect(schema.safeParse({ ...(schema === updateDeliverySchema ? input : { vehicleId: ORDER_ID, expectedVersion: 1 }), ...changes }).success).toBe(false);
    }
  }
});

describe("resolveDeliveryDistanceSource", () => {
  it("persists trip-specific Document provenance without a distance override", () => {
    expect(resolveDeliveryDistanceSource(null, "document")).toBe("document");
  });

  it("preserves the null-override invariant for non-documentary sources", () => {
    expect(resolveDeliveryDistanceSource(null, "manual")).toBeNull();
    expect(resolveDeliveryDistanceSource(null, "map_estimate")).toBeNull();
  });

  it("defaults a typed override without provenance to Manual", () => {
    expect(resolveDeliveryDistanceSource(25, undefined)).toBe("manual");
  });
});

describe("delivery range validation copy", () => {
  const baseDelivery = { vehicleId: ORDER_ID, idempotencyKey: "delivery-request", basisFingerprint: "delivery-preview", deliveryDate: new Date("2026-07-31"), customerLocationId: ORDER_ID, lines: [{ orderId: ORDER_ID, storageLocationId: ORDER_ID, deliveredWetMassKg: 1, moisturePercent: 20 }] };

  it("requires the independently measured product moisture", () => {
    const result = deliveryFormSchema.safeParse({
      ...baseDelivery,
      lines: [{ ...baseDelivery.lines[0], moisturePercent: undefined }],
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(
      result.error.issues.find(
        (issue) => issue.path.join(".") === "lines.0.moisturePercent",
      )?.message,
    ).toBe("Biochar product moisture is required");
  });

  it.each([
    ["deliveredWetMassKg", -1, "Delivered wet mass must be greater than 0"],
    ["distanceKmOverride", -1, DELIVERY_DISTANCE_MESSAGE],
    ["distanceKmOverride", 0, DELIVERY_DISTANCE_MESSAGE],
    [
      "moisturePercent",
      -1,
      "Moisture content must be 0% or more",
    ],
    [
      "moisturePercent",
      101,
      "Moisture must be below 100%",
    ],
  ] as const)("describes the %s range naturally", (field, value, message) => {
    const result = deliveryFormSchema.safeParse({
      ...baseDelivery,
      ...(field === "distanceKmOverride" ? { [field]: value } : { lines: [{ ...baseDelivery.lines[0], [field]: value }] }),
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(
      result.error.issues.find((issue) => issue.path.join(".") === (field === "distanceKmOverride" ? field : `lines.0.${field}`))?.message,
    ).toBe(message);
  });

  it("accepts a completed truck observation and defaults its status to delivered", () => {
    const result = deliveryFormSchema.parse(baseDelivery);
    expect(result.status).toBe("delivered");
  });

  it("rejects an upcoming delivery even with complete truck observations", () => {
    const result = deliveryFormSchema.safeParse({ ...baseDelivery, status: "upcoming" });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ path: ["status"] }),
        ]),
      );
    }
  });

  it("rejects 100% moisture because positive dry stock cannot be allocated", () => {
    const result = deliveryFormSchema.safeParse({ ...baseDelivery, lines: [{ ...baseDelivery.lines[0], moisturePercent: 100 }] });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ path: ["lines", 0, "moisturePercent"], message: "Moisture must be below 100%" }),
        ]),
      );
    }
  });

  it("rejects zero delivered wet mass and an omitted observation", () => {
    const result = deliveryFormSchema.safeParse({
      ...baseDelivery,
      lines: [{ ...baseDelivery.lines[0], deliveredWetMassKg: 0 }],
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(
      result.error.issues.find(
        (issue) => issue.path.at(-1) === "deliveredWetMassKg",
      )?.message,
    ).toBe("Delivered wet mass must be greater than 0");
    expect(deliveryFormSchema.safeParse({ ...baseDelivery, lines: [{ ...baseDelivery.lines[0], deliveredWetMassKg: undefined }] }).success).toBe(false);
  });

  it("requires a positive wet mass when the form status is delivered", () => {
    const result = deliveryFormSchema.safeParse({
      ...baseDelivery,
      status: "delivered",
      lines: [{ ...baseDelivery.lines[0], deliveredWetMassKg: undefined }],
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(
      result.error.issues.find(
        (issue) => issue.path.at(-1) === "deliveredWetMassKg",
      )?.message,
    ).toBe(
      "Delivered wet mass is required",
    );
  });
});

it("preserves omitted update distances and accepts only positive overrides or explicit clears", () => {
  const input = { vehicleId: ORDER_ID, deliveryId: ORDER_ID, expectedVersion: 1 };
  expect(updateDeliverySchema.parse(input).distanceKmOverride).toBeUndefined();
  expect(updateDeliverySchema.parse({ ...input, distanceKmOverride: null }).distanceKmOverride).toBeNull();
  expect(updateDeliverySchema.parse({ ...input, distanceKmOverride: 25 }).distanceKmOverride).toBe(25);
  for (const distanceKmOverride of [0, -1]) {
    expect(updateDeliverySchema.safeParse({ ...input, distanceKmOverride }).success).toBe(false);
  }
});

it("accepts an omitted vehicle on an in-app edit and refuses clearing it", () => {
  const patch = { deliveryId: ORDER_ID, expectedVersion: 1 };
  expect(updateDeliverySchema.parse(patch)).toEqual(patch);
  expect(updateDeliverySchema.safeParse({ ...patch, vehicleId: null }).success).toBe(false);
});

describe("deliveryFormLines", () => {
  const first = { id: ORDER_ID, orderId: ORDER_ID, storageLocationId: ORDER_ID, deliveredWetMassKg: 40, moistureContentPercent: 20 };
  const second = { ...first, id: "00000000-0000-4000-8000-000000000002", orderId: "00000000-0000-4000-8000-000000000003", moistureContentPercent: null };
  const draft = { ...first, deliveredWetMassKg: 80, moisturePercent: 30 };

  it.each([true, false])("preserves retained IDs and unknown moisture with changed=%s", changed => {
    const lines = deliveryFormLines(draft, [first, second], { changed, basisFingerprint: "fresh", correctsMovementId: ORDER_ID });
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ id: first.id, deliveredWetMassKg: changed ? 80 : 40, moisturePercent: changed ? 30 : 20 });
    expect(lines[1]).toEqual({ id: second.id, orderId: second.orderId, storageLocationId: second.storageLocationId,
      deliveredWetMassKg: 40, moisturePercent: undefined });
    expect(updateDeliverySchema.safeParse({ deliveryId: ORDER_ID, expectedVersion: 1, lines }).success).toBe(true);
    expect(updateDeliveryApiInput.safeParse({ expectedVersion: 1, lines }).success).toBe(false);
    expect(updateDeliverySchema.safeParse({ deliveryId: ORDER_ID, expectedVersion: 1, lines: [{ ...lines[1], id: undefined }] }).success).toBe(false);
  });
});

it("publishes every create line and leaves facility resolution to the orders", () => {
  const base = { orderId: ORDER_ID, storageLocationId: ORDER_ID, deliveredWetMassKg: 10, moisturePercent: 25 };
  const lines = [base, { ...base, orderId: "00000000-0000-4000-8000-000000000002" }];
  const form = createDeliverySchema.parse({ facilityId: ORDER_ID, vehicleId: ORDER_ID, customerLocationId: ORDER_ID,
    deliveryDate: new Date("2026-09-14T12:00:00Z"), idempotencyKey: "key", basisFingerprint: "basis", lines });
  const output = deliveryOperationInput(form);
  expect(output).toMatchObject({ lines, customerLocationId: ORDER_ID, deliveredAt: form.deliveryDate, basisFingerprint: "basis" });
  expect(output).not.toHaveProperty("facilityId");
});
