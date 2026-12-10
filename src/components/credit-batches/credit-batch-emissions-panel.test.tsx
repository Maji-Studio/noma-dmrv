// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const query = vi.hoisted(() => ({ data: undefined as unknown, isLoading: false, error: null as Error | null, refetch: vi.fn() }));
vi.mock("@/hooks/use-emission-entries", () => ({
  useBatchEmissionLines: () => ({ ...query, isRefetching: false }),
}));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));
vi.mock("@/components/forms/section-label", () => ({ SectionLabel: ({ children }: { children: React.ReactNode }) => <h3>{children}</h3> }));

import { CreditBatchEmissionsPanel } from "./credit-batch-emissions-panel";
import { EmissionLinesBlockedError } from "@/lib/certification/emission-lines-blocked-error";
import { removalTemplateBlocker } from "@/lib/certification/removal-template-blockers";

const line = (componentId: string, label: string, state: string) => ({ componentId, label, state });
const render_ = () => render(<CreditBatchEmissionsPanel creditBatchId="cb-1" facilityId="f-1" />);

beforeEach(() => { query.data = undefined; query.isLoading = false; query.error = null; query.refetch.mockClear(); });
afterEach(cleanup);

describe("CreditBatchEmissionsPanel", () => {
  it("lists only open lines with their state and links to the batch", () => {
    query.data = [line("a", "Diesel", "empty"), line("b", "Grid", "filled"), line("c", "Lab", "missingEvidence"), line("d", "Zero", "confirmedZero")];
    render_();
    expect(screen.getByText("Diesel")).toBeTruthy();
    expect(screen.getByText("Not recorded")).toBeTruthy();
    expect(screen.getByText("Lab")).toBeTruthy();
    expect(screen.getByText("File missing")).toBeTruthy();
    expect(screen.queryByText("Grid")).toBeNull();
    expect(screen.queryByText("Zero")).toBeNull();
    expect(screen.getByRole("link", { name: /Open emissions/ }).getAttribute("href")).toBe("/credit-batches/cb-1?facility=f-1&tab=emissions");
  });

  it("states that all lines are recorded and keeps the link", () => {
    query.data = [line("b", "Grid", "filled")];
    render_();
    expect(screen.getByText("All components recorded")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Open emissions/ }).getAttribute("href")).toBe("/credit-batches/cb-1?facility=f-1&tab=emissions");
  });

  it("explains an unpinned template and links to the Set template setup in Settings, without Try again", () => {
    query.error = new EmissionLinesBlockedError(removalTemplateBlocker("unpinnedTemplate"));
    render_();
    expect(screen.getByText("Set a Removal template in Settings, Removal templates.")).toBeTruthy();
    const link = screen.getByRole("link", { name: "Set template" });
    expect(link.getAttribute("href")).toBe("/settings/removal-templates?facility=f-1&setup=template");
    expect(link.getAttribute("href")).toContain("facility=f-1");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("can refetch a persistent template read blocker and still links to Settings", () => {
    query.error = new EmissionLinesBlockedError(removalTemplateBlocker("templateNotFullyRead"));
    render_();
    expect(screen.getByText("Template not fully read. Try again.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open Removal templates" }).getAttribute("href")).toBe("/settings/removal-templates?facility=f-1");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(query.refetch).toHaveBeenCalledTimes(1);
  });

  it("keeps Try again for a real load failure", () => {
    query.error = new Error("Network down");
    render_();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Set template" })).toBeNull();
  });

  it("offers no Set template link on a read-only batch, only the fact", () => {
    query.error = new EmissionLinesBlockedError(removalTemplateBlocker("unpinnedTemplate"));
    render(<CreditBatchEmissionsPanel creditBatchId="cb-1" facilityId="f-1" readOnly />);
    expect(screen.queryByRole("link", { name: "Set template" })).toBeNull();
    expect(screen.getByText(/Removal template/)).toBeTruthy();
  });

  it("shows the plain recorded state with the link, and no open list, for a marked batch", () => {
    query.data = [line("a", "Diesel", "empty"), line("c", "Lab", "missingEvidence")];
    render(<CreditBatchEmissionsPanel creditBatchId="cb-1" facilityId="f-1" certified />);
    expect(screen.queryByText("Diesel")).toBeNull();
    expect(screen.queryByText(/still open/)).toBeNull();
    expect(screen.getByText("Emissions stay as recorded")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Open emissions/ })).toBeTruthy();
  });

  it("offers no Set template link on a marked batch with an unpinned template, and keeps Try again for an incomplete read", () => {
    query.error = new EmissionLinesBlockedError(removalTemplateBlocker("unpinnedTemplate"));
    const view = render(<CreditBatchEmissionsPanel creditBatchId="cb-1" facilityId="f-1" certified />);
    expect(screen.queryByRole("link", { name: "Set template" })).toBeNull();
    view.unmount();
    query.error = new EmissionLinesBlockedError(removalTemplateBlocker("templateNotFullyRead"));
    render(<CreditBatchEmissionsPanel creditBatchId="cb-1" facilityId="f-1" certified />);
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });
});
