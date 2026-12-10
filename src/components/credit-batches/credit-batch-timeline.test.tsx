import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { CreditBatchWithRelations } from "@/data-access/credit-batches";
import { CreditBatchTimeline } from "./credit-batch-timeline";

vi.mock("@/hooks/use-certification", () => ({
  useCreditBatchHealthSummaries: () => ({ data: { batch: {
    state: "incomplete", issueCount: 2, checkCount: 1, linesToDecide: 0,
    removalId: "interrupted", removalCode: "RM-26-001", removalStatus: null, removalInterrupted: true, hasSubmittedRemoval: false,
    productionEmissionsClaimedByRemovalCode: null, ghgStatementId: null, ghgStatementStatus: null,
  } } }),
}));
vi.mock("@/hooks/use-credit-batches", () => ({
  useCreditBatchTimelineFacts: () => ({ data: {} }),
}));

it("keeps the interrupted bar's open to-do badge and accessible count", () => {
  const html = renderToStaticMarkup(<CreditBatchTimeline
    facilityId="facility"
    today="2026-08-15"
    onNewBatch={vi.fn()}
    batches={[{
      id: "batch", code: "CB-26-009", facilityId: "facility", name: null,
      feedstockTypeId: "feedstock", feedstockTypeName: "Pine",
      startDate: "2026-08-01", endDate: "2026-08-31",
    } as CreditBatchWithRelations]}
  />);
  expect(html).toContain("Submission interrupted, 3 open to-dos");
  expect(html).toContain('aria-label="3 open to-dos"');
  expect(html).toContain(">3</span>");
});

const narrowBar = (certifiedAt: Date | null) => {
  const html = renderToStaticMarkup(<CreditBatchTimeline
    facilityId="facility"
    today="2026-08-15"
    onNewBatch={vi.fn()}
    batches={[{
      id: "other", code: "CB-26-010", facilityId: "facility", name: null, certifiedAt,
      feedstockTypeId: "feedstock", feedstockTypeName: "Pine",
      startDate: "2026-08-01", endDate: "2026-08-02",
    } as CreditBatchWithRelations]}
  />);
  // The bars follow the legend; the first icon after it is the bar's own (a new-batch slot may follow).
  return { html, barIcons: html.slice(html.indexOf("absolute inset-y-10")).match(/<svg.*?<\/svg>/g) ?? [] };
};

it("shows Certified with its check, not the caret, on a narrow bar, from the batch's own mark and with no health summary", () => {
  const marked = narrowBar(new Date("2026-08-02"));
  const plain = narrowBar(null);
  expect(marked.html).toMatch(/aria-label="[^"]*CB-26-010[^"]*Certified"/);
  // A plain narrow bar draws the caret; the marked one draws a different icon (the check).
  expect(marked.barIcons[0]).not.toBe(plain.barIcons[0]);
  expect(marked.barIcons[0]).toContain("var(--st-off)");
  expect(plain.barIcons[0]).not.toContain("var(--st-off)");
});
