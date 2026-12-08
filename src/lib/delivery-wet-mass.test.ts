import { expect, it } from "vitest";
import { deliveryLoad } from "./delivery-wet-mass";

it("sums grams exactly and weights moisture by wet mass", () => {
  const load = deliveryLoad([{ deliveredWetMassKg: 0.1, massDryKg: 0.1, moistureContentPercent: 10 },
    { deliveredWetMassKg: 0.2, massDryKg: 0.2, moistureContentPercent: 40 }]);
  expect(load.wetKg).toBe(0.3);
  expect(load.dryKg).toBe(0.3);
  expect(load.moisturePercent).toBeCloseTo(30);
});

it("preserves unknown readings and handles an empty delivery", () => {
  expect(deliveryLoad([{ deliveredWetMassKg: 1, massDryKg: null, moistureContentPercent: null }]))
    .toEqual({ wetKg: 1, dryKg: null, moisturePercent: null });
  expect(deliveryLoad([])).toEqual({ wetKg: 0, dryKg: 0, moisturePercent: null });
});
