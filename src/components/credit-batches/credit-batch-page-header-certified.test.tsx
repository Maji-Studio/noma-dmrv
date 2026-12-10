// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CreditBatchWithRelations } from "@/data-access/credit-batches";
import type { RecordLockView } from "@/lib/record-lock-view";
import { CreditBatchPageProvider, type CreditBatchPageContextValue } from "./credit-batch-page-context";
import { CreditBatchPageHeader } from "./credit-batch-page-header";

vi.mock("next/link", () => ({ default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }));
vi.mock("@/hooks/use-facility-context", () => ({ useFacilityClock: () => ({ timeZone: "UTC", hint: "" }) }));

afterEach(cleanup);

const markLock: RecordLockView = {
  level: "sent", heldBy: [{ kind: "creditBatch", id: "b1", label: "CB-1", facilityId: null }], usedBy: [],
  freeFields: ["name", "siteManagementNotes", "certified"], howToFree: null, returnedBy: [],
};
const sentLock: RecordLockView = { ...markLock, heldBy: [{ kind: "removal", id: "r1", label: "RM-1", facilityId: null }], freeFields: [] };

function renderHeader(lock: RecordLockView, certifiedAt: Date | null) {
  const value = {
    batch: { id: "b1", code: "CB-1", facilityId: "f1", feedstockTypeName: "Maize", startDate: "2026-09-01", endDate: "2026-09-30", certifiedAt } as unknown as CreditBatchWithRelations,
    pageModel: undefined, openItems: { blocking: [], check: [], waiting: [] }, blockingCount: 0, lock,
    startEdit: () => undefined, readOnly: undefined,
  } as unknown as CreditBatchPageContextValue;
  render(<CreditBatchPageProvider value={value}><CreditBatchPageHeader primary={null} onPrimary={vi.fn()} onDelete={vi.fn()} /></CreditBatchPageProvider>);
}

describe("credit batch header", () => {
  it("keeps the Edit button on a marked batch, since unticking is the only way out", () => {
    renderHeader(markLock, new Date("2026-12-10"));
    expect(screen.getByRole("button", { name: "Edit" })).toBeTruthy();
  });

  it("still takes Edit away from a batch a sent Removal holds", () => {
    renderHeader(sentLock, null);
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  });
});
