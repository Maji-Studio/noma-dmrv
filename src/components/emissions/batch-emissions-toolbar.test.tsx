// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BatchKpiStrip, LineToolbar, effectiveLineFilter } from "./batch-emissions-toolbar";

// The working facility is UTC; the strip must still read the batch's own zone.
vi.mock("@/hooks/use-facility-context", () => ({
  useFacilityContext: () => ({ facilityId: "working" }),
  useFacilityClock: () => ({ timeZone: "UTC", hint: "" }),
}));

afterEach(cleanup);

describe("BatchKpiStrip Last entry", () => {
  const kpis = { open: 0, total: 1, filesMissing: 0, entriesThisMonth: 0, lastEntryAt: new Date("2026-09-30T22:30:00Z") };
  it("reads Oct 1 in the archived batch's Africa/Dar_es_Salaam zone", () => {
    render(<BatchKpiStrip kpis={kpis} timeZone="Africa/Dar_es_Salaam" filter={null} onFilter={vi.fn()} />);
    expect(screen.getByText(/Oct 1/)).toBeTruthy();
    expect(screen.queryByText(/Sep 30/)).toBeNull();
  });

  it("leaves out the Components open and Files missing tiles for a marked batch", () => {
    render(<BatchKpiStrip kpis={kpis} timeZone="UTC" filter={null} onFilter={vi.fn()} hideOpenWork />);
    expect(screen.queryByText("Components open")).toBeNull();
    expect(screen.queryByText("Files missing")).toBeNull();
    expect(screen.getByText("Last entry")).toBeTruthy();
  });

  it("leaves out the Open and File missing chips for a marked batch", () => {
    const counts = { all: 3, open: 0, missing: 0, review: 0, notRecorded: 0, done: 3 } as never;
    render(<LineToolbar counts={counts} filter={null} sort={"template" as never} onFilter={vi.fn()} onSort={vi.fn()} hideOpenWork />);
    expect(screen.queryByRole("button", { name: /^Open/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^File missing/ })).toBeNull();
    expect(screen.getByRole("button", { name: /^All/ })).toBeTruthy();
  });

  it("reads a hidden Open or File missing filter as All, and keeps the others", () => {
    expect(effectiveLineFilter("open")).toBeNull();
    expect(effectiveLineFilter("missing")).toBeNull();
    expect(effectiveLineFilter("review")).toBe("review");
    expect(effectiveLineFilter(null)).toBeNull();
  });

  it("sizes the desktop grid to the two tiles left on a marked batch", () => {
    const { container } = render(<BatchKpiStrip kpis={kpis} timeZone="UTC" filter={null} onFilter={vi.fn()} hideOpenWork />);
    expect(container.firstElementChild?.className).not.toContain("lg:grid-cols-4");
    cleanup();
    const full = render(<BatchKpiStrip kpis={kpis} timeZone="UTC" filter={null} onFilter={vi.fn()} />);
    expect(full.container.firstElementChild?.className).toContain("lg:grid-cols-4");
  });
});
