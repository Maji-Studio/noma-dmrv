import { describe, expect, it } from "vitest";
import { initialControlCount, unmappedVehicleCount } from "@/lib/certification/removal-template-setup-check-groups";
import { toDecideLabel } from "@/lib/certification/removal-template-setup-copy";
import { addedComponent, dieselSource, electricityClash, template, vehicleDecision } from "./test-support";

describe("initialControlCount", () => {
  it("counts a single fuel component with two diesel sources as two rows", () => {
    expect(initialControlCount(template("t", "T", { decisions: [dieselSource] }).plan)).toBe(2);
  });

  it("counts each clash and added selector and leaves the vehicle rows out", () => {
    const plan = template("t", "T", { decisions: [vehicleDecision, electricityClash, dieselSource, addedComponent] }).plan;
    expect(initialControlCount(plan)).toBe(4);
  });
});

describe("unmappedVehicleCount", () => {
  it("counts the vehicle rows that start without a component", () => {
    expect(unmappedVehicleCount(template("t", "T", { decisions: [vehicleDecision] }).plan)).toBe(2);
    expect(unmappedVehicleCount(template("t", "T", { decisions: [dieselSource] }).plan)).toBe(0);
  });

  it("words the card with the decisions and the vehicle types", () => {
    expect(toDecideLabel(0, 0)).toBe("Nothing to decide");
    expect(toDecideLabel(0, 1)).toBe("1 vehicle type to map");
    expect(toDecideLabel(0, 2)).toBe("2 vehicle types to map");
    expect(toDecideLabel(3, 2)).toBe("3 to decide. 2 vehicle types to map");
  });
});
