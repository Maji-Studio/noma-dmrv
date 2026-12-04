import { describe, expect, it } from "vitest";
import { displacedTripCopy } from "./certify-lineage-blockers";

const removed = { name: "Truck transport", present: false, eligible: false };

describe("displacedTripCopy", () => {
  it("names the one delivery when there is one trip", () => {
    expect(displacedTripCopy({ codes: ["DL-1"], ...removed }).fact)
      .toBe("Delivery DL-1's trip was sent to Isometric on Truck transport, which the Removal template no longer has.");
  });

  it("states one fact per component and names up to three deliveries", () => {
    expect(displacedTripCopy({ codes: ["DL-1", "DL-2", "DL-3"], ...removed }).fact)
      .toBe("3 delivery trips (DL-1, DL-2, DL-3) were sent to Isometric on Truck transport, which the Removal template no longer has.");
  });

  it("gives the count alone beyond three, with the instruction once", () => {
    const copy = displacedTripCopy({ codes: ["DL-1", "DL-2", "DL-3", "DL-4"], ...removed });
    expect(copy.fact).toBe("4 delivery trips were sent to Isometric on Truck transport, which the Removal template no longer has.");
    expect(copy.instruction).toBe("Add Truck transport back to the template in Isometric, or ask Isometric support.");
  });

  it("asks for a vehicle mapping when the component is still eligible", () => {
    const copy = displacedTripCopy({ codes: ["DL-1"], name: "Truck transport", present: true, eligible: true });
    expect(copy.fact).toBe("Delivery DL-1's trip was sent to Isometric on Truck transport.");
    expect(copy.instruction).toBe("Map a vehicle type to Truck transport in the Removal template setup.");
  });
});
