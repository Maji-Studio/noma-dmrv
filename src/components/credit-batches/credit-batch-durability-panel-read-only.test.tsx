// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CreditBatchDurabilityPanel } from "./credit-batch-durability-panel";

vi.mock("next/link", () => ({ default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }));
const summary = vi.hoisted(() => ({ value: { sampleCount: 0 } as Record<string, unknown> }));
vi.mock("@/hooks/use-certification", () => ({ useBatchDurabilitySummary: () => ({ data: summary.value, isLoading: false, error: null }) }));
vi.mock("@/components/certification/durability-readiness", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/certification/durability-readiness")>()),
  DurabilityReadinessSignals: () => <p data-testid="durability-readiness-signals">needs 3</p>,
}));

afterEach(cleanup);

describe("durability panel empty state", () => {
  it("H9: states the fact alone when the batch cannot record Samples", () => {
    render(<CreditBatchDurabilityPanel creditBatchId="cb" facilityId="fac" canRecord={false} />);
    expect(screen.getByText("Lab Samples recorded for this credit batch appear here.")).toBeTruthy();
    expect(screen.queryByText(/Record at least three/)).toBeNull();
    expect(screen.queryByRole("link", { name: /Record a Sample/ })).toBeNull();
  });
  it("keeps the guidance for an editable batch", () => {
    render(<CreditBatchDurabilityPanel creditBatchId="cb" facilityId="fac" />);
    expect(screen.getByText(/Record at least three/)).toBeTruthy();
  });
});

describe("durability panel with Samples on a marked batch", () => {
  it("keeps the Sample history and drops the readiness prompts and the record action", () => {
    summary.value = { sampleCount: 3, replicates: [], submitted: { hToCorg: null, totalCarbonPercent: null, inorganicCarbonPercent: null, productMassKg: 0 } };
    render(<CreditBatchDurabilityPanel creditBatchId="cb" facilityId="fac" canRecord={false} showReadiness={false} />);
    expect(screen.queryByTestId("durability-readiness-signals")).toBeNull();
    expect(screen.queryByRole("link", { name: /Record/ })).toBeNull();
    expect(screen.getByText("View chemistry details")).toBeTruthy();
    cleanup();
    render(<CreditBatchDurabilityPanel creditBatchId="cb" facilityId="fac" />);
    expect(screen.getByTestId("durability-readiness-signals")).toBeTruthy();
  });

  it("does not label a hand-marked batch's figures as submitted", () => {
    summary.value = { sampleCount: 3, replicates: [], submitted: { hToCorg: null, totalCarbonPercent: null, inorganicCarbonPercent: null, productMassKg: 0 } };
    render(<CreditBatchDurabilityPanel creditBatchId="cb" facilityId="fac" canRecord={false} showReadiness={false} submitted={false} />);
    expect(screen.queryByText(/Submitted to registry/)).toBeNull();
    expect(screen.getByText("Chemistry of the Samples (mean ± s.d.)")).toBeTruthy();
    cleanup();
    render(<CreditBatchDurabilityPanel creditBatchId="cb" facilityId="fac" />);
    expect(screen.getByText(/Submitted to registry/)).toBeTruthy();
  });
});
