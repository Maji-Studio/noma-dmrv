import { afterEach, describe, expect, it } from "vitest";
import type { ApplicationDeliveryOption } from "./mass-utils";
import {
  applicationStockCues,
  applicationTonsToKg,
  formatApplicationDeliveryHelperText,
  formatApplicationDeliveryOptionLabel,
  getApplicationDeliveryMassLabel,
  lineRemainingWetKg,
} from "./mass-utils";

function delivery(
  overrides: Partial<ApplicationDeliveryOption> = {},
): ApplicationDeliveryOption {
  return {
    id: "line-id", deliveryId: "delivery-id",
    code: "DL-26-004",
    status: "delivered",
    deliveryDate: "2026-05-17",
    orderCode: "OR-26-003",
    formulationName: "Moshi Raw Biochar Curing Pad",
    productBinName: "Finished product north",
    massDryKg: 820,
    deliveredWetMassKg: 850,
    orderQuantityKg: 900,
    moistureContentPercent: 3.529,
    defaultSoilTemperatureC: null,
    facilityDefaultSoilTemperatureC: null,
    destinationGpsLatitude: null,
    destinationGpsLongitude: null,
    alreadyAppliedWetKg: 0,
    alreadyAppliedDryKg: 0,
    ...overrides,
  };
}

describe("application delivery option mass", () => {
  it("shows wet and dry mass together", () => {
    expect(getApplicationDeliveryMassLabel(delivery())).toBe(
      "850 kg wet mass, 820 kg dry biochar",
    );
  });

  it("keeps a missing mass basis visible", () => {
    expect(
      getApplicationDeliveryMassLabel(
        delivery({ massDryKg: null, moistureContentPercent: null }),
      ),
    ).toBe(
      "850 kg wet mass, dry biochar not tracked",
    );
  });

  it("uses the bin name and never exposes internal record codes", () => {
    const label = formatApplicationDeliveryOptionLabel(delivery());

    expect(label).toContain("Finished product north");
    expect(label).toContain(
      "850 kg wet mass, 820 kg dry biochar",
    );
    expect(label).not.toContain("DL-26-004");
    expect(label).not.toContain("OR-26-003");
  });

  it("shows the delivery's remaining unapplied wet and dry mass below the field", () => {
    const option = delivery({
      alreadyAppliedWetKg: 50,
      alreadyAppliedDryKg: 45,
    });

    expect(formatApplicationDeliveryHelperText(option)).toBe(
      "Remaining now: 800 kg wet mass, 775 kg dry biochar",
    );
  });
});

describe("application stock cues", () => {
  it("shows one figure on create: what is available from this delivery", () => {
    expect(
      applicationStockCues({
        delivery: delivery({ alreadyAppliedWetKg: 50, alreadyAppliedDryKg: 45 }),
        availableKg: 800,
        isEditMode: false,
      }),
    ).toEqual({
      deliveryCue: undefined,
      appliedMassCue: "800 kg available from this delivery",
    });
  });

  it("falls back to the delivery's remaining stock when availability is unknown", () => {
    expect(
      applicationStockCues({
        delivery: delivery({ deliveredWetMassKg: null }),
        availableKg: null,
        isEditMode: false,
      }),
    ).toEqual({
      deliveryCue: "Remaining now: wet mass not recorded, 820 kg dry biochar",
      appliedMassCue: undefined,
    });
  });

  it("shows one figure on edit: what is available to this application", () => {
    // 1,000 kg delivered, this application already holds 400 kg of it.
    expect(
      applicationStockCues({
        delivery: delivery({
          deliveredWetMassKg: 1_000,
          alreadyAppliedWetKg: 400,
          alreadyAppliedDryKg: 180,
        }),
        availableKg: 1_000,
        isEditMode: true,
      }),
    ).toEqual({
      deliveryCue: undefined,
      appliedMassCue: "1,000 kg available to this application",
    });
  });

  it("gives no cues before a delivery is chosen", () => {
    expect(
      applicationStockCues({
        delivery: undefined,
        availableKg: null,
        isEditMode: false,
      }),
    ).toEqual({ deliveryCue: undefined, appliedMassCue: undefined });
  });
});

describe("application delivery option day", () => {
  const originalTz = process.env.TZ;
  afterEach(() => {
    process.env.TZ = originalTz;
  });

  it("names the delivery's day on its facility clock, not the viewer's", () => {
    // 01:30 on May 17 in Dar es Salaam is still May 16 for a New York viewer.
    process.env.TZ = "America/New_York";
    const label = formatApplicationDeliveryOptionLabel(
      delivery({ deliveryDate: new Date("2026-05-16T22:30:00.000Z"), deliveryDay: "2026-05-17" }),
    );
    expect(label).toContain("May 17, 2026");
    expect(label).not.toContain("May 16, 2026");
  });

  it("falls back to the default facility zone without a facility day", () => {
    process.env.TZ = "America/New_York";
    const label = formatApplicationDeliveryOptionLabel(
      delivery({ deliveryDate: new Date("2026-05-17T02:00:00.000Z"), deliveryDay: null }),
    );
    expect(label).toContain("May 17, 2026");
  });
});

it("seeds exactly 4001 kg from the stored 4.001 tonnes", () => {
  expect(applicationTonsToKg(4.001)).toBe(4001);
});

describe("lineRemainingWetKg", () => {
  const line = { id: "line", deliveredWetMassKg: 1000, alreadyAppliedWetKg: 1400 };
  it("credits the saved application before the floor, so an over-applied line offers nothing more", () => {
    // 1,000 delivered, 1,400 applied including this application's own 400: nothing is left to raise it to.
    expect(lineRemainingWetKg(line, { lineId: "line", appliedKg: 400 })).toBe(0);
  });

  it("credits only the saved application of the same line", () => {
    const open = { id: "line", deliveredWetMassKg: 1000, alreadyAppliedWetKg: 600 };
    expect(lineRemainingWetKg(open, { lineId: "line", appliedKg: 400 })).toBe(800);
    expect(lineRemainingWetKg(open, { lineId: "other", appliedKg: 400 })).toBe(400);
  });

  it("is unknown while the delivered mass is", () => {
    expect(lineRemainingWetKg({ ...line, deliveredWetMassKg: null })).toBeNull();
  });
});
