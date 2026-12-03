import { describe, expect, it } from "vitest";
import { initialControlCount } from "@/lib/certification/removal-template-setup-check-groups";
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
