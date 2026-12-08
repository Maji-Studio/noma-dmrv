import { expect, it } from "vitest";
import { changedDeliveryBin, deliveryStockBasis } from "./delivery-stock-basis";

it("keeps a single bin's digest and identifies the changed bin from a combined preview", () => {
  const basis = deliveryStockBasis({ b: "second", a: "first" });
  expect(deliveryStockBasis({ a: "first" })).toBe("first");
  expect(deliveryStockBasis({ a: "first", b: "second" })).toBe(basis);
  expect(changedDeliveryBin(basis, { a: "first", b: "new" })).toBe("b");
  expect(changedDeliveryBin("unrecognised", { a: "first", b: "second" })).toBeUndefined();
});
