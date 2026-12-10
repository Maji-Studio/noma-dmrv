import { describe, expect, it, vi } from "vitest";
import type { ApplicationListItem } from "@/data-access/applications";

vi.mock("@/components/applications/application-supporting-evidence-panel", () => ({ ApplicationSupportingEvidencePanel: () => null }));
vi.mock("@/components/applications/application-storage-location-sync", () => ({ ApplicationStorageLocationSync: () => null }));

import { applicationSheetSections, deliveryWithOrderLabel } from "./application-read-sections";

const LOCK = { data: false, isPending: false, error: null, isFetching: false, refetch: vi.fn() };

describe("delivery with supplying order", () => {
  it("reads the delivery then the order on one line", () => {
    expect(deliveryWithOrderLabel({ deliveryCode: "DL-26-008", orderCode: "OR-031" })).toBe("DL-26-008 · OR-031");
  });

  it("shows the delivery alone when the line has no order", () => {
    expect(deliveryWithOrderLabel({ deliveryCode: "DL-26-008", orderCode: null })).toBe("DL-26-008");
  });

  it("puts the same line in the read sheet", () => {
    const application = {
      id: "ap-1", code: "AP-1", applicationDate: new Date("2026-10-29"), evidenceMethod: "location",
      allocationShares: [], deliveryCode: "DL-26-008", orderCode: "OR-031",
    } as unknown as ApplicationListItem;
    const [details] = applicationSheetSections(application, { delivery: undefined, lock: LOCK, durabilityOption: "1000_year", readOnly: false });
    expect(details.fields.find((field) => field.label === "Delivery")?.value).toBe("DL-26-008 · OR-031");
  });
});
