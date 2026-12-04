// @vitest-environment jsdom
import { errorBox } from "../../../tests/helpers/error-box-text";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { STALE_VERSION_CONFLICT_CODE, STALE_VERSION_MESSAGE, StaleVersionError } from "@/lib/stale-version";
import { EmissionLineList } from "./emission-line-list";
import { makeEntry, makeLine } from "./emission-line-test-fixtures";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => "/emissions/cb" }));

const SCOPE = { facilityId: "fac", creditBatchId: "cb" };

vi.mock("@/hooks/use-emission-line-comments", () => ({
  useSetEmissionLineComment: () => ({ isPending: false, mutateAsync: mocks.setComment }),
  useDeleteEmissionLineComment: () => ({ isPending: false, mutateAsync: mocks.deleteComment }),
}));
vi.mock("@/hooks/use-emission-entries", () => ({ useConfirmEmissionEntry: () => ({ isPending: false, mutateAsync: vi.fn() }) }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn() }) }));

const mocks = vi.hoisted(() => ({ setComment: vi.fn(), deleteComment: vi.fn() }));

const SECOND_ENTRY = makeEntry({
  id: "entry-2",
  occurredOn: "2026-09-15",
  values: [{ id: "v2", organizationId: "org", entryId: "entry-2", inputKey: "energy", magnitude: "38", unit: "kWh", massDistanceDetail: null }],
  total: { magnitude: "38", unit: "kWh" },
});

const QUERY_CLIENT = new QueryClient();
const COMMENT = { id: "c1", body: "No flights this period", version: 3, updatedAt: new Date(), updatedBy: "u1" };

function makeActions() {
  return { toggle: vi.fn(), form: vi.fn(), comment: vi.fn(), editingComment: vi.fn(), deleteEntry: vi.fn() };
}

function renderList(lines = [makeLine()], expanded: string[] = [], editingCommentId: string | null = null) {
  const actions = makeActions();
  render(
    <QueryClientProvider client={new QueryClient()}>
    <EmissionLineList
      lines={lines}
      grouped
      scope={SCOPE}
      actions={actions}
      expanded={new Set(expanded)}
      editingCommentId={editingCommentId}
      undo={null}
      filterLabel={null}
      onClearFilter={vi.fn()}
    />
    </QueryClientProvider>,
  );
  return actions;
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("EmissionLineList", () => {
  it("names and links the batch that counts the transport legs", () => {
    renderList([
      makeLine({
        state: "filled",
        records: { source: "transportLegs", count: 0, figure: { magnitude: "0", unit: "km * tonne" }, countedOn: [{ creditBatchId: "cb-1", code: "CB-26-001" }] },
      }),
    ]);
    expect(screen.getByText(/Counted on/)).toBeTruthy();
    const link = screen.getByRole("link", { name: "Open credit batch CB-26-001" });
    expect(link.getAttribute("href")).toBe(`/credit-batches/cb-1?facility=${SCOPE.facilityId}&tab=emissions`);
    expect(screen.queryByText(/0 legs/)).toBeNull();
  });

  it("sums several counted-on batches in the chip as plain text, and keeps one batch as a link", () => {
    const records = (countedOn: { creditBatchId: string; code: string }[]) =>
      makeLine({ state: "filled", records: { source: "transportLegs", count: 0, figure: { magnitude: "0", unit: "km * tonne" }, countedOn } });
    renderList([records([{ creditBatchId: "cb-1", code: "CB-26-001" }, { creditBatchId: "cb-2", code: "CB-26-002" }])]);
    expect(screen.getByText("Counted on 2 credit batches").className).toContain("whitespace-nowrap");
    expect(screen.queryByRole("link", { name: /Open credit batch/ })).toBeNull();
    expect(screen.getByLabelText("Counted on CB-26-001, CB-26-002")).toBeTruthy();
    cleanup();
    renderList([records([{ creditBatchId: "cb-1", code: "CB-26-001" }])]);
    expect(screen.getAllByRole("link", { name: "Open credit batch CB-26-001" })).toHaveLength(1);
    expect(screen.queryByText(/credit batches/)).toBeNull();
  });

  it("lists each counting batch as its own row in the open sources table", () => {
    const records = (countedOn: { creditBatchId: string; code: string }[]) =>
      makeLine({ state: "filled", records: { source: "transportLegs", count: 0, figure: { magnitude: "0", unit: "km * tonne" }, countedOn } });
    const open = (countedOn: { creditBatchId: string; code: string }[]) => {
      renderList([records(countedOn)], ["line-1"]);
      return within(screen.getByRole("region", { name: /details/ })).getByRole("table", { name: /Sources of/ });
    };
    const two = open([{ creditBatchId: "cb-1", code: "CB-26-001" }, { creditBatchId: "cb-2", code: "CB-26-002" }]);
    const rows = within(two).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(2);
    ["CB-26-001", "CB-26-002"].forEach((code, i) => {
      expect(within(rows[i]).getAllByRole("link")).toHaveLength(1);
      expect(within(rows[i]).getByRole("link", { name: `Open credit batch ${code}` })).toBeTruthy();
      expect(within(rows[i]).getAllByText("Whole credit batch").length).toBeGreaterThan(0);
    });
    cleanup();
    const one = open([{ creditBatchId: "cb-1", code: "CB-26-001" }]);
    expect(within(one).getAllByRole("row").slice(1)).toHaveLength(1);
  });

  it("shows records and manual entries as chips, with the records chip linking upstream", () => {
    renderList([
      makeLine({
        state: "filled",
        records: { source: "productionRuns", count: 3, figure: { magnitude: "72", unit: "kWh" } },
        entries: [makeEntry({ hasEvidence: false, documentCount: 0 })],
      }),
    ]);
    const link = screen.getByRole("link", { name: /72 kWh from 3 production runs/ });
    expect(link.getAttribute("href")).toBe("/production-runs?facility=fac&creditBatch=cb");
    expect(screen.getByRole("button", { name: "1 manual entry, file missing. Show manual entries" })).toBeTruthy();
  });
  it.each([
    ["an entry of 0", "entryFiles", { isZero: true }],
    ["a component that needs no files", "none", {}],
  ] as const)("does not ask for a file on %s", (_label, filePolicy, overrides) => {
    const entries = [makeEntry({ hasEvidence: false, documentCount: 0, ...overrides })];
    renderList([makeLine({ state: "filled", filePolicy, entries })]);
    expect(screen.getByRole("button", { name: "1 manual entry. Show manual entries" })).toBeTruthy();
    cleanup();
    // The entry row agrees with the chip: the file stays optional, so no warning.
    renderList([makeLine({ state: "filled", filePolicy, entries })], ["line-1"]);
    const table = within(screen.getByRole("region", { name: /details/ })).getByRole("table", { name: "Sources of Metered electricity use emissions" });
    expect(within(table).getByRole("button", { name: "Add file" })).toBeTruthy();
    expect(within(table).queryByText("File missing")).toBeNull();
  });
  it("warns on an entry row that still needs a file", () => {
    renderList([makeLine({ state: "missingEvidence", entries: [makeEntry({ hasEvidence: false, documentCount: 0 })] })], ["line-1"]);
    const table = within(screen.getByRole("region", { name: /details/ })).getByRole("table", { name: "Sources of Metered electricity use emissions" });
    expect(within(table).getByText("File missing")).toBeTruthy();
  });
  it("does not warn File missing on a carried-in entry, in the chip or on the row", () => {
    const entries = [makeEntry({ hasEvidence: false, documentCount: 0, carriedFromBatchId: "cb-0", carriedFromBatchCode: "CB-26-000" })];
    renderList([makeLine({ state: "filled", entries })]);
    expect(screen.getByRole("button", { name: "1 manual entry. Show manual entries" })).toBeTruthy();
    cleanup();
    renderList([makeLine({ state: "filled", entries })], ["line-1"]);
    const table = within(screen.getByRole("region", { name: /details/ })).getByRole("table", { name: "Sources of Metered electricity use emissions" });
    expect(within(table).queryByText("File missing")).toBeNull();
  });
  it("leaves out a Total that does not add up, never Not recorded", () => {
    const entry = makeEntry({ values: [{ id: "v1", organizationId: "org", entryId: "entry-1", inputKey: "energy", magnitude: "3.2", unit: "MWh", massDistanceDetail: null }], total: null });
    renderList([makeLine({ state: "needsReview", entries: [entry] })]);
    expect(screen.queryByText("Not recorded")).toBeNull();
    expect(screen.queryByText("Not available")).toBeNull();
    expect(screen.queryByText(/MWh/)).toBeNull();
  });
  it("keeps a figure Total on phones until the row opens, where the sources table states it", () => {
    const line = makeLine({ state: "filled", entries: [makeEntry()], total: { magnitude: "42.5", unit: "kWh" } });
    renderList([line]);
    expect(screen.getByText("42.5 kWh").className).not.toContain("max-md:hidden");
    cleanup();
    renderList([line], [line.componentId]);
    const [rowTotal] = screen.getAllByText("42.5 kWh");
    expect(rowTotal.className).toContain("max-md:hidden");
  });
  it("points Not set up lines at Removal templates", () => {
    renderList([makeLine({ state: "needsSetup" })]);
    expect(screen.getByRole("link", { name: "Open Removal templates" })).toBeTruthy();
  });
  it("says which chip hides every line", () => {
    const onClear = vi.fn();
    render(<EmissionLineList lines={[]} grouped scope={SCOPE} actions={makeActions()} expanded={new Set()} editingCommentId={null} undo={null} filterLabel="Check entry" onClearFilter={onClear} />);
    expect(screen.getByText('No components in "Check entry"')).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show all components" }));
    expect(onClear).toHaveBeenCalled();
  });
  it("says which dry biochar mass the safety margin row counts, with the reason behind the (i)", () => {
    renderList([
      makeLine({
        state: "filled",
        contract: { scope: "operating", automaticSource: "safety-margin", entryPolicy: "none", origin: "reviewed" },
        records: { source: "applications", count: 1, figure: { magnitude: "3000", unit: "kg" }, producedDryMass: { magnitude: "5000", unit: "kg" } },
        automaticFigure: { magnitude: "3000", unit: "kg" },
        total: { magnitude: "3000", unit: "kg" },
      } as never),
    ], ["line-1"]);
    const caption = screen.getByText("of 5,000 kg produced");
    // Under the figure in the Amount cell, not under the records link.
    expect(caption.closest('[role="cell"]')?.textContent).toContain("3,000 kg");
    expect(caption.closest('[role="cell"]')?.querySelector("a")).toBeNull();
  });

  it("puts the safety margin caption between the figure and the CO₂e so it never reads as qualifying the CO₂e", () => {
    renderList([
      makeLine({
        state: "filled",
        contract: { scope: "operating", automaticSource: "safety-margin", entryPolicy: "none", origin: "reviewed" },
        co2eFactor: { magnitude: "0.01", unit: "kgCO2e / kilogram", kgPerInputUnit: 0.01, inputUnit: "kg", inputKind: "mass" },
        records: { source: "applications", count: 1, figure: { magnitude: "3000", unit: "kg" }, producedDryMass: { magnitude: "5000", unit: "kg" } },
        automaticFigure: { magnitude: "3000", unit: "kg" },
        total: { magnitude: "3000", unit: "kg" },
      } as never),
    ], ["line-1"]);
    const cell = screen.getByText("of 5,000 kg produced").closest('[role="cell"]') as HTMLElement;
    const text = cell.textContent ?? "";
    expect(text).toContain("30 kg CO₂e");
    const figure = text.indexOf("3,000 kg");
    const caption = text.indexOf("of 5,000 kg produced");
    const co2e = text.indexOf("30 kg CO₂e");
    expect(figure).toBeGreaterThan(-1);
    expect(figure).toBeLessThan(caption);
    expect(caption).toBeLessThan(co2e);
  });

  it("expands as an accordion from the name button and the row header", () => {
    const line = makeLine();
    const actions = renderList([line]);
    const toggle = screen.getByRole("button", { name: "Metered electricity use emissions" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.getAttribute("aria-controls")).toBe("line-body-line-1");
    fireEvent.click(toggle);
    expect(actions.toggle).toHaveBeenCalledWith(line);
    expect(screen.queryByRole("region")).toBeNull();
  });
  it("shows the body of an expanded row as a sources table with the Total", () => {
    renderList([makeLine({
      state: "filled",
      records: { source: "productionRuns", count: 3, figure: { magnitude: "72", unit: "kWh" } },
      entries: [makeEntry(), SECOND_ENTRY],
      total: { magnitude: "152.5", unit: "kWh" },
    })], ["line-1"]);
    expect(screen.getByRole("button", { name: "Metered electricity use emissions" }).getAttribute("aria-expanded")).toBe("true");
    const table = within(screen.getByRole("region", { name: /details/ })).getByRole("table", { name: "Sources of Metered electricity use emissions" });
    expect(within(table).getByRole("link", { name: "3 production runs. Open production runs" })).toBeTruthy();
    // The group is named once; its rows are told apart by date.
    expect(within(table).getAllByText("Manual entries")).toHaveLength(1);
    expect(within(table).getByRole("rowheader", { name: "Total" })).toBeTruthy();
    expect(within(table).getByText("152.5 kWh")).toBeTruthy();
  });
  it("stacks the CO₂e preview of the Total under its figure on phones, as records and entry rows do", () => {
    renderList([makeLine({
      state: "filled",
      co2eFactor: { magnitude: "0.5", unit: "kgCO2e / kilowatt_hour", kgPerInputUnit: 0.5, inputUnit: "kWh", inputKind: "energy" },
      records: { source: "productionRuns", count: 3, figure: { magnitude: "72", unit: "kWh" } },
      entries: [makeEntry(), SECOND_ENTRY],
      total: { magnitude: "100", unit: "kWh" },
    } as never)], ["line-1"]);
    const table = within(screen.getByRole("region", { name: /details/ })).getByRole("table", { name: "Sources of Metered electricity use emissions" });
    const total = within(table).getByRole("rowheader", { name: "Total" }).parentElement!;
    const co2e = within(total).getByText("50 kg CO₂e");
    expect(co2e.className).toContain("block");
  });
  it("marks an entry re-entered for a returned Removal as waiting for it to be resubmitted, and no other", () => {
    renderList([makeLine({
      state: "filled", total: { magnitude: "80", unit: "kWh" },
      entries: [makeEntry({ heldForRemovalId: "removal-1", sentByRemovalId: null }), SECOND_ENTRY],
    })], ["line-1"]);
    const table = within(screen.getByRole("region", { name: /details/ })).getByRole("table", { name: "Sources of Metered electricity use emissions" });
    expect(within(table).getAllByText("Waiting for resubmit")).toHaveLength(1);
  });
  it("drops the Total when one part makes the line", () => {
    renderList([makeLine({ state: "filled", total: { magnitude: "42.5", unit: "kWh" }, entries: [makeEntry()] })], ["line-1"]);
    expect(screen.getByText("Manual entry")).toBeTruthy();
    expect(screen.queryByRole("rowheader", { name: "Total" })).toBeNull();
  });
  it("folds a line with nothing yet into one sentence and offers Add manual entry once", () => {
    renderList([makeLine()], ["line-1"]);
    const body = screen.getByRole("region", { name: /details/ });
    expect(within(body).getByText("No automatic datapoints and no manual entries yet.")).toBeTruthy();
    expect(within(body).queryByRole("table")).toBeNull();
    expect(screen.getAllByRole("button", { name: /Add manual entry/ })).toHaveLength(1);
    expect(within(body).getByRole("button", { name: "Add comment" })).toBeTruthy();
  });
  it("puts the line description behind an info button beside the name that does not toggle the row", () => {
    const actions = renderList([makeLine({ description: "Electricity drawn from the grid for the plant." })]);
    const info = screen.getByRole("button", { name: "More about Metered electricity use emissions" });
    expect(info.getAttribute("aria-description")).toBe("Electricity drawn from the grid for the plant.");
    fireEvent.click(info);
    expect(actions.toggle).not.toHaveBeenCalled();
  });
  it("has no info button when the line has no description", () => {
    renderList([makeLine()]);
    expect(screen.queryByRole("button", { name: /More about/ })).toBeNull();
  });
  it("puts Add manual entry and Add comment under the table as one group", () => {
    renderList([makeLine({
      state: "filled",
      records: { source: "productionRuns", count: 3, figure: { magnitude: "72", unit: "kWh" } },
      entries: [makeEntry()],
      total: { magnitude: "114.5", unit: "kWh" },
    })], ["line-1"]);
    const table = screen.getByRole("table");
    expect(within(table).queryByRole("button", { name: /Add manual entry/ })).toBeNull();
    const body = screen.getByRole("region", { name: /details/ });
    expect(within(body).getByRole("button", { name: "Add manual entry on Metered electricity use emissions" })).toBeTruthy();
    expect(within(body).getByRole("button", { name: "Add comment" })).toBeTruthy();
  });
  it("offers no Add on a one-entry line that holds its entry", () => {
    renderList([makeLine({ state: "filled", entryPolicy: "single", contract: { scope: "operating", entryPolicy: "single" } as never, entries: [makeEntry()] })], ["line-1"]);
    expect(screen.queryByRole("button", { name: /Add manual entry/ })).toBeNull();
  });
  it("offers Add manual entry in the row menu, several times over", async () => {
    const actions = renderList([makeLine({ state: "filled", entries: [makeEntry()] })]);
    fireEvent.click(screen.getByRole("button", { name: "Actions for Metered electricity use emissions" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Add manual entry" }));
    expect(actions.form).toHaveBeenCalledWith(expect.anything(), { kind: "add" });
    expect(actions.toggle).not.toHaveBeenCalled();
  });
  it("shows Add manual entry as a quiet link in an empty Sources cell", () => {
    const actions = renderList([makeLine()]);
    expect(screen.queryByText("No automatic datapoints")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add manual entry on Metered electricity use emissions" }));
    expect(actions.form).toHaveBeenCalledWith(expect.anything(), { kind: "add" });
    expect(actions.toggle).not.toHaveBeenCalled();
  });
  it("hides Add manual entry when the line takes none", () => {
    cleanup();
    renderList([makeLine({ entryPolicy: "none" })]);
    expect(screen.queryByRole("button", { name: /Add manual entry/ })).toBeNull();
  });
  it("has no Nothing to record action", () => {
    renderList([makeLine()], ["line-1"]);
    expect(screen.queryByText(/nothing to record/i)).toBeNull();
  });
  it("marks a line with a comment and shows it in the body with its own Edit comment and Delete comment", async () => {
    const actions = renderList([makeLine({ comment: COMMENT })], ["line-1"]);
    expect(screen.getByText("Has a comment")).toBeTruthy();
    expect(screen.getByText("No flights this period")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add comment" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Actions for the comment" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Edit comment" }));
    expect(actions.editingComment).toHaveBeenCalledWith(expect.anything(), true);
  });
  it("offers no comment on a line removed from the template", async () => {
    renderList([makeLine({ state: "needsReview", removedFromTemplate: true, entries: [makeEntry({ counts: false, canConfirm: false })] })], ["line-1"]);
    expect(screen.queryByRole("button", { name: "Add comment" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Actions for Metered electricity use emissions" }));
    await screen.findAllByRole("menuitem");
    expect(screen.queryByRole("menuitem", { name: "Add comment" })).toBeNull();
  });
  it("gives the inline actions and the entries chip a 44px hit area", () => {
    renderList([makeLine({ state: "filled", entries: [makeEntry()] })], ["line-1"]);
    for (const name of ["Add comment", /^Add manual entry/, /Show manual entries/]) {
      for (const button of screen.getAllByRole("button", { name })) expect(button.className).toContain("before:h-44");
    }
  });
  it("opens the comment editor from Add comment", () => {
    const actions = renderList([makeLine()], ["line-1"]);
    fireEvent.click(screen.getByRole("button", { name: "Add comment" }));
    expect(actions.editingComment).toHaveBeenCalledWith(expect.anything(), true);
  });
  it("creates a comment without an id or version", async () => {
    mocks.setComment.mockResolvedValue({});
    const actions = renderList([makeLine()], ["line-1"], "line-1");
    fireEvent.change(screen.getByRole("textbox", { name: "Comment" }), { target: { value: "  Checked with finance  " } });
    fireEvent.click(screen.getByRole("button", { name: "Save comment" }));
    await waitFor(() =>
      expect(mocks.setComment).toHaveBeenCalledWith({ facilityId: "fac", creditBatchId: "cb", componentId: "line-1", body: "Checked with finance" }),
    );
    await waitFor(() => expect(actions.editingComment).toHaveBeenCalledWith(expect.anything(), false));
  });
  it("edits a comment with its id and version and shows a conflict", async () => {
    mocks.setComment.mockRejectedValue(new Error("boom"));
    renderList([makeLine({ comment: COMMENT })], ["line-1"], "line-1");
    fireEvent.change(screen.getByRole("textbox", { name: "Comment" }), { target: { value: "Updated" } });
    fireEvent.click(screen.getByRole("button", { name: "Save comment" }));
    await waitFor(() =>
      expect(mocks.setComment).toHaveBeenCalledWith({ facilityId: "fac", creditBatchId: "cb", componentId: "line-1", body: "Updated", id: "c1", expectedVersion: 3 }),
    );
    expect(await screen.findByText("boom")).toBeTruthy();
  });
  it("keeps the opened comment and the draft when the lines refresh and the save conflicts", async () => {
    mocks.setComment.mockRejectedValue(new StaleVersionError("stale", { entity: "emission_line_comment", id: "c1", code: STALE_VERSION_CONFLICT_CODE }));
    const list = (comment: typeof COMMENT) => (
      <QueryClientProvider client={QUERY_CLIENT}>
        <EmissionLineList lines={[makeLine({ comment })]} grouped scope={SCOPE} actions={makeActions()} expanded={new Set(["line-1"])}
          editingCommentId="line-1" undo={null} filterLabel={null} onClearFilter={vi.fn()} />
      </QueryClientProvider>
    );
    const { rerender } = render(list(COMMENT));
    fireEvent.change(screen.getByRole("textbox", { name: "Comment" }), { target: { value: "My draft" } });
    // Someone else replaced the comment: a new id, and a version that moved on.
    rerender(list({ ...COMMENT, id: "c2", body: "Their words", version: 1 }));
    expect(screen.getByRole("textbox", { name: "Comment" })).toHaveProperty("value", "My draft");
    fireEvent.click(screen.getByRole("button", { name: "Save comment" }));
    await waitFor(() =>
      expect(mocks.setComment).toHaveBeenCalledWith(expect.objectContaining({ body: "My draft", id: "c1", expectedVersion: 3 })),
    );
    expect(await screen.findByText(errorBox(STALE_VERSION_MESSAGE))).toBeTruthy();
    rerender(list({ ...COMMENT, id: "c2", body: "Their words", version: 2 }));
    expect(screen.getByRole("textbox", { name: "Comment" })).toHaveProperty("value", "My draft");
  });
  it("deletes a comment after confirming", async () => {
    mocks.deleteComment.mockResolvedValue({ id: "c1" });
    renderList([makeLine({ comment: COMMENT })], ["line-1"]);
    fireEvent.click(screen.getByRole("button", { name: "Actions for the comment" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete comment" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(mocks.deleteComment).toHaveBeenCalledWith({ facilityId: "fac", id: "c1", expectedVersion: 3 }));
  });
  it("keeps the comment the delete dialog opened on when the lines refresh", async () => {
    mocks.deleteComment.mockRejectedValue(new StaleVersionError("stale", { entity: "emission_line_comment", id: "c1", code: STALE_VERSION_CONFLICT_CODE }));
    const list = (comment: typeof COMMENT) => (
      <QueryClientProvider client={QUERY_CLIENT}>
        <EmissionLineList lines={[makeLine({ comment })]} grouped scope={SCOPE} actions={makeActions()} expanded={new Set(["line-1"])}
          editingCommentId={null} undo={null} filterLabel={null} onClearFilter={vi.fn()} />
      </QueryClientProvider>
    );
    const { rerender } = render(list(COMMENT));
    fireEvent.click(screen.getByRole("button", { name: "Actions for the comment" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete comment" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Delete" }));
    expect(await screen.findByText(errorBox(STALE_VERSION_MESSAGE))).toBeTruthy();
    rerender(list({ ...COMMENT, body: "Their words", version: 4 }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(mocks.deleteComment).toHaveBeenCalledTimes(2));
    expect(mocks.deleteComment).toHaveBeenLastCalledWith({ facilityId: "fac", id: "c1", expectedVersion: 3 });
  });

  it("shows where an entry recorded after its Removal was sent goes, and leaves other entries alone", () => {
    const late = makeEntry({
      id: "late", occurredOn: "2026-09-14",
      recordedAfter: { removalId: "rm-9", removalCode: "RM-26-009" },
      carry: { receiver: null, waitingReason: "noDraft" },
    });
    renderList([makeLine({ entries: [makeEntry(), late], entryPolicy: "additive" })], ["line-1"]);
    expect(screen.getAllByText(/Recorded after/)).toHaveLength(1);
    expect(screen.getByText(/Waiting for a Removal\. No later draft/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "New Removal" }).getAttribute("href")).toBe("/removals?facility=fac&create=true");
  });
});
