import { expect, it } from "vitest";
import { acceptsDeliveryVehicle, disjointDeliveryOwners, hasDeliveryVehicleOwner, normalizeVehicleTypes } from "./delivery-vehicle-types";

it("normalizes, deduplicates and sorts recorded types", () => {
  expect(normalizeVehicleTypes([" Van ", "truck", "TRUCK", " "])).toEqual(["truck", "van"]);
});

it("accepts any vehicle without a filter and requires a matching type with one", () => {
  expect(acceptsDeliveryVehicle(undefined, null)).toBe(true);
  expect(acceptsDeliveryVehicle(["Truck"], null)).toBe(false);
  expect(acceptsDeliveryVehicle(["Truck"], " TRUCK ")).toBe(true);
});

it("requires a recorded type and an accepting component for a draft trip", () => {
  expect(hasDeliveryVehicleOwner([undefined], null)).toBe(false);
  expect(hasDeliveryVehicleOwner([undefined], "  ")).toBe(false);
  expect(hasDeliveryVehicleOwner([undefined], "truck")).toBe(true);
  expect(hasDeliveryVehicleOwner([["van"]], "truck")).toBe(false);
  expect(hasDeliveryVehicleOwner([["van"], ["truck"]], " TRUCK ")).toBe(true);
});

it("requires nonempty, disjoint owner lists", () => {
  expect(disjointDeliveryOwners([])).toBe(false);
  expect(disjointDeliveryOwners([{ vehicleTypes: [] }])).toBe(false);
  expect(disjointDeliveryOwners([{ vehicleTypes: ["truck"] }, { vehicleTypes: [" Truck "] }])).toBe(false);
  expect(disjointDeliveryOwners([{ vehicleTypes: ["truck"] }, { vehicleTypes: ["van"] }])).toBe(true);
});
