// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EmissionLine } from "./emission-line-display";
import type { LineActions, RowUndo } from "./emission-line-list";
import { makeEntry, makeLine } from "./emission-line-test-fixtures";
import { EmissionLinesBlockedError } from "@/lib/certification/emission-lines-blocked-error";
import { TemplatePermissionProvider } from "./template-permission";
import { removalTemplateBlocker } from "@/lib/certification/removal-template-blockers";

const mocks = vi.hoisted(() => ({
  lines: [] as unknown[],
  displacedTripGaps: undefined as unknown[] | undefined,
  width: 0,
  linesError: null as Error | null,
  filter: null as string | null,
  fromList: false,
  refetchLines: vi.fn(),
  deleteEntry: vi.fn(),
  restoreEntry: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

vi.mock("@/components/ui/toast", () => ({ useToast: () => mocks.toast }));
vi.mock("@/hooks/use-measured-width", () => ({ useMeasuredWidth: () => [mocks.width, vi.fn()] }));
vi.mock("@/hooks/use-facility-context", () => ({
  useFacilityClock: () => ({ timeZone: "UTC", hint: "" }),
}));
vi.mock("@/hooks/use-emission-entries", () => ({
  useBatchEmissionLines: () => ({ data: mocks.linesError ? undefined : mocks.lines, displacedTripGaps: mocks.displacedTripGaps, isLoading: false, error: mocks.linesError, refetch: mocks.refetchLines }),
  useDeleteEmissionEntry: () => ({ isPending: false, mutateAsync: mocks.deleteEntry }),
  useRestoreEmissionEntry: () => ({ isPending: false, mutateAsync: mocks.restoreEntry }),
}));
vi.mock("./batch-emissions-query", () => ({
  useBatchLineQuery: () => ({ filter: mocks.filter, sort: "template", setFilter: vi.fn(), setSort: vi.fn() }),
  useOpenedFromEmissionsList: () => mocks.fromList,
}));
vi.mock("./batch-emissions-pager", () => ({ BatchEmissionsPager: () => <nav aria-label="Credit batches" /> }));
vi.mock("./batch-emissions-toolbar", () => ({ BatchKpiStrip: () => null, LineToolbar: () => null, lineChipLabel: () => null }));
vi.mock("./emission-entry-form-panel", () => ({ EmissionEntryFormPanel: () => null }));
// The list itself is covered by emission-line-list.test.tsx; here each row offers a Delete and shows its Undo bar.
vi.mock("./emission-line-list", async (importOriginal) => {
  const original = await importOriginal<typeof import("./emission-line-list")>();
  return {
  ...original,
  EmissionLineList: ({ lines, actions, undo }: { lines: EmissionLine[]; actions: LineActions; undo: RowUndo | null }) => (
    <ul aria-label="Components">
      {lines.map((line) => (
        <li key={line.componentId} id={original.lineRowId(line.componentId)} aria-label={line.displayName}>
          <button type="button" aria-expanded={false} aria-label={`${line.displayName} row`} />
          <button type="button" onClick={() => actions.deleteEntry(line, line.entries[0])}>Delete</button>
          {undo?.componentId === line.componentId && undo.bar}
        </li>
      ))}
    </ul>
  ),
  };
});

import { BatchEmissions } from "./batch-emissions";

const BATCH = { creditBatchId: "cb", code: "CB-1", startDate: "2026-09-01", endDate: null };
const renderBatch = () => render(<BatchEmissions facilityId="fac" batch={BATCH} />);

const COUNTING = makeLine({ state: "filled", entries: [makeEntry({ version: 4 })] });

beforeEach(() => {
  mocks.lines = [COUNTING];
  mocks.displacedTripGaps = undefined;
  mocks.width = 0;
  mocks.linesError = null;
  mocks.filter = null;
  mocks.fromList = false;
  mocks.deleteEntry.mockResolvedValue({ id: "entry-1", version: 5 });
  mocks.restoreEntry.mockResolvedValue({});
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("BatchEmissions waterfall selection", () => {
  it("keeps the gap selectable without a numeric emissions preview when no component converts", () => {
    render(<BatchEmissions facilityId="fac" batch={BATCH} co2eStored={{ tonnes: null, gap: null }} />);
    const balance = screen.getByRole("region", { name: "CO₂e balance" });
    expect(within(balance).getByRole("button", { name: /^Metered electricity use emissions:/ })).toBeTruthy();
    expect(within(balance).queryByRole("button", { name: /^Emissions \(preview\):/ })).toBeNull();
    expect(within(balance).queryByText("at least")).toBeNull();
    expect(within(balance).queryByText("0")).toBeNull();
  });

  it("says what fills the empty panel, in the words Traceability uses", () => {
    mocks.lines = [];
    render(<BatchEmissions facilityId="fac" batch={BATCH} co2eStored={{ tonnes: 4, gap: null }} />);
    expect(screen.getByText("The preview appears once a component has recorded activity or a manual entry.")).toBeTruthy();
    expect(screen.queryByText("There is no net preview yet.")).toBeNull();
  });

  it("shows a notice with Try again in place of the chart after a failed credit batch refresh", () => {
    const retry = vi.fn();
    render(<BatchEmissions facilityId="fac" batch={BATCH} batchRefreshError={{ retry, busy: false }} />);
    expect(screen.getByText("The credit batch could not be refreshed, so the CO₂e preview is hidden.")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "CO₂e balance" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("keeps a selected component's caption positive without CO₂e stored", () => {
    mocks.width = 1000;
    mocks.lines = [makeLine({
      displayName: "Metered electricity", total: { magnitude: "98", unit: "kWh" },
      co2eFactor: { magnitude: "0.8", unit: "kgCO2e / kWh", inputUnit: "kWh", inputKind: "energy", kgPerInputUnit: 0.8 },
    })];
    render(<BatchEmissions facilityId="fac" batch={BATCH} co2eStored={{ tonnes: null, gap: null }} />);
    fireEvent.click(screen.getByRole("button", { name: "Metered electricity: 78.4 kg" }));
    expect(screen.getByText("78.4 kg CO₂e", { exact: true })).toBeTruthy();
  });

  it("moves focus to the opened component's trigger after a keyboard press, not after a pointer click", () => {
    // The scroll and focus run on a frame then a timeout: drive both by hand instead of sleeping.
    vi.useFakeTimers();
    const runScheduled = () => act(() => { vi.runAllTimers(); });
    mocks.width = 1000;
    mocks.lines = [makeLine({
      displayName: "Metered electricity", total: { magnitude: "98", unit: "kWh" },
      co2eFactor: { magnitude: "0.8", unit: "kgCO2e / kWh", inputUnit: "kWh", inputKind: "energy", kgPerInputUnit: 0.8 },
    })];
    render(<BatchEmissions facilityId="fac" batch={BATCH} co2eStored={{ tonnes: 4, gap: null }} />);
    const step = screen.getByRole("button", { name: /^Metered electricity:/ });
    // A pointer click reports detail 1: focus stays where it is.
    fireEvent.click(step, { detail: 1 });
    runScheduled();
    expect(document.activeElement).not.toBe(screen.getByRole("button", { name: "Metered electricity row" }));
    fireEvent.click(step, { detail: 1 });
    // Enter fires a click with no pointer detail.
    fireEvent.click(step, { detail: 0 });
    runScheduled();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Metered electricity row" }));
  });

  it("shows all groups when the selected step disappears after a delete", async () => {
    const selected = makeLine({ componentId: "selected", displayName: "Metered electricity", state: "filled", entries: [makeEntry()] });
    const otherInGroup = makeLine({ componentId: "still-previewed", displayName: "Other electricity", state: "filled", entries: [makeEntry()] });
    const otherGroup = makeLine({ componentId: "another-group", displayName: "Biochar delivery", groupKey: "transport", groupName: "Transport" });
    mocks.lines = [selected, otherInGroup, otherGroup];
    mocks.deleteEntry.mockImplementation(async () => {
      mocks.lines = [{ ...selected, state: "empty", entries: [] }, otherInGroup, otherGroup];
      return { id: "entry-1", version: 2 };
    });
    render(<BatchEmissions facilityId="fac" batch={BATCH} co2eStored={{ tonnes: 4, gap: null }} />);
    fireEvent.click(screen.getByRole("button", { name: "Metered electricity: Not in preview" }));
    const list = screen.getByRole("list", { name: "Components" });
    expect(within(list).queryByRole("listitem", { name: otherGroup.displayName })).toBeNull();
    fireEvent.click(within(within(list).getByRole("listitem", { name: selected.displayName })).getByRole("button", { name: "Delete" }));
    expect(await within(list).findByRole("listitem", { name: otherGroup.displayName })).toBeTruthy();
  });
});

describe("BatchEmissions undo", () => {
  it("shows Undo under the row and restores with the version the delete returned", async () => {
    mocks.deleteEntry.mockResolvedValue({ id: "entry-1", version: 9 });
    renderBatch();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(mocks.deleteEntry).toHaveBeenCalledWith({ id: "entry-1", expectedVersion: 4 }));
    const row = screen.getByRole("listitem", { name: COUNTING.displayName });
    fireEvent.click(await within(row).findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(mocks.restoreEntry).toHaveBeenCalledWith({ id: "entry-1", expectedVersion: 9 }));
  });
  it("keeps Undo on screen when the delete moves the line out of the filter", async () => {
    mocks.filter = "done";
    mocks.deleteEntry.mockImplementation(async () => {
      mocks.lines = [{ ...COUNTING, state: "empty", entries: [] }];
      return { id: "entry-1", version: 5 };
    });
    renderBatch();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    expect(screen.queryByRole("listitem", { name: COUNTING.displayName })).toBeNull();
    await waitFor(() => expect(mocks.restoreEntry).toHaveBeenCalledWith({ id: "entry-1", expectedVersion: 5 }));
  });
  it("confirms before deleting a stopped entry and offers no Undo", async () => {
    mocks.lines = [makeLine({ state: "needsReview", entries: [makeEntry({ counts: false, canConfirm: false, version: 2 })] })];
    renderBatch();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(mocks.deleteEntry).not.toHaveBeenCalled();
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/cannot be undone/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(mocks.deleteEntry).toHaveBeenCalledWith({ id: "entry-1", expectedVersion: 2 }));
    await waitFor(() => expect(mocks.toast.success).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });
});

describe("BatchEmissions template blocker", () => {
  it("explains a missing template with a link and no Try again", () => {
    mocks.lines = [];
    mocks.linesError = new EmissionLinesBlockedError(removalTemplateBlocker("unpinnedTemplate"));
    renderBatch();
    expect(screen.getByText("Set a Removal template in Settings, Removal templates.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Set template" }).getAttribute("href")).toBe("/settings/removal-templates?facility=fac&setup=template");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });
  it("can refetch when the template could not be fully read", () => {
    mocks.linesError = new EmissionLinesBlockedError(removalTemplateBlocker("templateNotFullyRead"));
    renderBatch();
    expect(screen.getByText("Template not fully read. Try again.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(mocks.refetchLines).toHaveBeenCalledTimes(1);
  });
  it("keeps Try again for a real load failure", () => {
    mocks.lines = [];
    mocks.linesError = new Error("Network down");
    renderBatch();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });
});

describe("BatchEmissions pager", () => {
  it("offers previous and next only when the tab was opened from the Emissions list", () => {
    renderBatch();
    expect(screen.queryByRole("navigation", { name: "Credit batches" })).toBeNull();
    cleanup();
    mocks.fromList = true;
    renderBatch();
    expect(screen.getByRole("navigation", { name: "Credit batches" })).toBeTruthy();
  });
});

describe("BatchEmissions displaced sent trips", () => {
  const gap = { componentId: "truck", tripCount: 3, eligible: true, href: "/setup", fact: "3 delivery trips were sent to Isometric on Truck transport.", instruction: "Map a vehicle type to Truck transport in the Removal template setup." };
  const renderTab = (canManage: boolean) => {
    mocks.lines = [];
    mocks.displacedTripGaps = [gap];
    render(<TemplatePermissionProvider canManage={canManage}><BatchEmissions facilityId="fac" batch={BATCH} co2eStored={{ tonnes: 4, gap: null }} /></TemplatePermissionProvider>);
  };

  it("offers the fix link to a template manager, even on a read-only batch", () => {
    renderTab(true);
    expect(screen.getByRole("link", { name: "Map vehicle types" }).getAttribute("href")).toBe("/setup");
    expect(screen.getByText(/Map a vehicle type to Truck transport/)).toBeTruthy();
  });

  it("gives everyone else the fact and an Admin handoff, without instruction or link", () => {
    renderTab(false);
    expect(screen.queryByRole("link", { name: "Map vehicle types" })).toBeNull();
    expect(screen.queryByText(/Map a vehicle type to Truck transport/)).toBeNull();
    expect(screen.getByText(/3 delivery trips were sent to Isometric on Truck transport\. Ask an Admin to update the Removal template\./)).toBeTruthy();
  });
});

describe("BatchEmissions recovery with applications in no Removal (#1779)", () => {
  const outside = { tonnes: null, gap: null, notInRemoval: { applicationIds: ["a1"], tonnes: 0.5, readOnly: false, allOutside: true } };
  it.each([
    ["a load failure", () => new Error("Network down")],
    ["a template blocker", () => new EmissionLinesBlockedError(removalTemplateBlocker("templateNotFullyRead"))],
  ])("names them once beside %s, with no preview", (_, error) => {
    mocks.lines = [];
    mocks.linesError = error();
    render(<BatchEmissions facilityId="fac" batch={BATCH} co2eStored={outside} />);
    expect(screen.getAllByText("1 application is not in a Removal yet.")).toHaveLength(1);
    expect(screen.queryByText(/\(preview\)/)).toBeNull();
  });
});
