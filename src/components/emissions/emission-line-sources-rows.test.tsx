// @vitest-environment jsdom
/** The sources table and the chips tell what the credit batch's Removals send (#1749). */
import { cleanup, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EmissionLineList } from "./emission-line-list";
import { makeEntry, makeLine } from "./emission-line-test-fixtures";
import type { EmissionLine } from "./emission-line-display";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => "/emissions/cb" }));
vi.mock("@/hooks/use-emission-line-comments", () => ({
  useSetEmissionLineComment: () => ({ isPending: false, mutateAsync: vi.fn() }),
  useDeleteEmissionLineComment: () => ({ isPending: false, mutateAsync: vi.fn() }),
}));
vi.mock("@/hooks/use-emission-entries", () => ({ useConfirmEmissionEntry: () => ({ isPending: false, mutateAsync: vi.fn() }) }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn() }) }));

const SCOPE = { facilityId: "fac", creditBatchId: "cb" };
const TKM = "km * tonne";
const zero = { magnitude: "0", unit: TKM };
const contract = (automaticSource: string) => ({ scope: "operating", automaticSource, entryPolicy: "additive", origin: "reviewed" }) as EmissionLine["contract"];

function renderLines(lines: EmissionLine[], { expanded = true, readOnly = false } = {}) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <EmissionLineList
        lines={lines}
        grouped
        scope={SCOPE}
        actions={{ readOnly, toggle: vi.fn(), form: vi.fn(), comment: vi.fn(), editingComment: vi.fn(), deleteEntry: vi.fn() }}
        expanded={new Set(expanded ? lines.map((line) => line.componentId) : [])}
        editingCommentId={null}
        undo={null}
        filterLabel={null}
        onClearFilter={vi.fn()}
      />
    </QueryClientProvider>,
  );
}

const deliveries = (records: Partial<NonNullable<EmissionLine["records"]>>) =>
  makeLine({ state: "filled", contract: contract("delivery-transport"), records: { source: "deliveries", count: 0, figure: zero, ...records } });

afterEach(cleanup);

describe("records rows that no Removal holds", () => {
  it("keeps the count in the link and shows the status beside it, with the hint behind an (i)", () => {
    renderLines([deliveries({ notHeld: ["d1"] })]);
    const table = within(screen.getByRole("table", { name: /Sources of/ }));
    expect(table.getByRole("link", { name: "1 delivery, not in a Removal yet. Open deliveries" }).textContent).toContain("1 delivery");
    expect(table.getByText("Not in a Removal yet")).toBeTruthy();
    expect(table.getByRole("button", { name: /Metered electricity use emissions|explanation|info/i })).toBeTruthy();
  });

  it("drops the yet on a read-only record", () => {
    renderLines([deliveries({ notHeld: ["d1", "d2"] })], { readOnly: true });
    const table = within(screen.getByRole("table", { name: /Sources of/ }));
    expect(table.getByText("Not in any Removal")).toBeTruthy();
    expect(table.getByRole("link", { name: "2 deliveries, not in any Removal. Open deliveries" })).toBeTruthy();
  });

  it("shows the status in place of the count on the collapsed chip", () => {
    renderLines([deliveries({ notHeld: ["d1"] })], { expanded: false });
    const chip = screen.getByRole("link", { name: "1 delivery, not in a Removal yet. Open deliveries" });
    expect(chip.textContent).toBe("Not in a Removal yet");
  });
});

describe("one Counted on row per trip another credit batch carries", () => {
  const trips = [
    { key: "t1", creditBatchId: "b1", code: "CB-26-001", figure: zero },
    { key: "t2", creditBatchId: "b1", code: "CB-26-001", figure: zero },
    { key: "t3", creditBatchId: "b2", code: "CB-26-002", figure: zero },
  ].map(trip => ({ ...trip, recordKind: "delivery" as const, recordId: trip.key, label: "DL-" + trip.key, date: "2026-06-15" }));

  it("lists each trip with its own zero, even with no local reading, beside the batch's own row", () => {
    renderLines([deliveries({
      count: 1, figure: { magnitude: "480", unit: TKM }, tripsCountedOn: trips,
      countedOn: [{ creditBatchId: "b1", code: "CB-26-001" }, { creditBatchId: "b2", code: "CB-26-002" }],
    })]);
    const table = within(screen.getByRole("table", { name: /Sources of/ }));
    expect(table.getAllByText("Counted on")).toHaveLength(3);
    expect(table.getAllByRole("link", { name: "Open credit batch CB-26-001" })).toHaveLength(2);
    expect(table.getAllByText("0 t·km")).toHaveLength(3);
    expect(table.getAllByText("480 t·km").length).toBeGreaterThan(0);
  });

  it("keeps the zero when the batch has no figure of its own", () => {
    renderLines([deliveries({ figure: null, tripsCountedOn: [trips[0]], countedOn: [trips[0]] })]);
    const table = within(screen.getByRole("table", { name: /Sources of/ }));
    expect(table.getByText("0 t·km")).toBeTruthy();
    expect(table.getByRole("link", { name: "Open credit batch CB-26-001" })).toBeTruthy();
  });
});

describe("safety margin with a known zero held", () => {
  it("shows 0 kg and the produced caption", () => {
    renderLines([makeLine({
      state: "filled", contract: contract("safety-margin"),
      records: { source: "applications", count: 2, figure: { magnitude: "0", unit: "kg" }, producedDryMass: { magnitude: "5000", unit: "kg" } },
    })]);
    const table = within(screen.getByRole("table", { name: /Sources of/ }));
    expect(table.getByText("0 kg")).toBeTruthy();
    expect(table.getByText("of 5,000 kg produced")).toBeTruthy();
  });
});

describe("manual entries another credit batch counts", () => {
  const entry = (overrides: Record<string, unknown>) => makeEntry({
    values: [{ inputKey: "energy", magnitude: "120", unit: "kWh", massDistanceDetail: null }],
    total: { magnitude: "0", unit: "kWh" },
    ...overrides,
  } as never);

  it("origin row: 0, no mass x distance detail, and one line naming the batch", () => {
    renderLines([makeLine({ entries: [entry({
      countedOn: { creditBatchId: "b9", code: "CB-26-009" },
      values: [{ inputKey: "m", magnitude: "50", unit: "t·km", massDistanceDetail: { mass: { magnitude: "5", unit: "tonne" }, distance: { magnitude: "10", unit: "km" } } }],
      total: { magnitude: "0", unit: "t·km" },
    })] })]);
    const table = within(screen.getByRole("table", { name: /Sources of/ }));
    expect(table.getByText("0 t·km")).toBeTruthy();
    expect(table.queryByText(/×/)).toBeNull();
    expect(table.getAllByText("Counted on")).toHaveLength(1);
    expect(table.getByRole("link", { name: "Open credit batch CB-26-009" })).toBeTruthy();
  });

  it("origin row: the destination line alone when it already names the batch", () => {
    renderLines([makeLine({ entries: [entry({
      countedOn: { creditBatchId: "b9", code: "CB-26-009" },
      carry: { receiver: { removalId: "rm", removalCode: "RM-26-010", creditBatchCodes: ["CB-26-009"], creditBatchIds: ["b9"], anotherCreditBatch: true }, waitingReason: null },
    })] })]);
    const table = within(screen.getByRole("table", { name: /Sources of/ }));
    expect(table.queryByText("Counted on")).toBeNull();
    expect(table.getAllByRole("link", { name: "CB-26-009" })).toHaveLength(1);
  });

  it("receiving row: Recorded on the origin batch, no self-pointing destination", () => {
    renderLines([makeLine({ entries: [entry({
      carriedFromBatchId: "b1", carriedFromBatchCode: "CB-26-001", total: { magnitude: "120", unit: "kWh" },
      carry: { receiver: { removalId: "rm", removalCode: "RM-26-010", creditBatchCodes: ["CB-26-002"], creditBatchIds: ["cb"], anotherCreditBatch: false }, waitingReason: null },
    })] })]);
    const table = within(screen.getByRole("table", { name: /Sources of/ }));
    expect(table.getByText("Recorded on")).toBeTruthy();
    expect(table.getByRole("link", { name: /CB-26-001/ }).getAttribute("href")).toContain("/b1");
    expect(table.queryByText(/Goes into/)).toBeNull();
  });

  it("waiting after claim: 0 with the recorded amount as detail, status line kept", () => {
    renderLines([makeLine({ entries: [entry({ waitingAfterClaim: true, carry: { receiver: null, waitingReason: "noDraft" } })] })]);
    const table = within(screen.getByRole("table", { name: /Sources of/ }));
    expect(table.getByText("0 kWh")).toBeTruthy();
    expect(table.getByText("120 kWh recorded")).toBeTruthy();
    expect(table.getByText(/Waiting for a Removal\./)).toBeTruthy();
  });
});
