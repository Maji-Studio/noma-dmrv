// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ certifiedAt: null as Date | null, batchRefreshFailed: false, props: vi.fn(), retry: vi.fn() }));

vi.mock("./credit-batch-page-context", () => ({
  useCreditBatchPage: () => ({
    batch: { id: "b1", facilityId: "f1", code: "CB-1", startDate: "2026-09-01", endDate: null, certifiedAt: state.certifiedAt, co2eStoredPreview: { co2eStoredTonnes: 4, missingInputs: [], heldCo2eStoredTonnes: 4, notInRemoval: { applicationIds: [], co2eStoredTonnes: 0 } } },
    batchRefreshFailed: state.batchRefreshFailed,
    retryBatch: state.retry,
    retryingBatch: false,
    canManage: true,
    readOnly: undefined,
    facilityTimeZone: undefined,
  }),
}));
vi.mock("@/components/emissions/batch-emissions", () => ({ BatchEmissions: (props: unknown) => { state.props(props); return null; } }));
vi.mock("@/components/emissions/allocation", () => ({ EmissionAllocationSection: () => null }));

import { CreditBatchEmissionsTab } from "./credit-batch-emissions-tab";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("CreditBatchEmissionsTab", () => {
  it("hands the stored CO₂e to the chart while the batch is current", () => {
    state.batchRefreshFailed = false;
    render(<CreditBatchEmissionsTab />);
    expect(state.props).toHaveBeenCalledWith(expect.objectContaining({ co2eStored: { tonnes: 4, gap: null, notInRemoval: null } }));
  });

  it("reads entries as read-only but leaves comments open on a marked batch", () => {
    state.batchRefreshFailed = false;
    state.certifiedAt = new Date("2026-12-10");
    render(<CreditBatchEmissionsTab />);
    expect(state.props).toHaveBeenCalledWith(expect.objectContaining({ readOnly: true, commentsOpen: true }));
    state.certifiedAt = null;
    cleanup();
    render(<CreditBatchEmissionsTab />);
    expect(state.props).toHaveBeenLastCalledWith(expect.objectContaining({ readOnly: false, commentsOpen: false }));
  });

  it("hands over no stored CO₂e, so the chart and its net stay hidden, after a failed batch refresh", () => {
    state.batchRefreshFailed = true;
    render(<CreditBatchEmissionsTab />);
    expect(state.props).toHaveBeenCalledWith(expect.objectContaining({ co2eStored: undefined, batchRefreshError: { retry: state.retry, busy: false } }));
  });
});
