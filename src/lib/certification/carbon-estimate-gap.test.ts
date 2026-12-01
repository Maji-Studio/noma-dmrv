import { describe, expect, it } from "vitest";
import { carbonEstimateGap } from "./carbon-estimate-gap";
import { STORED_CO2E_PREVIEW_REVERIFICATION_GAP } from "./preview-gaps";

describe("carbonEstimateGap", () => {
  it("is null when nothing is missing", () => {
    expect(carbonEstimateGap([])).toBeNull();
  });

  it("puts setup gaps before every other input", () => {
    expect(carbonEstimateGap(["applicationIds", "facilityCertifierProject"])).toBe("No certifier project is linked to this facility.");
    expect(carbonEstimateGap(["applicationIds", "isometricCertifier"])).toBe("Estimates are available for Isometric projects only.");
  });

  it("names the paused 200-year preview and the missing applications", () => {
    expect(carbonEstimateGap([STORED_CO2E_PREVIEW_REVERIFICATION_GAP])).toMatch(/^Paused for 200-year batches/);
    expect(carbonEstimateGap(["applicationIds"])).toBe("No applications recorded for this batch yet.");
  });
});
