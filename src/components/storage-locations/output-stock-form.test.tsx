// @vitest-environment jsdom
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import type { UseFormRegisterReturn } from "react-hook-form";
import { type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { OutputStockPreviewInput } from "@/types/output-stock";

const mocks = vi.hoisted(() => ({ mutate: vi.fn(), refetch: vi.fn(), input: null as OutputStockPreviewInput | null, error: null as Error | null }));
vi.mock("@/hooks/use-facility-context", () => ({ useFacilityClock: () => ({ timeZone: "UTC", hint: "Facility time: UTC" }) }));
vi.mock("@/hooks/use-output-stock", () => ({
  useOutputSubBins: () => ({ data: { stockMode: "mix", subBins: [] }, error: null }),
  useOutputStockBalance: () => ({ data: undefined }),
  usePostOutputStock: () => ({ mutateAsync: mocks.mutate, isPending: false }),
  useOutputStockPreview: (input: OutputStockPreviewInput | null) => {
    mocks.input = input;
    return { data: { basisFingerprint: "current-basis", blockingMessage: null }, isFetching: false, error: mocks.error, refetch: mocks.refetch };
  },
}));
vi.mock("@/components/forms/mass-moisture-fields", () => ({
  WetMassField: ({ registration }: { registration: UseFormRegisterReturn }) => <input {...registration} />,
  MoistureField: ({ registration }: { registration: UseFormRegisterReturn }) => <input {...registration} />,
}));
vi.mock("./output-stock-preview", () => ({ OutputStockPreview: ({ moreInfo }: { moreInfo: ReactNode }) => <div>Preview{moreInfo}</div>, OutputStockAllocations: () => <div>Allocations</div> }));
vi.mock("@/components/forms", async () => {
  const actual = await vi.importActual<typeof import("@/components/forms")>("@/components/forms");
  const Wrapper = ({ children }: { children: ReactNode }) => <div>{children}</div>;
  return { ...actual, FormSpine: Wrapper, FormSection: Wrapper, FormField: Wrapper, FormInput: "input", FormTextarea: "textarea", ResolvedErrorRevalidator: () => null, FormActions: ({ errorMessage, submitDisabled }: { errorMessage?: string; submitDisabled?: boolean }) => <div data-submit-disabled={String(!!submitDisabled)}>{errorMessage}</div> };
});
vi.mock("./output-stock-history", () => ({ OutputStockHistory: ({ storageLocationId }: { storageLocationId: string }) => <button data-history-bin={storageLocationId}>More info</button> }));
import { OutputStockForm } from "./output-stock-form";

async function fillLoss(renderer: ReactTestRenderer) {
  for (const [name, value] of [["wetMassKg", 10], ["moisturePercent", 20]] as const) {
    await act(async () => { renderer.root.findByProps({ name }).props.onChange({ target: { name, value }, type: "change" }); });
  }
}

describe("OutputStockForm", () => {
  it("stops a nested child's submit before validation so an owning product form cannot submit", async () => {
    const parentSubmit = vi.fn();
    const recorded = vi.fn();
    mocks.mutate.mockReset().mockResolvedValue({ id: "saved" });
    let renderer!: ReactTestRenderer;
    await act(async () => { renderer = create(<form onSubmit={parentSubmit}><OutputStockForm storageLocationId="00000000-0000-4000-8000-000000000002" facilityId="00000000-0000-4000-8000-000000000003" onCancel={vi.fn()} onRecorded={recorded} /></form>); });
    await fillLoss(renderer);
    const forms = renderer.root.findAllByType("form");
    // React portals preserve this owning React ancestry despite separate DOM roots.
    const dispatchSubmit = async () => {
      let stopped = false;
      const event = { stopPropagation: () => { stopped = true; }, preventDefault: vi.fn(), persist: vi.fn() };
      const pending = forms[1].props.onSubmit(event);
      expect(stopped).toBe(true);
      if (!stopped) forms[0].props.onSubmit(event);
      await pending;
    };
    await act(dispatchSubmit);
    expect(mocks.mutate).not.toHaveBeenCalled();
    await act(async () => { renderer.root.findByType("textarea").props.onChange({ target: { name: "reason", value: "Spillage while loading" }, type: "change" }); });
    await act(dispatchSubmit);
    expect(mocks.mutate).toHaveBeenCalledOnce();
    expect(recorded).toHaveBeenCalledOnce();
    expect(parentSubmit).not.toHaveBeenCalled();
    await act(async () => renderer.unmount());
  });
  it("requires a lost-mass measurement and retries with the same key and refreshed basis", async () => {
    mocks.mutate.mockReset().mockRejectedValueOnce(new Error("Stock changed. Review the refreshed preview.")).mockResolvedValueOnce({ id: "saved" });
    const recorded = vi.fn();
    let renderer!: ReactTestRenderer;
    await act(async () => { renderer = create(<OutputStockForm storageLocationId="00000000-0000-4000-8000-000000000002" facilityId="00000000-0000-4000-8000-000000000003" onCancel={vi.fn()} onRecorded={recorded} />); });
    await fillLoss(renderer);
    expect(renderer.root.findAllByProps({ "data-history-bin": "00000000-0000-4000-8000-000000000002" })).toHaveLength(1);
    expect(mocks.input?.moisturePercent).toBe(20);
    expect(mocks.input?.wetMassKg).toBe(10);
    await act(async () => { renderer.root.findByType("textarea").props.onChange({ target: { name: "reason", value: "Spillage while loading" }, type: "change" }); });
    const submit = () => renderer.root.findByType("form").props.onSubmit({ stopPropagation: vi.fn(), preventDefault: vi.fn(), persist: vi.fn() });
    await act(async () => { await submit(); });
    expect(recorded).not.toHaveBeenCalled();
    expect(mocks.refetch).toHaveBeenCalled();
    await act(async () => { await submit(); });
    expect(mocks.mutate).toHaveBeenCalledTimes(2);
    const first = mocks.mutate.mock.calls[0][0];
    expect(first).toMatchObject({ kind: "loss", wetMassKg: 10, moisturePercent: 20, basisFingerprint: "current-basis", reason: "Spillage while loading" });
    expect(mocks.mutate.mock.calls[1][0].idempotencyKey).toBe(first.idempotencyKey);
    expect(recorded).toHaveBeenCalledOnce();
    await act(async () => renderer.unmount());
  });
  it("disables save and refuses submit when a refetch failed and left stale preview data", async () => {
    mocks.mutate.mockReset().mockResolvedValue({ id: "saved" });
    mocks.error = new Error("Preview unavailable");
    let renderer!: ReactTestRenderer;
    try {
      await act(async () => { renderer = create(<OutputStockForm storageLocationId="00000000-0000-4000-8000-000000000002" facilityId="00000000-0000-4000-8000-000000000003" onCancel={vi.fn()} onRecorded={vi.fn()} />); });
      await fillLoss(renderer);
      expect(renderer.root.findByProps({ "data-submit-disabled": "true" })).toBeTruthy();
      await act(async () => { renderer.root.findByType("textarea").props.onChange({ target: { name: "reason", value: "Spillage while loading" }, type: "change" }); });
      await act(async () => { await renderer.root.findByType("form").props.onSubmit({ stopPropagation: vi.fn(), preventDefault: vi.fn(), persist: vi.fn() }); });
      expect(mocks.mutate).not.toHaveBeenCalled();
    } finally {
      mocks.error = null;
      await act(async () => renderer.unmount());
    }
  });
});

it("prefills a Lost mass edit and posts its correction target with the saved event time", async () => {
  mocks.mutate.mockReset().mockResolvedValue({ id: "saved" });
  const correction = { id: "00000000-0000-4000-8000-000000000004", kind: "loss", wetMassKg: 10, moisturePercent: 20, reason: "Wrong reading",
    occurredAt: "2026-09-14T12:00:00.000Z", recordedAt: "2026-09-14T12:00:00.000Z", actorName: null, dryMassKg: 8,
    beforeDryKg: 100, afterDryKg: 92, correctsMovementId: null, deliveryId: null, deliveryLineId: null, allocations: [], editLockedReason: null };
  let renderer!: ReactTestRenderer;
  await act(async () => { renderer = create(<OutputStockForm storageLocationId="00000000-0000-4000-8000-000000000002" facilityId="00000000-0000-4000-8000-000000000003" correction={correction} onCancel={vi.fn()} onRecorded={vi.fn()} />); });
  expect(mocks.input).toMatchObject({ wetMassKg: 10, moisturePercent: 20, occurredAt: correction.occurredAt, correctsMovementId: correction.id });
  // The reason starts empty and asks why the entry is corrected.
  expect(renderer.root.findByType("textarea").props.value ?? "").toBe("");
  await act(async () => renderer.root.findByProps({ name: "wetMassKg" }).props.onChange({ target: { name: "wetMassKg", value: 5 }, type: "change" }));
  await act(async () => { renderer.root.findByType("textarea").props.onChange({ target: { name: "reason", value: "Scale misread" }, type: "change" }); });
  await act(async () => { await renderer.root.findByType("form").props.onSubmit({ stopPropagation: vi.fn(), preventDefault: vi.fn(), persist: vi.fn() }); });
  expect(mocks.mutate).toHaveBeenCalledWith(expect.objectContaining({ wetMassKg: 5, reason: "Scale misread", correctsMovementId: correction.id, occurredAt: correction.occurredAt }));
  await act(async () => renderer.unmount());
});
