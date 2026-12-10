// @vitest-environment jsdom
/**
 * A batch marked "Already certified" (#1837) is one closed state on its page:
 * no to-dos, no Removal prompts, and its details say what is locked and why.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CreditBatchWithRelations } from "@/data-access/credit-batches";
import type { CreditBatchPageModel } from "@/data-access/credit-batch-page-model";
import { CreditBatchPageProvider, type CreditBatchPageContextValue } from "./credit-batch-page-context";
import { CERTIFIED_MARK_LINE, CertifiedState, CreditBatchLifecycleSteps } from "./credit-batch-lifecycle";
import { CERTIFIED_MARK_LOCK_TEXT, CERTIFIED_MARK_READ_ONLY_TEXT } from "@/components/record-locks/record-lock-labels";
import { StateMark } from "./credit-batch-timeline-parts";
import { renderToStaticMarkup } from "react-dom/server";
import { CreditBatchOverview } from "./credit-batch-page-overview";
import { CreditBatchRemovalsTab } from "./credit-batch-page-removals";

vi.mock("next/link", () => ({ default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }));
vi.mock("./credit-batch-removal-template", () => ({ CreditBatchRemovalTemplate: ({ readOnly }: { readOnly: boolean }) => <p data-testid="template">{`readOnly:${readOnly}`}</p> }));
vi.mock("./credit-batch-late-entries", () => ({ CreditBatchLateEntries: () => null }));
vi.mock("./credit-batch-removal-bar", () => ({ CompactRemovalBar: () => <p>removal bar</p>, DetailedRemovalBar: () => <p>removal bar</p>, NotAppliedCaption: () => null, RemovalStatus: () => null, SegmentSwatch: () => null, sliceLabel: () => "", sliceMeta: () => "", tonnesFromKg: (kg: number) => `${kg / 1000} t` }));

afterEach(cleanup);

const model = { certifiedAt: new Date("2026-12-10"), removals: [], slices: [], milestones: { ghgStatements: [] }, mass: { appliedDryKg: 800, notInRemovalDryKg: 800 } } as unknown as CreditBatchPageModel;

function renderWith(ui: React.ReactNode, { certified }: { certified: boolean }) {
  const value = {
    batch: { id: "b1", code: "CB-26-001", facilityId: "f1", feedstockTypeName: "Maize", startDate: "2026-09-01", endDate: "2026-09-30", sampling: "sampled", durabilityOption: "1000_year", siteManagementNotes: null, certifiedAt: certified ? new Date("2026-12-10") : null } as unknown as CreditBatchWithRelations,
    pageModel: certified ? model : { ...model, certifiedAt: null },
    openItems: { blocking: [], check: [], waiting: [] },
    blockingCount: 0, todosError: null, linesToDecide: 0, canManage: true, lock: undefined,
    go: vi.fn(), openItem: vi.fn(), startEdit: null, tab: "overview", focus: null,
  } as unknown as CreditBatchPageContextValue;
  return render(<CreditBatchPageProvider value={value}>{ui}</CreditBatchPageProvider>);
}

describe("marked credit batch page", () => {
  it("shows the single Certified state with the one-line explanation", () => {
    renderWith(<CertifiedState />, { certified: true });
    expect(screen.getByText("Certified")).toBeTruthy();
    expect(screen.getByText(CERTIFIED_MARK_LINE).textContent).toBe("Marked as already certified by hand. noma does not send it to Isometric.");
    expect(screen.queryByText("Removal submitted")).toBeNull();
  });

  it("leaves out the Removals and to-do panels and keeps the template read only", () => {
    renderWith(<CreditBatchOverview />, { certified: true });
    expect(screen.queryByText("Open to-dos")).toBeNull();
    expect(screen.queryByText("Removals")).toBeNull();
    expect(screen.queryByText(/Start a Removal/)).toBeNull();
    expect(screen.getByTestId("template").textContent).toBe("readOnly:true");
    expect(screen.getByText("Batch details")).toBeTruthy();
  });

  it("keeps the to-do panel on an unmarked batch", () => {
    renderWith(<CreditBatchOverview />, { certified: false });
    expect(screen.getByText("Open to-dos")).toBeTruthy();
  });

  it("says on the Removals tab that the batch is in no Removal", () => {
    renderWith(<CreditBatchRemovalsTab />, { certified: true });
    expect(screen.getByText("Not part of any Removal")).toBeTruthy();
    expect(screen.queryByText("removal bar")).toBeNull();
  });

  it("draws the single Certified state in the list's sheet, not the four Isometric steps", () => {
    render(<CreditBatchLifecycleSteps summary={{ certifiedAt: new Date("2026-12-10"), state: null } as never} />);
    expect(screen.getByText("Certified")).toBeTruthy();
    expect(screen.queryByText("Credits issued")).toBeNull();
  });

  it("gives a Certified bar the check an Issued bar has, and a loading bar none", () => {
    expect(renderToStaticMarkup(<StateMark state="certified" size={10} />)).toContain("<svg");
    expect(renderToStaticMarkup(<StateMark state="blocking" size={10} />)).not.toContain("<svg");
  });

  it("uses one lock wording, and none that points to Edit, on the page", () => {
    expect(CERTIFIED_MARK_LOCK_TEXT).toBe("This credit batch is marked as already certified, so only its name and notes can change. Untick Already certified to change the rest.");
    expect(CERTIFIED_MARK_LOCK_TEXT).not.toContain("in Edit");
    expect(CERTIFIED_MARK_READ_ONLY_TEXT).not.toContain("Untick");
  });
});
