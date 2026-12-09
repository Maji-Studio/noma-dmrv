// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@/components/transport-legs", () => ({ TransportEvidencePanel: () => null, TransportRoutePreview: () => null }));
vi.mock("@/components/transport-legs/transport-distance-drift", () => ({ TransportDistanceDriftNotice: () => null }));
vi.mock("./delivery-stock-details", () => ({
  DeliveryStockDetails: ({ deliveryLineId, showWetMass }: { deliveryLineId: string; showWetMass?: boolean }) =>
    <span data-testid="stock-details">{`${deliveryLineId}:${showWetMass === false ? "batches" : "wet"}`}</span>,
}));

import { deliverySheetSections } from "./delivery-read-sections";

afterEach(cleanup);

const line = (id: string) => ({ id, orderCode: id.toUpperCase(), storageLocationId: "bin", deliveredWetMassKg: 50, massDryKg: 40, moistureContentPercent: 20 });
const sections = (lines: ReturnType<typeof line>[]) => deliverySheetSections({
  id: "delivery", code: "DL-26-001", facilityId: "facility", deliveryDate: new Date("2026-10-03T12:00:00Z"), lines, status: "delivered",
  distanceKmOverride: null, distanceNote: null, recordedDistanceKm: 25, recordedDistanceSource: "manual",
  destinationName: "Dar farm", effectiveDistanceKm: 25, effectiveDistanceSource: "manual",
} as never, []);
const detailsIn = (title: string, all: ReturnType<typeof sections>) => {
  const section = all.find((candidate) => candidate.title === title);
  const { queryAllByTestId, unmount } = render(<>{section?.content as ReactElement}</>);
  const shown = queryAllByTestId("stock-details").map((node) => node.textContent);
  unmount();
  return shown;
};

it("reads a lone order's batches after the wet mass and moisture, not under the order", () => {
  const all = sections([line("or-1")]);
  expect(detailsIn("Orders", all)).toEqual([]);
  expect(detailsIn("Mass and moisture", all)).toEqual(["or-1:batches"]);
});

it("keeps each order's wet mass and batches in its own row from two orders on", () => {
  const all = sections([line("or-1"), line("or-2")]);
  expect(detailsIn("Orders", all)).toEqual(["or-1:wet", "or-2:wet"]);
  expect(detailsIn("Mass and moisture", all)).toEqual([]);
});
