// @vitest-environment jsdom
/** The sources table and the chips tell what the credit batch's Removals send (#1749). */
import { cleanup, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EmissionLineList } from "./emission-line-list";
import { makeEntry, makeLine } from "./emission-line-test-fixtures";
import type { EmissionLine } from "./emission-line-display";
import { formatDayString } from "@/lib/format-utils";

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
    // One record in the group: the link opens that record, not the list.
    const link = table.getByRole("link", { name: "1 delivery. Open delivery" });
    expect(link.textContent).toContain("1 delivery");
    expect(link.getAttribute("href")).toBe("/deliveries?facility=fac&delivery=d1");
    expect(table.getByText("Not in a Removal yet")).toBeTruthy();
    expect(table.getByRole("button", { name: /Metered electricity use emissions|explanation|info/i })).toBeTruthy();
  });

  it("drops the yet on a read-only record", () => {
    renderLines([deliveries({ notHeld: ["d1", "d2"] })], { readOnly: true });
    const table = within(screen.getByRole("table", { name: /Sources of/ }));
    expect(table.getByText("Not in any Removal")).toBeTruthy();
    expect(table.getByRole("link", { name: "2 deliveries. Open deliveries" })).toBeTruthy();
  });

  it("shows the status in place of the count on the collapsed chip, linked to the one record it stands for", () => {
    renderLines([deliveries({ notHeld: ["d1"] })], { expanded: false });
    const chip = screen.getByRole("link", { name: "1 delivery, not in a Removal yet. Open delivery" });
    expect(chip.textContent).toBe("Not in a Removal yet");
    expect(chip.getAttribute("href")).toBe("/deliveries?facility=fac&delivery=d1");
  });

  it("keeps the list link on a collapsed chip whose waiting group holds several records", () => {
    renderLines([deliveries({ notHeld: ["d1", "d2"] })], { expanded: false });
    expect(screen.getByRole("link", { name: "2 deliveries, not in a Removal yet. Open deliveries" })).toBeTruthy();
  });

  it("shows one (i) on the line, with the rule and one sentence per waiting group present", () => {
    const trip = { key: "t1", creditBatchId: "b1", code: "CB-26-001", figure: zero, recordKind: "delivery" as const, recordId: "dl-7", label: "DL-0007", date: "2026-06-15" };
    renderLines([deliveries({ notHeld: ["d1"], awaitingFirstSend: ["d2"], tripsCountedOn: [trip], countedOn: [trip] })]);
    const table = within(screen.getByRole("table", { name: /Sources of/ }));
    expect(table.getAllByRole("button", { name: /^About / })).toHaveLength(1);
  });

  it("keeps a waiting record visible on the collapsed chip while another record is counted elsewhere", () => {
    const other = { creditBatchId: "b1", code: "CB-26-001" };
    renderLines([deliveries({ notHeld: ["d1"], countedOn: [other] })], { expanded: false });
    const chip = screen.getByRole("link", { name: "1 delivery, not in a Removal yet. Open delivery" });
    expect(chip.textContent).toBe("Not in a Removal yet");
    expect(screen.queryByText(/Counted on/)).toBeNull();
  });

  it("puts records no Removal can send between the not-held and awaiting statuses", () => {
    const records = { notHeld: ["d1"], noEligibleRemoval: ["d2", "d3"], awaitingFirstSend: ["d4"] };
    renderLines([deliveries(records)], { expanded: false });
    expect(screen.getByRole("link", { name: "1 delivery, not in a Removal yet. Open delivery" })).toBeTruthy();
    cleanup();
    renderLines([deliveries({ noEligibleRemoval: ["d2", "d3"], awaitingFirstSend: ["d4"] })], { expanded: false });
    expect(screen.getByRole("link", { name: "2 deliveries, in a Removal that cannot send delivery transport. Open deliveries" })).toBeTruthy();
  });

  it("gives deliveries in a Removal that cannot send them their own zero row", () => {
    renderLines([deliveries({ noEligibleRemoval: ["d2"], awaitingFirstSend: ["d3", "d4"] })]);
    const table = within(screen.getByRole("table", { name: /Sources of/ }));
    expect(table.getByText("In a Removal that cannot send delivery transport")).toBeTruthy();
    expect(table.getByText("Counted with the first Removal sent")).toBeTruthy();
    expect(table.getByRole("link", { name: "1 delivery. Open delivery" }).getAttribute("href")).toBe("/deliveries?facility=fac&delivery=d2");
    expect(table.getByRole("link", { name: "2 deliveries. Open deliveries" })).toBeTruthy();
    expect(table.getAllByText("0 t·km")).toHaveLength(2);
  });

  it("words the same group as a fact on a read-only record", () => {
    renderLines([deliveries({ noEligibleRemoval: ["d2"] })], { readOnly: true });
    expect(within(screen.getByRole("table", { name: /Sources of/ })).getByText("In a Removal that does not send delivery transport")).toBeTruthy();
  });
});

describe("mixed rows: own figure, then one row per status group, then trips", () => {
  const trip = { key: "t1", creditBatchId: "b1", code: "CB-26-001", figure: zero, recordKind: "delivery" as const, recordId: "dl-7", label: "DL-0007", date: "2026-06-15" };
  const statusRows = (table: ReturnType<typeof within>) => ({
    notHeld: table.queryAllByText("Not in a Removal yet"),
    awaiting: table.queryAllByText("Counted with the first Removal sent"),
  });

  it.each<[string, { count?: number; figure?: { magnitude: string; unit: string } }]>([
    ["with a local figure", { count: 1, figure: { magnitude: "480", unit: TKM } }],
    ["with no local figure", {}],
  ])("gives each nonempty status group its own count %s", (_name, own) => {
    renderLines([deliveries({ ...own, notHeld: ["d2"], awaitingFirstSend: ["d3", "d4"] })]);
    const table = within(screen.getByRole("table", { name: /Sources of/ }));
    expect(statusRows(table).notHeld).toHaveLength(1);
    expect(statusRows(table).awaiting).toHaveLength(1);
    expect(table.queryAllByRole("link", { name: "1 delivery. Open deliveries" })).toHaveLength(own.count ? 1 : 0);
    expect(table.getByRole("link", { name: "1 delivery. Open delivery" })).toBeTruthy();
    expect(table.getByRole("link", { name: "2 deliveries. Open deliveries" })).toBeTruthy();
    expect(table.getAllByText("0 t·km")).toHaveLength(2);
    expect(table.queryAllByText("480 t·km")).toHaveLength(own.count ? 1 : 0);
  });

  it("keeps status rows beside trips another batch carries", () => {
    renderLines([deliveries({ count: 1, figure: { magnitude: "480", unit: TKM }, notHeld: ["d2"], tripsCountedOn: [trip], countedOn: [trip] })]);
    const table = within(screen.getByRole("table", { name: /Sources of/ }));
    expect(statusRows(table).notHeld).toHaveLength(1);
    expect(table.getAllByText("Counted on")).toHaveLength(1);
    expect(table.getAllByText("0 t·km")).toHaveLength(2);
  });

  it("treats an empty list like a missing one", () => {
    renderLines([deliveries({ count: 1, figure: { magnitude: "480", unit: TKM }, notHeld: [], awaitingFirstSend: [] })]);
    const table = within(screen.getByRole("table", { name: /Sources of/ }));
    expect(statusRows(table).notHeld).toHaveLength(0);
    expect(table.getByText("480 t·km")).toBeTruthy();
  });

  it("names each trip with a linked label and its own date", () => {
    renderLines([deliveries({ figure: null, tripsCountedOn: [trip, { ...trip, key: "t2", recordId: "dl-8", label: "DL-0008", date: "2026-06-20" }], countedOn: [trip] })]);
    const table = within(screen.getByRole("table", { name: /Sources of/ }));
    expect(table.getByRole("link", { name: "DL-0007" }).getAttribute("href")).toBe("/deliveries?facility=fac&delivery=dl-7");
    expect(table.getByRole("link", { name: "DL-0008" })).toBeTruthy();
    expect(table.queryAllByText("Whole credit batch")).toHaveLength(0);
    // Each row carries its own date.
    const rowOf = (name: string) => within(table.getByRole("link", { name }).closest("[role=row]") as HTMLElement);
    expect(rowOf("DL-0007").getAllByText(formatDayString("2026-06-15")).length).toBeGreaterThan(0);
    expect(rowOf("DL-0007").queryByText(formatDayString("2026-06-20"))).toBeNull();
    expect(rowOf("DL-0008").getAllByText(formatDayString("2026-06-20")).length).toBeGreaterThan(0);
    expect(rowOf("DL-0008").queryByText(formatDayString("2026-06-15"))).toBeNull();
  });

  it("keeps a missing local feedstock leg beside another batch's trip, without marking the trip row missing", () => {
    const feedstockTrip = { ...trip, key: "leg1", recordKind: "feedstock" as const, recordId: "fs-1", label: "Intake FS-1" };
    renderLines([makeLine({
      state: "needsReview", contract: contract("feedstock-transport"),
      records: { source: "transportLegs", count: 0, figure: null, hasMissingReadings: true, tripsCountedOn: [feedstockTrip], countedOn: [feedstockTrip] },
    })]);
    const table = within(screen.getByRole("table", { name: /Sources of/ }));
    expect(table.getByText("Not recorded")).toBeTruthy();
    expect(table.getByRole("link", { name: "Intake FS-1" })).toBeTruthy();
    expect(table.getAllByText("0 t·km")).toHaveLength(1);
  });

  it("collapsed, the chip shows the local gap and links to the feedstock records", () => {
    const feedstockTrip = { ...trip, key: "leg1", recordKind: "feedstock" as const, recordId: "fs-1", label: "Intake FS-1" };
    renderLines([makeLine({
      state: "needsReview", contract: contract("feedstock-transport"),
      records: { source: "transportLegs", count: 0, figure: null, hasMissingReadings: true, tripsCountedOn: [feedstockTrip], countedOn: [feedstockTrip] },
    })], { expanded: false });
    const chip = screen.getByRole("link", { name: "Not recorded. Open transport legs" });
    expect(chip.getAttribute("href")).toBe("/feedstock-intake?facility=fac");
    expect(screen.queryByText(/Counted on/)).toBeNull();
  });
});

describe("every counting batch stays linked when the trips cover only some", () => {
  const trip = { key: "t1", creditBatchId: "b1", code: "CB-26-001", figure: zero, recordKind: "delivery" as const, recordId: "dl-1", label: "DL-0001", date: "2026-06-15" };

  it("adds a batch-only Counted on row for each batch the trips do not name", () => {
    renderLines([deliveries({
      figure: null, tripsCountedOn: [trip],
      countedOn: [{ creditBatchId: "b1", code: "CB-26-001" }, { creditBatchId: "b2", code: "CB-26-002" }],
    })]);
    const table = within(screen.getByRole("table", { name: /Sources of/ }));
    expect(table.getAllByRole("link", { name: "Open credit batch CB-26-001" })).toHaveLength(1);
    expect(table.getAllByRole("link", { name: "Open credit batch CB-26-002" })).toHaveLength(1);
    expect(table.getAllByText("Counted on")).toHaveLength(2);
  });
});

describe("waiting rows leave the Date empty", () => {
  it("keeps Whole credit batch on the own row only", () => {
    renderLines([deliveries({ count: 1, figure: { magnitude: "480", unit: TKM }, notHeld: ["d2"] })]);
    const table = within(screen.getByRole("table", { name: /Sources of/ }));
    expect(table.getAllByText("Whole credit batch")).toHaveLength(2);
    cleanup();
    renderLines([deliveries({ notHeld: ["d2"] })]);
    expect(within(screen.getByRole("table", { name: /Sources of/ })).queryByText("Whole credit batch")).toBeNull();
  });
});

describe("applications no Removal holds, loader-shaped", () => {
  const margin = (records: Partial<NonNullable<EmissionLine["records"]>>) => makeLine({
    state: "filled", contract: contract("safety-margin"),
    records: { source: "applications", count: 0, figure: { magnitude: "0", unit: "kg" }, producedDryMass: { magnitude: "5000", unit: "kg" }, ...records },
  });

  it("zero held: one row with the caption and the not-held status", () => {
    renderLines([margin({ notHeld: ["a1", "a2"] })]);
    const table = within(screen.getByRole("table", { name: /Sources of/ }));
    expect(table.getByText("of 5,000 kg produced")).toBeTruthy();
    expect(table.getByText("Not in a Removal yet")).toBeTruthy();
    expect(table.getByRole("link", { name: "2 applications. Open applications" })).toBeTruthy();
  });

  it("partly held: the own row keeps the caption, a zero row names the rest", () => {
    renderLines([margin({ count: 2, figure: { magnitude: "2000", unit: "kg" }, notHeld: ["a3"] })]);
    const table = within(screen.getByRole("table", { name: /Sources of/ }));
    expect(table.getAllByText("of 5,000 kg produced")).toHaveLength(1);
    expect(table.getByText("2,000 kg")).toBeTruthy();
    expect(table.getByText("0 kg")).toBeTruthy();
    expect(table.getByRole("link", { name: "1 application. Open application" })).toBeTruthy();
    expect(table.getByRole("link", { name: "2 applications. Open applications" })).toBeTruthy();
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

  it("origin row: Counted on names the elected batch, the destination names the Removal alone", () => {
    renderLines([makeLine({ entries: [entry({
      countedOn: { creditBatchId: "b9", code: "CB-26-009" },
      carry: { receiver: { removalId: "rm", removalCode: "RM-26-010", creditBatchCodes: ["CB-26-009"], creditBatchIds: ["b9"], anotherCreditBatch: true }, waitingReason: null },
    })] })]);
    const table = within(screen.getByRole("table", { name: /Sources of/ }));
    expect(table.getAllByText("Counted on")).toHaveLength(1);
    expect(table.getAllByRole("link", { name: "Open credit batch CB-26-009" })).toHaveLength(1);
    expect(table.getByText(/Goes into/).textContent).toBe("Goes into RM-26-010.");
  });

  it("origin row: a two-batch receiver links only the batch that counts, whatever the code order", () => {
    renderLines([makeLine({ entries: [entry({
      countedOn: { creditBatchId: "b3", code: "CB-26-003" },
      carry: { receiver: { removalId: "rm", removalCode: "RM-26-010", creditBatchCodes: ["CB-26-002", "CB-26-003"], creditBatchIds: ["b2", "b3"], anotherCreditBatch: true }, waitingReason: null },
    })] })]);
    const table = within(screen.getByRole("table", { name: /Sources of/ }));
    expect(table.getAllByText("Counted on")).toHaveLength(1);
    expect(table.getByRole("link", { name: "Open credit batch CB-26-003" })).toBeTruthy();
    expect(table.queryByText("CB-26-002")).toBeNull();
    expect(table.getByText(/Goes into/).textContent).toBe("Goes into RM-26-010.");
  });

  it("stopped origin row: keeps the Counted on link to the batch that carries the entry", () => {
    renderLines([makeLine({ entries: [entry({ counts: false, countedOn: { creditBatchId: "b9", code: "CB-26-009" } })] })]);
    const table = within(screen.getByRole("table", { name: /Sources of/ }));
    expect(table.getByText("Counted on")).toBeTruthy();
    expect(table.getByRole("link", { name: "Open credit batch CB-26-009" }).getAttribute("href")).toContain("/b9");
  });

  it("stopped row: links the batch the entry was recorded on", () => {
    renderLines([makeLine({ entries: [entry({ counts: false, carriedFromBatchId: "b1", carriedFromBatchCode: "CB-26-001" })] })]);
    const table = within(screen.getByRole("table", { name: /Sources of/ }));
    expect(table.getByText("Recorded on")).toBeTruthy();
    expect(table.getByRole("link", { name: "Open credit batch CB-26-001" }).getAttribute("href")).toContain("/b1");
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

  it("waiting after claim with no destination or reason: the plain status, read-only worded without yet", () => {
    // A partial-batch shape: only the flag and the recorded amount, nothing about where it goes.
    const waiting = () => [makeLine({ entries: [entry({ waitingAfterClaim: true })] })];
    renderLines(waiting());
    let table = within(screen.getByRole("table", { name: /Sources of/ }));
    expect(table.getByText("0 kWh")).toBeTruthy();
    expect(table.getByText("120 kWh recorded")).toBeTruthy();
    expect(table.getByText("Not in a Removal yet")).toBeTruthy();
    cleanup();
    renderLines(waiting(), { readOnly: true });
    table = within(screen.getByRole("table", { name: /Sources of/ }));
    expect(table.getByText("Not in any Removal")).toBeTruthy();
  });

  it("stopped row that is also waiting: keeps the recorded reading struck through and the wait status", () => {
    renderLines([makeLine({ entries: [entry({ counts: false, waitingAfterClaim: true })] })]);
    const table = within(screen.getByRole("table", { name: /Sources of/ }));
    expect(table.getByText("120 kWh").closest("[role=cell]")?.className).toContain("line-through");
    expect(table.queryByText("0 kWh")).toBeNull();
    expect(table.getByText("Not in a Removal yet")).toBeTruthy();
    expect(table.getByText(/Stopped counting after a template change/)).toBeTruthy();
  });

  it("stopped row counted on another batch: keeps the recorded reading, no wait status", () => {
    renderLines([makeLine({ entries: [entry({ counts: false, countedOn: { creditBatchId: "b9", code: "CB-26-009" } })] })]);
    const table = within(screen.getByRole("table", { name: /Sources of/ }));
    expect(table.getByText("120 kWh").closest("[role=cell]")?.className).toContain("line-through");
    expect(table.queryByText("Not in a Removal yet")).toBeNull();
  });

  it("stopped waiting row, read-only: the read-only wait wording", () => {
    renderLines([makeLine({ entries: [entry({ counts: false, waitingAfterClaim: true })] })], { readOnly: true });
    expect(within(screen.getByRole("table", { name: /Sources of/ })).getByText("Not in any Removal")).toBeTruthy();
  });
});
