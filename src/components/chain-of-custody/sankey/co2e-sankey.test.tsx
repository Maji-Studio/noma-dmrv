// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EmissionLinesBlockedError } from "@/lib/certification/emission-lines-blocked-error";
import { buildCo2eBalance } from "@/components/emissions/co2e-balance-model";
import { makeLine } from "@/components/emissions/emission-line-test-fixtures";
import { removalTemplateBlocker, type RemovalTemplateBlockerCode } from "@/lib/certification/removal-template-blockers";

const mocks = vi.hoisted(() => ({
  canManage: false,
  width: 1000,
  batch: { data: { id: "cb", facilityId: "fac", co2eStoredPreview: null } as unknown, isError: false, isFetching: false, refetch: vi.fn() },
  lines: { data: undefined as unknown, error: null as unknown, isError: false, isFetching: false, refetch: vi.fn() },
}));

vi.mock("next/link", () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a> }));
vi.mock("@/hooks/use-credit-batches", () => ({ useCreditBatch: () => mocks.batch }));
vi.mock("@/hooks/use-emission-entries", () => ({ useBatchEmissionLines: () => mocks.lines }));
vi.mock("@/hooks/use-facility-context", () => ({ useFacilityContext: () => ({ activeOrganizationId: "org" }) }));
vi.mock("@/hooks/use-organization-settings", () => ({ useOrganizationDefaults: () => ({ data: { viewerCanManage: mocks.canManage } }) }));
vi.mock("./waterfall-parts", () => ({ useMeasuredWidth: () => [mocks.width, vi.fn()] }));

import { Co2eSankey, storedColumnRecords } from "./co2e-sankey";
import type { WaterfallItem } from "./waterfall-model";

const renderSankey = () => render(<Co2eSankey batchId="cb" facilityId="fac" applied={null} />);
const blocked = (code: RemovalTemplateBlockerCode) => {
  const error = new EmissionLinesBlockedError(removalTemplateBlocker(code));
  mocks.lines = { ...mocks.lines, data: undefined, error, isError: true };
};

beforeEach(() => {
  mocks.canManage = false;
  mocks.width = 1000;
  mocks.batch = { data: { id: "cb", facilityId: "fac", co2eStoredPreview: null }, isError: false, isFetching: false, refetch: vi.fn() };
  mocks.lines = { data: undefined, error: null, isError: false, isFetching: false, refetch: vi.fn() };
});
afterEach(cleanup);

describe("Co2eSankey recovery", () => {
  it.each([true, false])("gives a Try again button that refetches when the template was not fully read (manager: %s)", (canManage) => {
    mocks.canManage = canManage;
    blocked("templateNotFullyRead");
    renderSankey();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(mocks.lines.refetch).toHaveBeenCalledTimes(1);
    // Managers keep the Settings link beside it; members have none.
    expect(screen.queryByRole("link") !== null).toBe(canManage);
  });

  it("keeps Try again busy while the retry runs", () => {
    blocked("templateNotFullyRead");
    mocks.lines.isFetching = true;
    renderSankey();
    expect((screen.getByRole("button", { name: "Try again" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("keeps the blocker, Try again busy and the Settings link for a manager while the retry is pending", () => {
    mocks.canManage = true;
    blocked("templateNotFullyRead");
    const view = renderSankey();
    const button = screen.getByRole("button", { name: "Try again" });
    // React Query clears the error while a retry from an error state runs.
    mocks.lines = { ...mocks.lines, data: undefined, error: null, isError: false, isFetching: true };
    view.rerender(<Co2eSankey batchId="cb" facilityId="fac" applied={null} />);
    const pending = screen.getByRole("button", { name: "Try again" }) as HTMLButtonElement;
    expect(pending).toBe(button);
    expect(pending.disabled).toBe(true);
    expect(screen.getByRole("link")).toBeTruthy();
  });

  it("keeps the Settings link, without Try again, for a blocker that needs a template change", () => {
    mocks.canManage = true;
    blocked("missingFixedDatapoint");
    renderSankey();
    expect(screen.getByRole("link")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("offers Try again beside Open Emissions when the load failed", () => {
    mocks.lines = { ...mocks.lines, isError: true, error: new Error("boom") };
    renderSankey();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(mocks.lines.refetch).toHaveBeenCalledTimes(1);
    expect(mocks.batch.refetch).not.toHaveBeenCalled();
    expect(screen.getByRole("link", { name: "Open Emissions" })).toBeTruthy();
  });

  it("keeps the generic error panel and the same busy Try again while a retry after a load failure runs", () => {
    mocks.lines = { ...mocks.lines, isError: true, error: new Error("boom") };
    const view = renderSankey();
    const button = screen.getByRole("button", { name: "Try again" });
    mocks.lines = { ...mocks.lines, data: undefined, error: null, isError: false, isFetching: true };
    view.rerender(<Co2eSankey batchId="cb" facilityId="fac" applied={null} />);
    const pending = screen.getByRole("button", { name: "Try again" }) as HTMLButtonElement;
    expect(pending).toBe(button);
    expect(pending.disabled).toBe(true);
    expect(screen.getByText("CO₂e could not be loaded")).toBeTruthy();
  });

  it("shows the generic panel, not the old blocker, when a retry after a blocker fails generically", () => {
    blocked("templateNotFullyRead");
    const view = renderSankey();
    mocks.lines = { ...mocks.lines, data: undefined, error: new Error("boom"), isError: true, isFetching: false };
    view.rerender(<Co2eSankey batchId="cb" facilityId="fac" applied={null} />);
    expect(screen.getByText("CO₂e could not be loaded")).toBeTruthy();
    // A later unrelated pending refetch keeps the generic panel too.
    mocks.lines = { ...mocks.lines, error: null, isError: false, isFetching: true };
    view.rerender(<Co2eSankey batchId="cb" facilityId="fac" applied={null} />);
    expect(screen.getByText("CO₂e could not be loaded")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open Emissions" })).toBeTruthy();
  });
});

describe("Co2eSankey displaced trip warnings", () => {
  const gap = (componentId: string) => ({
    componentId, tripCount: 2, eligible: true, href: "/setup", fact: `2 delivery trips were sent on ${componentId}.`, instruction: `Fix ${componentId}.`,
  });
  const litres = { magnitude: "2.7", unit: "kgCO2e / liter", kgPerInputUnit: 2.7, inputUnit: "L", inputKind: "volume" as const };
  const diesel = makeLine({ componentId: "diesel", groupKey: "pyrolysis", groupName: "Pyrolysis", co2eFactor: litres, total: { magnitude: "100", unit: "L" } } as never);
  const withStored = (gaps: ReturnType<typeof gap>[], lines: unknown[]) => {
    mocks.batch = { ...mocks.batch, data: { id: "cb", facilityId: "fac", co2eStoredPreview: { co2eStoredTonnes: 4, missingInputs: [], heldCo2eStoredTonnes: 4, notInRemoval: { applicationIds: [], co2eStoredTonnes: 0 } } } };
    mocks.lines = { ...mocks.lines, data: lines, displacedTripGaps: gaps } as typeof mocks.lines;
    expect(buildCo2eBalance(lines as never, { tonnes: 4, gap: null }, gaps).displacedTripGaps).toHaveLength(gaps.length);
  };

  it("shows each warning once after the headline in the rows layout", () => {
    mocks.width = 400;
    withStored([gap("truck")], [diesel]);
    renderSankey();
    const notices = screen.getByTestId("displaced-trip-notices");
    expect(screen.getAllByTestId("displaced-trip-notices")).toHaveLength(1);
    expect(screen.getAllByText(/2 delivery trips were sent on truck/)).toHaveLength(1);
    // Straight after the headline, straight before the rows.
    expect(notices.nextElementSibling).toBe(screen.getByLabelText("CO₂e balance by template group"));
    expect(notices.previousElementSibling?.textContent).toContain("net removal (preview)");
  });

  it("shows each warning once below the headline and chart grid in the chart layout", () => {
    withStored([gap("truck")], [diesel]);
    renderSankey();
    const notices = screen.getByTestId("displaced-trip-notices");
    expect(screen.getAllByText(/2 delivery trips were sent on truck/)).toHaveLength(1);
    const grid = screen.getByTestId("co2e-sankey").querySelector(".grid");
    expect(grid).not.toBeNull();
    expect(grid!.contains(notices)).toBe(false);
    // After the grid in document order, so below the chart row.
    expect(grid!.compareDocumentPosition(notices) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("keeps every warning reachable in the no-preview panel, which scrolls instead of clipping", () => {
    withStored([gap("truck"), gap("van"), gap("bus")], []);
    const { container } = renderSankey();
    expect(screen.getAllByTestId("displaced-trip-notices")).toHaveLength(1);
    for (const name of ["truck", "van", "bus"]) expect(screen.getByText(new RegExp(`sent on ${name}`))).toBeTruthy();
    const outer = container.firstChild as HTMLElement;
    expect(outer.className).toContain("overflow-auto");
    expect((outer.firstChild as HTMLElement).className).toContain("min-h-full");
    expect(screen.getByRole("link", { name: "Open Emissions" })).toBeTruthy();
  });
});

describe("storedColumnRecords (#1779)", () => {
  const record = (id: string) => ({ id, kind: "application" as const, code: id.toUpperCase(), name: null, massKg: 1 });
  const applied = { key: "applied", kind: "end", label: "Applied", massKg: 2, top: 2, bottom: 0, basis: "dry", stage: null,
    recordKind: "application", records: [record("a1"), record("a2")], note: "" } as unknown as WaterfallItem;
  const outside = (applicationIds: string[]) => ({ notInRemoval: { applicationIds, tonnes: 1, readOnly: false, allOutside: false } });

  it("lists only the applications a Removal holds while others are left out", () => {
    expect(storedColumnRecords(applied, outside(["a2"]))?.records.map((entry) => entry.id)).toEqual(["a1"]);
  });

  it("lists none when no Removal holds an application, and all when every one is held", () => {
    expect(storedColumnRecords(applied, outside(["a1", "a2"]))?.records).toEqual([]);
    expect(storedColumnRecords(applied, { notInRemoval: null })).toBe(applied);
    expect(storedColumnRecords(null, outside(["a1"]))).toBeNull();
  });
});

describe("Co2eSankey with an application in no Removal (#1779)", () => {
  const unheld = { co2eStoredTonnes: 0.5, missingInputs: [], heldCo2eStoredTonnes: 0,
    notInRemoval: { applicationIds: ["a1"], co2eStoredTonnes: 0.5, allOutside: true }, applicationResults: [{ applicationId: "a1", missingInputs: [] }] };
  const litres = { magnitude: "2.7", unit: "kgCO2e / liter", kgPerInputUnit: 2.7, inputUnit: "L", inputKind: "volume" as const };
  const diesel = makeLine({ componentId: "diesel", groupKey: "pyrolysis", groupName: "Pyrolysis", co2eFactor: litres, total: { magnitude: "100", unit: "L" } } as never);

  it("names the left-out application in the empty state when nothing is recorded", () => {
    mocks.batch = { ...mocks.batch, data: { id: "cb", facilityId: "fac", co2eStoredPreview: unheld } };
    mocks.lines = { ...mocks.lines, data: [] };
    renderSankey();
    expect(screen.getByText("No emissions recorded yet")).toBeTruthy();
    expect(screen.getByText(/1 application is not in a Removal yet\./)).toBeTruthy();
  });

  it("shows the emissions alone and the exclusion sentence, with no stored or net column", () => {
    mocks.batch = { ...mocks.batch, data: { id: "cb", facilityId: "fac", co2eStoredPreview: unheld } };
    mocks.lines = { ...mocks.lines, data: [diesel] };
    renderSankey();
    expect(screen.getByText("270")).toBeTruthy();
    expect(screen.getByText(/emissions \(preview\)/)).toBeTruthy();
    expect(screen.getByText("1 component with a preview. 1 application is not in a Removal yet.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^CO₂e stored/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Net removal/ })).toBeNull();
  });

  it("keeps the neutral empty record state when the stored column has no held records", () => {
    mocks.width = 400;
    const partly = { ...unheld, heldCo2eStoredTonnes: 1, notInRemoval: { ...unheld.notInRemoval, allOutside: false }, applicationResults: [] };
    mocks.batch = { ...mocks.batch, data: { id: "cb", facilityId: "fac", co2eStoredPreview: partly } };
    mocks.lines = { ...mocks.lines, data: [diesel] };
    const applied = { key: "applied", kind: "end", label: "Applied", massKg: 1, top: 1, bottom: 0, basis: "dry", stage: null, recordKind: "application",
      records: [{ id: "a1", kind: "application", code: "AP-1", name: null, massKg: 1 }], note: "" } as unknown as WaterfallItem;
    render(<Co2eSankey batchId="cb" facilityId="fac" applied={applied} />);
    fireEvent.click(screen.getAllByRole("button", { name: /^CO₂e stored in Removals/ })[0]);
    expect(screen.getByText("No records behind this column")).toBeTruthy();
  });

  it.each([
    ["a load failure", () => { mocks.lines = { ...mocks.lines, data: undefined, error: new Error("down"), isError: true }; }],
    ["a template blocker", () => blocked("templateNotFullyRead")],
  ])("names the left-out application once beside %s, with no preview", (_, fail) => {
    mocks.batch = { ...mocks.batch, data: { id: "cb", facilityId: "fac", co2eStoredPreview: unheld } };
    fail();
    renderSankey();
    expect(screen.getAllByText(/1 application is not in a Removal yet\./)).toHaveLength(1);
    expect(screen.queryByText(/\(preview\)/)).toBeNull();
  });
});
