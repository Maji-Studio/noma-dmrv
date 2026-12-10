import { expect, it } from "vitest";

import { deliveryLineChanges } from "./delivery-line-activity";

const measured = { orderCode: "OR-031", bin: "B-04", deliveredWetMassKg: 100, moisturePercent: 10, sources: [], position: 1 };
const split = { ...measured, sources: [
  { layerId: "first", code: "BP-1", moisturePercent: 5 },
  { layerId: "second", code: "BP-2", moisturePercent: 15 },
] };

it("records removal of the measured moisture when switching to source readings", () => {
  expect(deliveryLineChanges([measured], [split]).changes).toEqual({
    "line.OR-031.moisturePercent": { from: 10, to: null },
    "line.OR-031 · BP-1.moisturePercent": { from: null, to: 5 },
    "line.OR-031 · BP-2.moisturePercent": { from: null, to: 15 },
  });
});

it("records addition of the measured moisture when replacing source readings", () => {
  expect(deliveryLineChanges([split], [measured]).changes).toEqual({
    "line.OR-031.moisturePercent": { from: null, to: 10 },
    "line.OR-031 · BP-1.moisturePercent": { from: 5, to: null },
    "line.OR-031 · BP-2.moisturePercent": { from: 15, to: null },
  });
});
