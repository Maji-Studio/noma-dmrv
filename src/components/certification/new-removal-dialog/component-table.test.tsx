// @vitest-environment jsdom
import { ENTRY_FILE_MISSING_INSTRUCTION } from "@/lib/certification/emission-entry-messages";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MemberCreditBatch } from "@/fn/certification/certify-context";

vi.mock("next/link", () => ({
  default: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a>,
}));
vi.mock("@/components/ui/tooltip", () => ({
  InfoHint: ({ label }: { label?: string }) => <button type="button" aria-label={label} />,
}));
vi.mock("@/hooks/use-documents", () => ({ useDocumentsForEntity: () => ({ data: [] }) }));

import { ComponentTable } from "./component-table";
import {
  buildComponentTable,
  componentRows,
  ESTIMATE_POINTER,
  SENT_SOURCE,
  type ComponentTableInput,
} from "./component-table-model";

const BATCH_A = { id: "batch-a", code: "CB-26-001", startDate: "2026-07-01", endDate: "2026-07-31", appliedDryWeightTons: 12.4 } as MemberCreditBatch;
const BATCH_B = { id: "batch-b", code: "CB-26-002", startDate: "2026-08-01", endDate: "2026-08-31", appliedDryWeightTons: 9.8 } as MemberCreditBatch;
const BLOCK_MESSAGE = ENTRY_FILE_MISSING_INSTRUCTION;

function entry(overrides: Record<string, unknown>) {
  return { id: "e1", kind: "value", counts: true, documentCount: 0, hasEvidence: false, total: null, componentId: "x", ...overrides };
}
function line(overrides: Record<string, unknown>) {
  return {
    componentId: "x", displayName: "Component", groupKey: "g", groupName: "Group",
    state: "empty", records: null, automaticFigure: null, entries: [], total: null, ...overrides,
  };
}
function binding(componentId: string, wireMagnitude: number, wireUnit: string, kind = "monitored") {
  return { componentId, componentBlueprintKey: "b", inputKey: "i", binding: kind, wireMagnitude, wireUnit };
}
function review(bindings: unknown[], omittedComponentIds: string[] = []) {
  return { bindings, omittedComponentIds, memberCreditBatches: [{ id: "batch-a", code: "CB-26-001" }] } as never;
}
// What the server returns when a line blocker or an unbindable input stops the compile.
const EMPTY_REVIEW = { bindings: [], memberCreditBatches: [], omittedComponentIds: [], intendedPostTargets: [], pendingSourceCount: 0 } as never;
const HERE = { creditBatchId: "batch-a", creditBatchCode: "CB-26-001", claimingRemovalId: null, claimingRemovalCode: null, contribution: "production-and-delivery" } as const;
const EARLIER = { creditBatchId: "batch-b", creditBatchCode: "CB-26-002", claimingRemovalId: "rm-3", claimingRemovalCode: "RM-26-003", contribution: "delivery-only" } as const;

function input(lines: unknown[][], overrides: Partial<ComponentTableInput> = {}): ComponentTableInput {
  const batches = [BATCH_A, BATCH_B].slice(0, lines.length);
  return {
    batches,
    linesByBatchId: Object.fromEntries(batches.map((batch, index) => [batch.id, lines[index]])) as never,
    review: null,
    isLoading: false,
    ledger: { claims: [HERE], inputs: [] },
    facilityId: "facility-1",
    ...overrides,
  };
}

const LINES = [
  line({
    componentId: "auto", displayName: "Metered electricity", state: "filled",
    records: { source: "productionRuns", count: 3, figure: { magnitude: "72", unit: "kWh" } },
    automaticFigure: { magnitude: "72", unit: "kWh" },
  }),
  line({
    componentId: "manual", displayName: "Staff travel", state: "filled",
    entries: [entry({ id: "e1", documentCount: 2 }), entry({ id: "e2", documentCount: 1 })],
  }),
  line({ componentId: "zero", displayName: "Pyrolyzer CO", state: "confirmedZero", entries: [entry({ id: "z1", kind: "zero" })] }),
];
const REVIEW = review([binding("auto", 72, "kWh"), binding("manual", 30, "L"), binding("zero", 0, "kWh")]);

afterEach(cleanup);

describe("componentRows", () => {
  it("names the sources, the figures the review sends and the files of the entries sent", () => {
    const rows = componentRows(input([LINES], { review: REVIEW }));
    expect(rows.map((row) => row.source)).toEqual([SENT_SOURCE.automatic, "2 manual entries", SENT_SOURCE.zero]);
    expect(rows.map((row) => row.figure?.text)).toEqual(["72 kWh", "30 L", "0 kWh"]);
    expect(rows.map((row) => row.fileCount)).toEqual([0, 3, 0]);
    expect(rows[1].fileEntryIds).toEqual(["e1", "e2"]);
    expect(rows.every((row) => row.state === "included")).toBe(true);
  });

  it("shows only what this Removal sends when a batch has more automatic records than the Removal includes", () => {
    const lines = [line({
      componentId: "ship", displayName: "Biochar transport", state: "filled",
      records: { source: "deliveries", count: 2, figure: { magnitude: "100", unit: "tonne * km" } },
      automaticFigure: { magnitude: "100", unit: "tonne * km" },
    })];
    const [row] = componentRows(input([lines], { review: review([binding("ship", 40, "t·km")]) }));
    expect(row.figure?.text).toBe("40 t·km");
  });

  it("shows quantities from records, not the emission factors fixed beside them in the template", () => {
    const [row] = componentRows(input([[line({ componentId: "ship", state: "filled" })]], {
      review: review([binding("ship", 0.272, "kgCO2e/kilometer/metric_ton", "fixed"), binding("ship", 40, "t·km")]),
    }));
    expect(row.figure?.text).toBe("40 t·km");
  });

  it("points the sequestration component to the estimate, quietly, with Samples as its source", () => {
    const [row] = componentRows(input([[line({ componentId: "seq", contract: { automaticSource: "sequestration" } })]], { review: review([]) }));
    expect(row.source).toBe(SENT_SOURCE.samples);
    expect(row.figure).toEqual({ text: ESTIMATE_POINTER, quiet: true });
  });

  it("adds the entries of several batches into one row for the Removal", () => {
    const rows = componentRows(input([
      [line({ componentId: "t", displayName: "Travel", state: "filled", entries: [entry({ id: "a", documentCount: 1 })] })],
      [line({ componentId: "t", displayName: "Travel", state: "filled", entries: [entry({ id: "b", documentCount: 2 })] })],
    ], { review: review([binding("t", 5, "L")]) }));
    expect(rows).toHaveLength(1);
    expect(rows[0].source).toBe("2 manual entries");
    expect(rows[0].fileCount).toBe(3);
  });

  it("leaves the figure out for a component with manual entries and no source-mapped ledger reason", () => {
    const [row] = componentRows(input([[line({
      componentId: "lab", displayName: "Samples to lab", state: "filled",
      entries: [entry({ id: "s1", documentCount: 1 })],
    })]], {
      review: review([]),
      ledger: { claims: [HERE], inputs: [
        { id: "in-lab", component: "Samples to lab", input: "Mass and distance", magnitude: null, unit: "t·km", missingReason: "Recorded legs cannot be summed" },
      ] },
    }));
    expect(row.source).toBe("1 manual entry");
    expect(row.figure).toBeNull();
  });

  describe("blocked, sent earlier and included with no figure read differently", () => {
    it("a blocked component says what to do and where, whatever its recorded zero, and shows no figure", () => {
      const lines = [[line({ componentId: "ok" })], [line({
        componentId: "lab", displayName: "Lab electricity", state: "confirmedZero",
        blocker: { code: "entryMissingEvidence", message: BLOCK_MESSAGE, fixTarget: "emissions", lineRef: { componentId: "lab", displayName: "Lab electricity" } },
      })]];
      const rows = componentRows(input(lines, { review: EMPTY_REVIEW }));
      const lab = rows.find((row) => row.componentId === "lab")!;
      expect(lab.state).toBe("blocked");
      expect(lab.figure).toBeNull();
      expect(lab.blocked?.items).toEqual([{
        message: BLOCK_MESSAGE,
        batchCodes: ["CB-26-002"],
        fixes: [{ label: "Review emissions", href: expect.stringContaining("batch-b"), batchCode: "CB-26-002" }],
      }]);
    });

    it("keeps every distinct blocker of one component, each with its own batch and fix", () => {
      const blocker = (message: string, fixTarget: string) => ({ code: "lineNeedsReview", message, fixTarget, lineRef: { componentId: "lab", displayName: "Lab electricity" } });
      const rows = componentRows(input([
        [line({ componentId: "lab", displayName: "Lab electricity", state: "missingEvidence", blocker: blocker(BLOCK_MESSAGE, "emissions") })],
        [line({ componentId: "lab", displayName: "Lab electricity", state: "needsReview", blocker: blocker("Enter the values again for the current component.", "emissions") })],
      ], { review: EMPTY_REVIEW }));
      expect(rows).toHaveLength(1);
      expect(rows[0].blocked?.items.map((item) => [item.message, item.batchCodes])).toEqual([
        [BLOCK_MESSAGE, ["CB-26-001"]],
        ["Enter the values again for the current component.", ["CB-26-002"]],
      ]);
      expect(rows[0].blocked?.items.every((item) => item.fixes.length === 1)).toBe(true);
    });

    it("an unbindable component is blocked and links to the Removal templates", () => {
      const [row] = componentRows(input([[line({ componentId: "u", state: "filled" })]], {
        review: EMPTY_REVIEW, unbindableComponentIds: new Set(["u"]),
      }));
      expect(row.state).toBe("blocked");
      expect(row.blocked?.items[0].message).toContain("noma cannot submit");
      expect(row.blocked?.items[0].fixes[0].href).toContain("/settings/removal-templates");
    });

    it("a production component left out because every batch's production was claimed earlier reads Sent earlier", () => {
      const [row] = componentRows(input([[line({ componentId: "prod", state: "filled", contract: { automaticSource: "run-electricity" } })]], {
        review: review([binding("prod", 5, "kWh")], ["prod"]),
        ledger: { claims: [EARLIER], inputs: [] },
      }));
      expect(row.state).toBe("earlier");
      expect(row.figure).toBeNull();
      expect(row.blocked).toBeNull();
    });

    it("a component left out for any other reason reads In another Removal, never Sent earlier", () => {
      // An entry held by another Removal (possibly still in progress) takes a single-entry component out.
      const held = componentRows(input([[line({ componentId: "single", state: "filled", entries: [entry({ id: "x" })] })]], {
        review: review([], ["single"]),
        ledger: { claims: [HERE], inputs: [] },
      }));
      expect(held[0].state).toBe("elsewhere");
      // A manual production-section component stays in even when the production claim is earlier: not "sent earlier".
      const manual = componentRows(input([[line({ componentId: "manual-prod", state: "filled", entries: [entry({ id: "y" })] })]], {
        review: review([], ["manual-prod"]),
        ledger: { claims: [EARLIER], inputs: [] },
      }));
      expect(manual[0].state).toBe("elsewhere");
    });

    it("an included component with no figure leaves the figure out", () => {
      const [row] = componentRows(input([[line({ componentId: "bare", state: "empty" })]], { review: review([]) }));
      expect(row.state).toBe("included");
      expect(row.figure).toBeNull();
      expect(row.source).toBe(SENT_SOURCE.none);
    });

    it("an included component whose transport has no figure says why, in the ledger's words", () => {
      const [row] = componentRows(input([[line({ componentId: "ft", state: "filled", contract: { automaticSource: "feedstock-transport" } })]], {
        review: review([]),
        ledger: { claims: [HERE], inputs: [{ id: "feedstock-transport", component: "Feedstock transport", input: "Mass and distance", magnitude: null, unit: "t·km", missingReason: "No legs recorded" }] },
      }));
      expect(row.state).toBe("included");
      expect(row.figure).toEqual({ text: "No legs recorded", quiet: true });
    });

    it("a delivery-transport component whose trips an earlier Removal sent shows 0 t·km with the label as its reason", () => {
      const [row] = componentRows(input([[line({ componentId: "t", state: "filled", contract: { automaticSource: "delivery-transport" } })]], {
        review: review([binding("t", 0, "km * tonne")]),
        ledger: { claims: [HERE], inputs: [{ id: "biochar-transport", component: "Transport", input: "Mass and distance", magnitude: 0, unit: "t·km", missingReason: null, sentEarlier: true }] },
      }));
      expect(row.state).toBe("included");
      expect(row.figure).toEqual({ text: "0 t·km", quiet: false, note: "Sent with an earlier Removal" });
    });

    it.each([
      [[{ deliveryCode: "DL-26-014", removalCode: "RM-26-002", reason: "reserved" }], "DL-26-014 · Being sent with RM-26-002"],
      [[{ deliveryCode: "DL-26-014", removalCode: "RM-26-002", reason: "claimed" }], "DL-26-014 · Sent with RM-26-002"],
      [[
        { deliveryCode: "DL-26-016", removalCode: "RM-26-002", reason: "claimed" },
        { deliveryCode: "DL-26-014", removalCode: "RM-26-002", reason: "claimed" },
        { deliveryCode: "DL-26-015", removalCode: "RM-26-003", reason: "reserved" },
      ], "DL-26-014, DL-26-016 · Sent with RM-26-002. DL-26-015 · Being sent with RM-26-003"],
    ] as const)("a delivery-transport component names each held trip and its Removal (%j)", (held, note) => {
      const heldDeliveryTrips = held.map((trip, index) => ({ ...trip, deliveryId: `d${index}`, removalId: trip.removalCode }));
      const [row] = componentRows(input([[line({ componentId: "t", state: "filled", contract: { automaticSource: "delivery-transport" },
        records: { count: 0, figure: null, heldDeliveryTrips } as never })]], {
        review: review([binding("t", 0, "km * tonne")]),
        ledger: { claims: [HERE], inputs: [{ id: "biochar-transport", component: "Transport", input: "Mass and distance", magnitude: 0, unit: "t·km", missingReason: null, sentEarlier: true }] },
      }));
      expect(row.figure).toEqual({ text: "0 t·km", quiet: false, note });
    });

    it("a delivery-transport component with its own positive figure still names the trip another Removal holds", () => {
      const [row] = componentRows(input([[line({ componentId: "t", state: "filled", contract: { automaticSource: "delivery-transport" },
        records: { count: 1, figure: null, heldDeliveryTrips: [{ deliveryId: "d", deliveryCode: "DL-26-014", removalId: "r", removalCode: "RM-26-002", reason: "reserved" }] } as never })]], {
        review: review([binding("t", 4, "km * tonne")]),
      }));
      expect(row.figure).toEqual({ text: "4 t·km", quiet: false, note: "DL-26-014 · Being sent with RM-26-002" });
    });

    it("a feedstock-transport component never gets the sent-earlier label, whatever the ledger says", () => {
      const [row] = componentRows(input([[line({ componentId: "t", state: "filled", contract: { automaticSource: "feedstock-transport" } })]], {
        review: review([binding("t", 0, "km * tonne")]),
        ledger: { claims: [HERE], inputs: [{ id: "feedstock-transport", component: "Transport", input: "Mass and distance", magnitude: 0, unit: "t·km", missingReason: null, sentEarlier: true }] },
      }));
      expect(row.figure).toEqual({ text: "0 t·km", quiet: false });
    });

    it("a split delivery transport labels only the truck row when only the truck trips were sent earlier", () => {
      const lines = [
        line({ componentId: "truck", displayName: "Truck transport", state: "filled", contract: { automaticSource: "delivery-transport" } }),
        line({ componentId: "trike", displayName: "Trike transport", state: "filled", contract: { automaticSource: "delivery-transport" } }),
      ];
      const ledgerInput = (id: string, magnitude: number, sentEarlier?: true) => ({ id, component: id, input: "Mass and distance", magnitude, unit: "t·km", missingReason: null, ...(sentEarlier ? { sentEarlier } : {}) });
      const rows = componentRows(input([lines], {
        review: review([binding("truck", 0, "km * tonne"), binding("trike", 4, "km * tonne")]),
        ledger: { claims: [HERE], inputs: [ledgerInput("truck", 0, true), ledgerInput("trike", 4)] },
      }));
      expect(rows[0].figure).toEqual({ text: "0 t·km", quiet: false, note: "Sent with an earlier Removal" });
      expect(rows[1].figure?.note).toBeUndefined();
    });

    it("a split delivery transport gives the trike row its own missing-figure reason, not the truck's label", () => {
      const lines = [
        line({ componentId: "truck", displayName: "Truck transport", state: "filled", contract: { automaticSource: "delivery-transport" } }),
        line({ componentId: "trike", displayName: "Trike transport", state: "filled", contract: { automaticSource: "delivery-transport" } }),
      ];
      const rows = componentRows(input([lines], {
        review: review([]),
        ledger: {
          claims: [HERE],
          inputs: [
            { id: "truck", component: "Truck", input: "Mass and distance", magnitude: 0, unit: "t·km", missingReason: null, sentEarlier: true },
            { id: "trike", component: "Trike", input: "Mass and distance", magnitude: null, unit: "t·km", missingReason: "A trip has no distance" },
          ],
        },
      }));
      expect(rows[0].figure).toEqual({ text: "Sent with an earlier Removal", quiet: true });
      expect(rows[1].figure).toEqual({ text: "A trip has no distance", quiet: true });
    });

    it("a delivery-transport component that still sends a positive figure shows the figure, not the sent-earlier label", () => {
      const [row] = componentRows(input([[line({ componentId: "t", state: "filled", contract: { automaticSource: "delivery-transport" } })]], {
        review: review([binding("t", 120, "km * tonne")]),
        ledger: { claims: [HERE], inputs: [{ id: "biochar-transport", component: "Transport", input: "Mass and distance", magnitude: 0, unit: "t·km", missingReason: null, sentEarlier: true }] },
      }));
      expect(row.figure?.quiet).toBe(false);
      expect(row.figure?.text).toContain("120");
    });
  });
});

describe("buildComponentTable", () => {
  it("names each credit batch once with its production claim", () => {
    const table = buildComponentTable(input([LINES, LINES], { review: REVIEW, ledger: { claims: [HERE, EARLIER], inputs: [] } }));
    expect(table.batches.map((batch) => batch.claim)).toEqual([
      { kind: "here" },
      { kind: "earlier", removalId: "rm-3", removalCode: "RM-26-003" },
    ]);
  });

  it("while the review compiles, leaves every figure pending and every state unsaid", () => {
    const table = buildComponentTable(input([LINES], { isLoading: true }));
    expect(table.loading).toBe(true);
    expect(table.rows.map((row) => row.figure)).toEqual([null, null, null]);
    expect(table.rows.every((row) => row.state === "unverified")).toBe(true);
  });

  it("builds the rows from the lines when the compile stopped, with no figures and no state words", () => {
    // A failed compile with no blockers: the empty review carries nothing to verify.
    const table = buildComponentTable(input([LINES], { review: EMPTY_REVIEW }));
    expect(table.rows.map((row) => row.name)).toEqual(["Metered electricity", "Staff travel", "Pyrolyzer CO"]);
    expect(table.rows.every((row) => row.state === "unverified" && row.figure === null)).toBe(true);
    expect(table.rows.map((row) => row.source)).toEqual([SENT_SOURCE.automatic, "2 manual entries", SENT_SOURCE.zero]);
    expect(table.rows[1].fileCount).toBe(3);
    expect(table.batches).toHaveLength(1);
  });

  it("builds the same unverified rows with no review at all", () => {
    const table = buildComponentTable(input([LINES]));
    expect(table.rows.every((row) => row.state === "unverified" && row.figure === null)).toBe(true);
  });
});

describe("ComponentTable", () => {
  const ENTRY_BLOCKER = { code: "entryMissingEvidence", message: BLOCK_MESSAGE, fixTarget: "emissions", lineRef: { componentId: "lab", displayName: "Lab electricity" } };
  // A compiled review, nothing blocked: the states the real review can carry.
  const rows = (ledgerClaims = [HERE, EARLIER]) => {
    const lines = [
      [line({ componentId: "auto", displayName: "Metered electricity", state: "filled", automaticFigure: { magnitude: "72", unit: "kWh" } }),
        line({ componentId: "prod", displayName: "Kiln construction", state: "filled", contract: { automaticSource: "run-electricity" } })],
      [line({ componentId: "auto", displayName: "Metered electricity", state: "filled" }),
        line({ componentId: "prod", displayName: "Kiln construction", state: "filled", contract: { automaticSource: "run-electricity" } })],
    ];
    return buildComponentTable(input(lines, {
      review: review([binding("auto", 72, "kWh")], ["prod"]),
      ledger: { claims: ledgerClaims, inputs: [] },
    }));
  };
  // The server's real shape for a blocked Removal: the empty review, plus a blocker on a line.
  const blockedTable = () => buildComponentTable(input([
    [line({ componentId: "auto", displayName: "Metered electricity", state: "filled", automaticFigure: { magnitude: "72", unit: "kWh" } })],
    [line({ componentId: "lab", displayName: "Lab electricity", state: "missingEvidence", entries: [entry({ id: "l1" })], blocker: ENTRY_BLOCKER })],
  ], { review: EMPTY_REVIEW, ledger: { claims: [HERE, EARLIER], inputs: [] } }));

  it("names the batches once in the header, with dates, dry tonnes and the production claim", () => {
    render(<ComponentTable table={rows()} facilityId="facility-1" />);
    const region = screen.getByRole("region", { name: "Components" });
    expect(within(region).getAllByText("CB-26-001")).toHaveLength(1);
    expect(within(region).getByText("Production emissions in this Removal")).toBeTruthy();
    // Only the header links the Removal that holds the production claim.
    const links = within(region).getAllByRole("link", { name: /RM-26-003/ });
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute("href")).toContain("removal=rm-3");
    expect(within(region).getByText("12.4 t dry")).toBeTruthy();
  });

  it("reads a blocked row as a state word, what to do and a link, on a white row, after the compile stops", () => {
    render(<ComponentTable table={blockedTable()} facilityId="facility-1" />);
    const row = screen.getByText("Lab electricity").closest("li")!;
    expect(within(row).getByText("Blocked")).toBeTruthy();
    expect(within(row).getByText(BLOCK_MESSAGE)).toBeTruthy();
    expect(within(row).getByRole("link", { name: /Review emissions on CB-26-002/ })).toBeTruthy();
    expect(row.className).not.toContain("st-bad");
    expect(within(row).queryByText("Not applicable")).toBeNull();
    // Nothing else is verified: its source shows, with no figure and no Included.
    const other = screen.getByText("Metered electricity").closest("li")!;
    expect(within(other).getByText("Automatic datapoints")).toBeTruthy();
    expect(screen.queryByText("Included")).toBeNull();
  });

  it("tells the step a repair link was used, so the review is read again on return", () => {
    const onFix = vi.fn();
    render(<ComponentTable table={blockedTable()} facilityId="facility-1" onFix={onFix} />);
    const row = screen.getByText("Lab electricity").closest("li")!;
    fireEvent.click(within(row).getByRole("link", { name: /Review emissions on CB-26-002/ }));
    expect(onFix).toHaveBeenCalledTimes(1);
  });

  it("reads a component left out for an earlier production claim as Sent earlier, with no link, never as not applicable", () => {
    render(<ComponentTable table={rows([EARLIER, EARLIER])} facilityId="facility-1" />);
    const row = screen.getByText("Kiln construction").closest("li")!;
    expect(within(row).getByText("Sent earlier")).toBeTruthy();
    expect(within(row).queryByRole("link")).toBeNull();
    expect(within(row).queryByText(/Not applicable|Not available|Blocked/)).toBeNull();
  });

  it("reads a component left out for another reason as In another Removal", () => {
    // One batch still produces in this Removal, so the omission is not an earlier production claim.
    render(<ComponentTable table={rows([HERE, EARLIER])} facilityId="facility-1" />);
    const row = screen.getByText("Kiln construction").closest("li")!;
    expect(within(row).getByText("In another Removal")).toBeTruthy();
    expect(within(row).queryByText("Sent earlier")).toBeNull();
  });

  it("shows each batch's dry tonnes only when there are two or more batches", () => {
    render(<ComponentTable table={buildComponentTable(input([LINES], { review: REVIEW }))} facilityId="facility-1" />);
    expect(screen.queryByText(/ t dry/)).toBeNull();
  });

  it("hides the Included state on a phone, where the row already reads as fine", () => {
    render(<ComponentTable table={rows()} facilityId="facility-1" />);
    const row = screen.getByText("Metered electricity").closest("li")!;
    expect(within(row).getByText("Included").parentElement!.className).toContain("hidden md:block");
  });

  it("states no Included and no settled token while the review compiles", () => {
    const table = buildComponentTable(input([LINES], { isLoading: true }));
    render(<ComponentTable table={table} facilityId="facility-1" />);
    expect(screen.queryByText("Included")).toBeNull();
    expect(screen.queryByText("Not yet computed")).toBeNull();
  });

  it("after a failed compile with no blockers, lists the rows with sources only", () => {
    render(<ComponentTable table={buildComponentTable(input([LINES], { review: EMPTY_REVIEW }))} facilityId="facility-1" />);
    expect(screen.getByText("CB-26-001")).toBeTruthy();
    expect(screen.getByText("Staff travel")).toBeTruthy();
    expect(screen.queryByText(/Included|Blocked|Sent earlier|In another Removal/)).toBeNull();
    expect(screen.queryByText("30 L")).toBeNull();
  });

  it("offers the file names behind a toggletip", () => {
    render(<ComponentTable table={buildComponentTable(input([LINES], { review: REVIEW }))} facilityId="facility-1" />);
    expect(screen.getByRole("button", { name: "File names for Staff travel" })).toBeTruthy();
  });
});
