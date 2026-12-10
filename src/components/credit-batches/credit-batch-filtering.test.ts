import { describe, expect, it } from "vitest";
import type { CreditBatchWithRelations } from "@/data-access/credit-batches";
import {
  filterCreditBatches,
  readinessErrorWithholdsResults,
  readinessErrorMessage,
  readinessWarningShown,
} from "./credit-batch-filtering";

const batches = [
  {
    id: "batch-hardwood",
    code: "CB-HARDWOOD",
    startDate: "2026-05-01",
    endDate: "2026-05-31",
    feedstockTypeId: "hardwood",
    feedstockTypeName: "Hardwood chips",
  },
  {
    id: "batch-straw",
    code: "CB-STRAW",
    startDate: "2026-06-10",
    endDate: "2026-06-20",
    feedstockTypeId: "straw",
    feedstockTypeName: "Wheat straw",
  },
] as CreditBatchWithRelations[];

const healthStates = {
  "batch-hardwood": "ready" as const,
  "batch-straw": "incomplete" as const,
};

describe("filterCreditBatches", () => {
  it("searches batch codes and feedstock names case-insensitively", () => {
    const byCode = filterCreditBatches(batches, healthStates, {
      search: "hardwood",
      startDate: "",
      endDate: "",
      feedstockTypeIds: [],
      readiness: "all",
    });
    const byFeedstock = filterCreditBatches(batches, healthStates, {
      search: "WHEAT",
      startDate: "",
      endDate: "",
      feedstockTypeIds: [],
      readiness: "all",
    });

    expect(byCode.map((batch) => batch.id)).toEqual(["batch-hardwood"]);
    expect(byFeedstock.map((batch) => batch.id)).toEqual(["batch-straw"]);
  });

  it("also finds a batch by its name", () => {
    const named = batches.map((batch) => batch.id === "batch-straw" ? { ...batch, name: "September maize" } : batch);
    const result = filterCreditBatches(named, healthStates, {
      search: "maize", startDate: "", endDate: "", feedstockTypeIds: [], readiness: "all",
    });
    expect(result.map((batch) => batch.id)).toEqual(["batch-straw"]);
  });

  it("uses production-window overlap for date bounds", () => {
    const result = filterCreditBatches(batches, healthStates, {
      startDate: "2026-05-15",
      endDate: "2026-06-12",
      feedstockTypeIds: [],
      readiness: "all",
    });

    expect(result.map((batch) => batch.id)).toEqual([
      "batch-hardwood",
      "batch-straw",
    ]);
  });

  it("matches any selected feedstock", () => {
    const result = filterCreditBatches(batches, healthStates, {
      startDate: "",
      endDate: "",
      feedstockTypeIds: ["straw"],
      readiness: "all",
    });

    expect(result.map((batch) => batch.id)).toEqual(["batch-straw"]);
  });

  it("filters on certification readiness", () => {
    const result = filterCreditBatches(batches, healthStates, {
      startDate: "",
      endDate: "",
      feedstockTypeIds: [],
      readiness: "needs_attention",
    });

    expect(result.map((batch) => batch.id)).toEqual(["batch-straw"]);
  });
});

describe("readinessErrorWithholdsResults", () => {
  const error = new Error("readiness unavailable");

  it("keeps the loaded list available when readiness is not filtering it", () => {
    expect(readinessErrorWithholdsResults("all", error)).toBe(false);
  });

  it("blocks when an active readiness filter cannot be evaluated", () => {
    expect(readinessErrorWithholdsResults("ready", error)).toBe(true);
    expect(readinessErrorWithholdsResults("needs_attention", error)).toBe(true);
  });

  it("directs operators to clear an unevaluable active filter", () => {
    expect(readinessErrorMessage("ready")).toContain(
      "Clear the data-status filter",
    );
  });
});

describe("filterCreditBatches certified filter", () => {
  const filters = { startDate: "", endDate: "", feedstockTypeIds: [], readiness: "certified" as const };
  const marked = [{ ...batches[0], certifiedAt: new Date("2026-12-10") }, { ...batches[1], certifiedAt: null }] as CreditBatchWithRelations[];

  it("matches the batch's own mark with no health summary at all", () => {
    expect(filterCreditBatches(marked, {}, filters).map((batch) => batch.id)).toEqual(["batch-hardwood"]);
  });

  it("is not withheld while readiness failed, unlike Ready and Needs attention", () => {
    const failure = new Error("boom");
    expect(readinessErrorWithholdsResults("certified", failure)).toBe(false);
    expect(readinessErrorWithholdsResults("ready", failure)).toBe(true);
    expect(readinessErrorWithholdsResults("needs_attention", failure)).toBe(true);
  });

  it("leaves a marked batch out of Needs attention and Ready for submission", () => {
    const states = { "batch-hardwood": null, "batch-straw": "incomplete" as const };
    expect(filterCreditBatches(marked, states, { ...filters, readiness: "needs_attention" }).map((batch) => batch.id)).toEqual(["batch-straw"]);
    expect(filterCreditBatches(marked, states, { ...filters, readiness: "ready" })).toEqual([]);
  });

  it("shows no missing-status warning while Certified is selected", () => {
    const failure = new Error("boom");
    expect(readinessWarningShown("certified", failure)).toBe(false);
    expect(readinessWarningShown("all", failure)).toBe(true);
    expect(readinessWarningShown("all", null)).toBe(false);
  });

  it("keeps a marked batch out of Ready and Needs attention even with a stale summary, and in All and Certified", () => {
    const stale = { "batch-hardwood": "ready" as const, "batch-straw": "incomplete" as const };
    const markedBoth = marked.map((batch) => ({ ...batch, certifiedAt: new Date("2026-12-10") })) as CreditBatchWithRelations[];
    expect(filterCreditBatches(markedBoth, stale, { ...filters, readiness: "ready" })).toEqual([]);
    expect(filterCreditBatches(markedBoth, stale, { ...filters, readiness: "needs_attention" })).toEqual([]);
    expect(filterCreditBatches(markedBoth, stale, { ...filters, readiness: "all" })).toHaveLength(2);
    expect(filterCreditBatches(markedBoth, stale, filters)).toHaveLength(2);
  });
});
