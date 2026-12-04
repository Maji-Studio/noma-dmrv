// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EmissionLinesBlockedError } from "@/lib/certification/emission-lines-blocked-error";
import { removalTemplateBlocker, type RemovalTemplateBlockerCode } from "@/lib/certification/removal-template-blockers";

const mocks = vi.hoisted(() => ({
  canManage: false,
  batch: { data: { id: "cb", facilityId: "fac", co2eStoredPreview: null } as unknown, isError: false, isFetching: false, refetch: vi.fn() },
  lines: { data: undefined as unknown, error: null as unknown, isError: false, isFetching: false, refetch: vi.fn() },
}));

vi.mock("next/link", () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a> }));
vi.mock("@/hooks/use-credit-batches", () => ({ useCreditBatch: () => mocks.batch }));
vi.mock("@/hooks/use-emission-entries", () => ({ useBatchEmissionLines: () => mocks.lines }));
vi.mock("@/hooks/use-facility-context", () => ({ useFacilityContext: () => ({ activeOrganizationId: "org" }) }));
vi.mock("@/hooks/use-organization-settings", () => ({ useOrganizationDefaults: () => ({ data: { viewerCanManage: mocks.canManage } }) }));
vi.mock("./waterfall-parts", () => ({ useMeasuredWidth: () => [1000, vi.fn()] }));

import { Co2eSankey } from "./co2e-sankey";

const renderSankey = () => render(<Co2eSankey batchId="cb" facilityId="fac" applied={null} />);
const blocked = (code: RemovalTemplateBlockerCode) => {
  const error = new EmissionLinesBlockedError(removalTemplateBlocker(code));
  mocks.lines = { ...mocks.lines, data: undefined, error, isError: true };
};

beforeEach(() => {
  mocks.canManage = false;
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
