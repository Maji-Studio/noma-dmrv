// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProductionRunWithRelations } from "@/data-access/production-runs";
import { expectStayedClean, renderReportingDirty } from "../../../tests/helpers/form-dialog-dirty";

vi.mock("@/hooks/use-facility-context", () => ({
  useFacilityContext: () => ({
    facilityId: "11111111-1111-4111-8111-111111111111",
    facilities: [{ id: "11111111-1111-4111-8111-111111111111", timezone: "UTC" }],
  }),
}));
vi.mock("@/hooks/use-entities", () => ({ useEntityById: () => ({ data: undefined }) }));
const pickers = vi.hoisted(() => [] as Array<Record<string, unknown>>);
const dialogs = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock("@/components/forms/entity-select", async () => ({
  useSelectDefault: (await vi.importActual<typeof import("@/components/forms/entity-select/use-select-default")>(
    "@/components/forms/entity-select/use-select-default",
  )).useSelectDefault,
  EntitySelect: (props: Record<string, unknown>) => { pickers.push(props); return null; },
  StorageLocationQuickAddDialog: (props: Record<string, unknown>) => { dialogs.push(props); return null; },
  useQuickAddDialog: () => ({ isOpen: false, open: vi.fn(), close: vi.fn() }),
}));
const switches = vi.hoisted(() => ({ multiBinRuns: true }));
vi.mock("@/components/providers/feature-switches-provider", () => ({ useFeatureSwitches: () => ({ stockAdjustments: true, ...switches }) }));
vi.mock("./production-run-feedstock-draw-row", () => ({ ProductionRunFeedstockDrawRow: ({ onRemove }: { onRemove: () => void }) => <button type="button" onClick={onRemove}>Remove source</button> }));
vi.mock("./production-run-mix-bin-notice", () => ({ ProductionRunMixBinNotice: () => null }));
// The footer line has its own tests; here it only marks its place in the footer.
const previewProps: Array<{ clearEndTime: boolean }> = [];
vi.mock("./production-run-credit-batch-preview", () => ({
  ProductionRunCreditBatchPreview: (props: { clearEndTime: boolean }) => {
    previewProps.push(props);
    return <p data-testid="credit-batch-preview" />;
  },
}));
vi.mock("./production-readings-field", () => ({ ProductionReadingsField: () => null }));
vi.mock("@/components/ui/tooltip", () => ({ InfoHint: () => null, Tooltip: ({ children }: { children: ReactNode }) => children }));

import { ProductionRunForm } from "./production-run-form";
import { footerForRefusedSave } from "./production-run-refusal";
import type { SaveRefusalHandler } from "@/components/forms/use-save-refusal";
import { ActionError } from "@/lib/action-error";
import { ProductionRunConflictError } from "@/lib/production-runs/overlap-conflict";
import { OPEN_LOCK } from "../../../tests/helpers/record-lock-mocks";

const savedRun = {
  id: "55555555-5555-4555-8555-555555555555",
  version: 2,
  facilityId: "11111111-1111-4111-8111-111111111111",
  reactorId: "22222222-2222-4222-8222-222222222222",
  startTime: new Date("2026-07-15T08:00:00Z"),
  endTime: new Date("2026-07-15T12:00:00Z"),
  feedstockDraws: [{ storageLocationId: "33333333-3333-4333-8333-333333333333", wetMassKg: 100 }],
  feedstockMoisturePercent: 20,
  biocharOutputKg: 10,
  biocharMoisturePercent: 5,
  biocharStorageLocationId: "44444444-4444-4444-8444-444444444444",
} as unknown as ProductionRunWithRelations;

afterEach(() => { cleanup(); pickers.length = 0; dialogs.length = 0; previewProps.length = 0; });

describe("ProductionRunForm reactor picker", () => {
  it("links to creating a reactor at the run's facility", () => {
    render(<ProductionRunForm onSubmit={vi.fn()} />);
    const reactor = pickers.findLast((props) => props.entityType === "reactor");
    expect(reactor).toMatchObject({
      allowCreate: true,
      createHref: "/reactors?facility=11111111-1111-4111-8111-111111111111&create=true",
      emptyHint: { message: "This facility has no reactors yet." },
    });
  });
});

describe("ProductionRunForm unsaved changes", () => {
  const REACTOR_ID = "22222222-2222-4222-8222-222222222222";
  const dirtyStates = () => renderReportingDirty(<ProductionRunForm onSubmit={vi.fn()} onCancel={vi.fn()} />).states;
  const reactor = () => pickers.findLast((props) => props.entityType === "reactor") as {
    value: string; onChange: (id: string) => void; onAutoSelect?: (id: string) => void;
  };

  it("stays clean when the facility's only reactor is picked for the operator", async () => {
    const states = dirtyStates();
    // What the real select does with autoSelectSingle and one option.
    act(() => { (reactor().onAutoSelect ?? reactor().onChange)(REACTOR_ID); });
    await waitFor(() => expect(reactor().value).toBe(REACTOR_ID));
    expectStayedClean(states);
  });

  it("turns dirty once the operator picks a reactor", async () => {
    const states = dirtyStates();
    act(() => { reactor().onChange(REACTOR_ID); });
    await waitFor(() => expect(states.at(-1)).toBe(true));
  });
});

describe("ProductionRunForm output labels", () => {
  it.each(["complete", "failed"])("labels the output mass and moisture Output for a %s run", (status) => {
    render(<ProductionRunForm productionRun={{ ...savedRun, status } as ProductionRunWithRelations} onSubmit={vi.fn()} lock={OPEN_LOCK} />);
    expect(screen.getByText(/Output wet mass \(kg\)/)).toBeTruthy();
    expect(screen.getByText(/Output moisture \(%\)/)).toBeTruthy();
    expect(screen.queryByText(/Biochar wet mass/)).toBeNull();
  });

  it("asks a failed run for the output mass and moisture in Output words", async () => {
    const onSubmit = vi.fn();
    render(<ProductionRunForm productionRun={{ ...savedRun, status: "failed", biocharOutputKg: null, biocharMoisturePercent: null } as unknown as ProductionRunWithRelations} onSubmit={onSubmit} lock={OPEN_LOCK} />);
    fireEvent.click(screen.getByRole("button", { name: "Update production run" }));
    await screen.findByText("A failed run needs an output wet mass above zero.");
    expect(screen.getByText("Enter output moisture for a failed run.")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/biochar (output|moisture|wet mass)/i);
    expect(onSubmit).not.toHaveBeenCalled();
  });
});

describe("ProductionRunForm credit batch line", () => {
  it("puts the credit batch line in the footer, directly before Save", () => {
    render(<ProductionRunForm onSubmit={vi.fn()} />);
    const line = screen.getByTestId("credit-batch-preview");
    const save = screen.getByRole("button", { name: "Create production run" });
    // Outside the <form>, in the footer, and before the buttons.
    expect(line.closest("form")).toBeNull();
    expect(line.compareDocumentPosition(save) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(save.getAttribute("form")).toBe(document.querySelector("form")!.id);
  });
});

describe("ProductionRunForm reopening", () => {
  it.each(["complete", "failed"] as const)("reopens a saved %s run without touching its end fields", async (status) => {
    const onSubmit = vi.fn();
    render(<ProductionRunForm productionRun={{ ...savedRun, status }} onSubmit={onSubmit} lock={OPEN_LOCK} />);
    const endDate = document.querySelector<HTMLInputElement>('input[name="endDate"]')!;
    const endTime = document.querySelector<HTMLInputElement>('input[name="endTime"]')!;
    expect(endDate.value).toBe("2026-07-15");
    expect(endTime.value).toBe("12:00");

    expect(previewProps.at(-1)?.clearEndTime).toBe(false);
    fireEvent.click(screen.getByRole("radio", { name: "Running" }));
    // The credit batch line ignores the end time the save is about to clear.
    expect(previewProps.at(-1)?.clearEndTime).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Update production run" }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
      status: "running", endTime: null, expectedVersion: savedRun.version,
    }), expect.any(Function));
    expect(endDate.value).toBe("2026-07-15");
    expect(endTime.value).toBe("12:00");
  });

  it("keeps the end-time field error for an already Running run", async () => {
    const onSubmit = vi.fn();
    render(<ProductionRunForm productionRun={{ ...savedRun, status: "running", endTime: null }} onSubmit={onSubmit} lock={OPEN_LOCK} />);
    fireEvent.change(document.querySelector('input[name="endTime"]')!, { target: { value: "12:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Update production run" }));
    await screen.findByText("Choose Complete or clear the end time for a Running run.");
    expect(onSubmit).not.toHaveBeenCalled();
  });
});

describe("ProductionRunForm refused saves", () => {
  const refusalOf = (code: string, path: string, message: string) =>
    new ActionError({ error: message, code: code as never, issues: [{ path: [path], code: code as never, message }] });
  const LOCK_REASON = "This run feeds a Removal sent to Isometric. Correct the Removal first.";

  function submitRefused(error: ActionError, edit: () => void = () => {}) {
    const footers: Array<string | null> = [];
    const onSubmit = vi.fn((_data, onRefusal) => { footers.push(onRefusal(error, "Production run was not saved. Try again.")); });
    render(<ProductionRunForm productionRun={{ ...savedRun, status: "complete" } as ProductionRunWithRelations} onSubmit={onSubmit} lock={OPEN_LOCK} />);
    edit();
    fireEvent.click(screen.getByRole("button", { name: "Update production run" }));
    return { onSubmit, footers };
  }

  it("shows a field refusal at its field and leaves the footer empty", async () => {
    const message = "Enter the biochar moisture for a complete run.";
    const { onSubmit, footers } = submitRefused(refusalOf("validation_failed", "biocharMoisturePercent", message));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    expect(await screen.findAllByText(message)).toHaveLength(1);
    expect(footers).toEqual([null]);
  });

  it("brings the saved value back into a field that became locked", async () => {
    const field = () => document.querySelector<HTMLInputElement>('input[name="biocharOutputKg"]')!;
    let saved = "";
    const { onSubmit, footers } = submitRefused(
      refusalOf("certification_locked", "biocharOutputKg", LOCK_REASON),
      () => { saved = field().value; fireEvent.change(field(), { target: { value: "35" } }); },
    );
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ biocharOutputKg: 35 });
    await screen.findByText("Locked. Your change was not saved.");
    expect(field().value).toBe(saved);
    expect(footers).toEqual([LOCK_REASON]);
  });

  it("brings the saved start date back when only the date changed and the start is locked", async () => {
    const date = () => document.querySelector<HTMLInputElement>('input[name="startDate"]')!;
    let saved = "";
    const { onSubmit, footers } = submitRefused(
      refusalOf("certification_locked", "startTime", LOCK_REASON),
      () => { saved = date().value; fireEvent.change(date(), { target: { value: "2026-07-10" } }); },
    );
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    expect(await screen.findAllByText("Locked. Your change was not saved.")).toHaveLength(2);
    expect(date().value).toBe(saved);
    expect(footers).toEqual([LOCK_REASON]);
  });

  it("files an overlap conflict at the start time, not in the footer, when the parent hands on the refusal", async () => {
    const onRefusal = vi.fn(() => "footer");
    const onSubmit = vi.fn(async (_data: unknown, handler: SaveRefusalHandler) => {
      const error = new ProductionRunConflictError("Overlaps another run on this reactor", {
        conflictingRunId: "run_2", conflictingRunNumber: "PR-2", startTime: new Date(), endTime: null,
      } as never);
      try { throw error; } catch (caught) {
        // The parents' catch: the overlap is rethrown before the handler can take it.
        footerForRefusedSave(caught, "fallback", (e, f) => { onRefusal(); return handler(e, f); });
      }
    });
    render(<ProductionRunForm productionRun={{ ...savedRun, status: "complete" } as ProductionRunWithRelations} onSubmit={onSubmit} lock={OPEN_LOCK} />);
    fireEvent.click(screen.getByRole("button", { name: "Update production run" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    await screen.findAllByText(/Overlaps another run on this reactor/);
    expect(onRefusal).not.toHaveBeenCalled();
  });
});

describe("footerForRefusedSave", () => {
  const conflict = new ProductionRunConflictError("Overlaps", {} as never);

  it("rethrows an overlap before the refusal handler sees it", () => {
    const onRefusal = vi.fn(() => "footer");
    expect(() => footerForRefusedSave(conflict, "fallback", onRefusal)).toThrow(conflict);
    expect(onRefusal).not.toHaveBeenCalled();
  });

  it("hands any other error to the refusal handler", () => {
    const onRefusal = vi.fn(() => "footer");
    expect(footerForRefusedSave(new Error("x"), "fallback", onRefusal)).toBe("footer");
    expect(onRefusal).toHaveBeenCalledWith(expect.any(Error), "fallback");
  });
});

describe("ProductionRunForm Add source with several source bins switched off", () => {
  const twoDraws = { ...savedRun, feedstockDraws: [
    { storageLocationId: "33333333-3333-4333-8333-333333333333", wetMassKg: 100 },
    { storageLocationId: "66666666-6666-4666-8666-666666666666", wetMassKg: 50 },
  ] } as unknown as ProductionRunWithRelations;

  it("offers Add source only while the form has no source row", () => {
    switches.multiBinRuns = false;
    render(<ProductionRunForm onSubmit={vi.fn()} />);
    expect(screen.queryByRole("button", { name: /Add source/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Remove source" }));
    fireEvent.click(screen.getByRole("button", { name: /Add source/ }));
    expect(screen.getAllByRole("button", { name: "Remove source" })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /Add source/ })).toBeNull();
  });

  it("keeps every saved row of an older run and its remove buttons", () => {
    switches.multiBinRuns = false;
    render(<ProductionRunForm productionRun={twoDraws} onSubmit={vi.fn()} lock={OPEN_LOCK} />);
    expect(screen.getAllByRole("button", { name: "Remove source" })).toHaveLength(2);
    expect(screen.queryByRole("button", { name: /Add source/ })).toBeNull();
  });

  it("offers Add source beside existing rows when the switch is on", () => {
    switches.multiBinRuns = true;
    render(<ProductionRunForm onSubmit={vi.fn()} />);
    expect(screen.getByRole("button", { name: /Add source/ })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Remove source" })).toHaveLength(1);
  });
});

describe("ProductionRunForm output section by status", () => {
  const outputInputs = () => document.querySelectorAll('input[name="biocharOutputKg"], input[name="biocharMoisturePercent"]');

  it("shows the Output section and requires it for Complete", () => {
    render(<ProductionRunForm onSubmit={vi.fn()} />);
    fireEvent.click(screen.getByRole("radio", { name: "Complete" }));
    expect(outputInputs()).toHaveLength(2);
    expect(screen.getByText("Output")).toBeTruthy();
  });

  it("shows the Output section for Failed with the same required markers as Complete", () => {
    render(<ProductionRunForm onSubmit={vi.fn()} />);
    fireEvent.click(screen.getByRole("radio", { name: "Failed" }));
    expect(outputInputs()).toHaveLength(2);
    expect(screen.getByText("Output")).toBeTruthy();
    const bin = pickers.findLast((props) => props.entityType === "storageLocation") as { id: string };
    for (const id of ["biocharOutputKg", "biocharMoisturePercent", bin.id]) {
      expect(document.querySelector(`label[for="${id}"]`)?.textContent).toContain("Required");
    }
  });

  it("filters the output bin by status and clears a bin picked for the other kind", async () => {
    render(<ProductionRunForm onSubmit={vi.fn()} />);
    const bin = () => pickers.findLast((props) => props.entityType === "storageLocation") as {
      filterBy: Record<string, string>; value?: string; onChange: (id: string) => void;
    };
    fireEvent.click(screen.getByRole("radio", { name: "Complete" }));
    expect(bin().filterBy).toMatchObject({ type: "biochar_bin", uncarbonized: "false" });
    await act(async () => bin().onChange("44444444-4444-4444-8444-444444444444"));
    expect(bin().value).toBe("44444444-4444-4444-8444-444444444444");
    fireEvent.click(screen.getByRole("radio", { name: "Failed" }));
    expect(bin().filterBy).toMatchObject({ type: "biochar_bin", uncarbonized: "true" });
    expect(bin().value).toBeUndefined();
    expect(screen.getByText(/uncarbonized bin/)).toBeTruthy();
  });

  it("creates a tagged bin from quick-add only for a Failed run", () => {
    render(<ProductionRunForm onSubmit={vi.fn()} />);
    fireEvent.click(screen.getByRole("radio", { name: "Complete" }));
    expect(dialogs.at(-1)?.uncarbonized).toBe(false);
    fireEvent.click(screen.getByRole("radio", { name: "Failed" }));
    expect(dialogs.at(-1)?.uncarbonized).toBe(true);
  });

  it("requires output to save a Failed run", async () => {
    const onSubmit = vi.fn();
    render(<ProductionRunForm productionRun={{ ...savedRun, status: "running", biocharOutputKg: null, biocharMoisturePercent: null, biocharStorageLocationId: null }} onSubmit={onSubmit} lock={OPEN_LOCK} />);
    fireEvent.click(screen.getByRole("radio", { name: "Failed" }));
    fireEvent.click(screen.getByRole("button", { name: "Update production run" }));
    await waitFor(() => expect(screen.getAllByText(/needs/).length).toBeGreaterThan(0));
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
