// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { buildCo2eBalance } from "./co2e-balance-model";
import { DisplacedTripNotices } from "./co2e-parts";

afterEach(cleanup);

const gap = (componentId: string, eligible: boolean, href: string) => ({
  componentId, tripCount: 3, eligible, href, fact: `3 delivery trips were sent on ${componentId}.`, instruction: `Fix ${componentId}.`,
});
const balance = buildCo2eBalance([], { tonnes: 1, gap: null }, [gap("truck", true, "/setup"), gap("van", false, "/settings")]);

it("renders one warning per component with its own fix link", () => {
  render(<DisplacedTripNotices balance={balance} />);
  expect(screen.getAllByRole("status")).toHaveLength(2);
  expect(screen.getByRole("link", { name: "Map vehicle types" }).getAttribute("href")).toBe("/setup");
  expect(screen.getByRole("link", { name: "Open Removal templates" }).getAttribute("href")).toBe("/settings");
  expect(screen.getByText("3 delivery trips were sent on truck. Fix truck.")).toBeTruthy();
});

it("states the fact alone for a viewer who cannot change templates", () => {
  render(<DisplacedTripNotices balance={balance} withFix={false} />);
  expect(screen.queryByRole("link")).toBeNull();
  expect(screen.queryByText(/Fix truck\./)).toBeNull();
  expect(screen.getByText("3 delivery trips were sent on truck. Ask an Admin to update the Removal template.")).toBeTruthy();
});

it("renders nothing without a gap", () => {
  const { container } = render(<DisplacedTripNotices balance={buildCo2eBalance([], { tonnes: 1, gap: null })} />);
  expect(container.firstChild).toBeNull();
});
