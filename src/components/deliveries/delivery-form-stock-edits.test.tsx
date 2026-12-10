// @vitest-environment jsdom
import { planOutputStock, UntickSubBinError } from "@/lib/output-stock/planner";
import { decimal, rational } from "@/lib/output-stock/exact";
import { getOutputSubBins } from "@/data-access/output-sub-bins";
import type { DbTransaction } from "@/db";
import type { OutputSubBinsInput } from "@/types/output-stock";
import { PREVIEW_SETTLE_MS } from "@/hooks/use-settled-preview";
import { ActionError } from "@/lib/action-error";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CREDIT_BATCH_LINE_PENDING } from "@/components/credit-batches/credit-batch-line-copy";
import { DeliveryForm } from "./delivery-form";

type FormDelivery = NonNullable<React.ComponentProps<typeof DeliveryForm>["delivery"]>;

const ids = vi.hoisted(() => ({
  delivery: "00000000-0000-4000-8000-000000000001", bin: "00000000-0000-4000-8000-000000000002",
  facility: "00000000-0000-4000-8000-000000000003", order: "00000000-0000-4000-8000-000000000004",
  vehicle: "00000000-0000-4000-8000-000000000006", line: "00000000-0000-4000-8000-000000000007", movement: "00000000-0000-4000-8000-000000000005", lineTwo: "00000000-0000-4000-8000-000000000008", movementTwo: "00000000-0000-4000-8000-000000000009", orderTwo: "00000000-0000-4000-8000-00000000000c", a: "00000000-0000-4000-8000-00000000000a", b: "00000000-0000-4000-8000-00000000000b",
}));
const state = vi.hoisted(() => ({ preview: vi.fn(), drift: vi.fn(), refresh: vi.fn(), lockedReason: null as string | null, siblings: false, mix: false,
  exactStock: vi.fn(), historyPending: false, creditPreview: vi.fn(), posted: [true, true],
  sources: [[{ layerId: "", moisturePercent: 20 }], [{ layerId: "", moisturePercent: 20 }]] as { layerId: string; moisturePercent: number }[][] }));
vi.mock("@/fn/transport-distance-refresh", () => ({
  getTransportDistanceDriftFn: (...args: unknown[]) => state.drift(...args),
  refreshDeliveryDistanceFn: (...args: unknown[]) => state.refresh(...args),
  refreshFeedstockDistanceFn: vi.fn(),
}));
vi.mock("@/fn/record-credit-batches", () => ({
  getRecordCreditBatchesFn: async () => ({ success: true, data: { batches: [], heldOut: false } }),
  previewRecordCreditBatchesFn: (...args: unknown[]) => state.creditPreview(...args),
}));
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock("@/data-access/output-bin-stock", () => ({ readOutputBinStockAt: (...args: unknown[]) => state.exactStock(...args) }));
vi.mock("@/data-access/output-stock-history", () => ({ getOutputStockHistory: async () => [] }));
vi.mock("@/fn/output-stock", () => ({
  getOutputStockHistoryFn: async () => state.historyPending ? new Promise(() => {}) : ({ success: true, data: [{ id: ids.movement, kind: "delivery", deliveryId: ids.delivery, deliveryLineId: ids.line,
    editLockedReason: state.lockedReason, sources: state.sources[0], sourcesPosted: state.posted[0] },
  ...(state.siblings ? [{ id: ids.movementTwo, kind: "delivery", deliveryId: ids.delivery, deliveryLineId: ids.lineTwo,
    editLockedReason: state.lockedReason, sources: state.sources[1], sourcesPosted: state.posted[1] }] : [])] }),
  getOutputSubBinsFn: async (input: OutputSubBinsInput) => state.exactStock.getMockImplementation()
    ? { success: true, data: await getOutputSubBins({ userId: "operator", organizationId: "org", isPlatformAdmin: false, orgRole: "member" }, input, {
      select: () => ({ from: () => ({ where: () => [{ id: ids.bin, type: "biochar_bin", drawOrder: "oldest_first" }] }) }),
    } as unknown as DbTransaction) } : ({ success: true, data: state.mix ? { stockMode: "mix", drawOrder: "oldest_first", subBins: [] } : { stockMode: "split", drawOrder: "oldest_first", subBins: [ids.a, ids.b].map((layerId, index) => ({
    layerId, code: index === 0 ? "P1" : "P2", placedAt: "2026-09-12T12:00:00.000Z", dryMassKg: 1000, solidsKg: 1000,
    wetEstimateKg: 1250, moisturePercent: 20, basis: null, recentMovements: [], ingredients: [],
  })) } }),
  previewOutputStockFn: (...args: unknown[]) => state.preview(...args),
}));
vi.mock("@/hooks/use-facility-context", () => ({
  useFacilityContext: () => ({ facilityId: ids.facility }), useFacilityClock: () => ({ timeZone: "UTC" }),
}));
vi.mock("@/hooks/use-facilities", () => ({ useFacility: () => ({ data: null }) }));
vi.mock("@/hooks/use-orders", async importOriginal => ({
  ...await importOriginal<typeof import("@/hooks/use-orders")>(), useOrdersForSelect: () => ({ data: [] }),
}));
vi.mock("@/hooks/use-entities", () => ({
  useEntityOptions: () => ({ data: [] }), useEntityById: () => ({ data: null }),
}));
vi.mock("@/components/transport-legs", () => ({ TransportRoutePreview: () => null }));
vi.mock("./delivery-stock-details", () => ({ DeliveryStockDetails: () => null }));
vi.mock("./delivery-trailing-sections", () => ({ DeliveryEvidenceSection: () => null }));
vi.mock("@/components/storage-locations/output-stock-preview", () => ({ OutputStockPreview: () => null }));

const drift = { entityType: "delivery", entityId: ids.delivery, expectedVersion: 3, distanceKmOverride: null,
  recordedDistanceKm: 42, recordedDistanceSource: "manual", currentDistanceKm: 55, currentDistanceSource: "manual",
  locationId: "location", facilityId: ids.facility, isOverridden: false, hasDrift: true, hasSubmittedRemoval: false };
const delivery = { id: ids.delivery, facilityId: ids.facility, orderId: ids.order, vehicleId: ids.vehicle, storageLocationId: ids.bin,
  deliveryDate: new Date("2026-10-01T12:00:00Z"), deliveredWetMassKg: 100, moistureContentPercent: 20,
  lines: [{ id: ids.line, orderId: ids.order, storageLocationId: ids.bin, deliveredWetMassKg: 100, moistureContentPercent: 20, orderCode: "OR-26-001", formulationName: "Pure biochar", binName: "Bin" }], customerLocationId: "00000000-0000-4000-8000-000000000007", distanceKmOverride: null, distanceSource: null } as unknown as FormDelivery;
let client: QueryClient;
beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  state.preview.mockReset().mockResolvedValue({ success: true, data: { basisFingerprint: "fresh-basis", blockingMessage: null } });
  state.drift.mockReset().mockResolvedValue({ success: true, data: { ...drift, hasDrift: false, currentDistanceKm: 42 } });
  state.refresh.mockReset();
  state.lockedReason = null;
  state.siblings = false;
  state.mix = false;
  state.exactStock.mockReset();
  state.historyPending = false;
  state.posted = [true, true];
  state.creditPreview.mockReset().mockResolvedValue({ success: true, data: { batches: [], heldOut: false, basis: "planned", sourceRunCount: 0, unbatchedRunCount: 0 } });
  state.sources = [[{ layerId: ids.a, moisturePercent: 20 }], [{ layerId: ids.a, moisturePercent: 20 }]];
  Element.prototype.scrollIntoView = vi.fn();
  window.matchMedia = vi.fn().mockImplementation(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
});
afterEach(() => { cleanup(); client.clear(); });

async function open(record = delivery, onDistanceRefreshed?: () => Promise<void>, save = vi.fn()) {
  const view = render(<QueryClientProvider client={client}><DeliveryForm delivery={record} onSubmit={save} onDistanceRefreshed={onDistanceRefreshed} /></QueryClientProvider>);
  const reading = await screen.findByRole("spinbutton", { name: /^P1 moisture/ });
  await waitFor(() => expect((reading as HTMLInputElement).value).toBe("20"));
  return { save, reading, form: view.container.querySelector("form")!, button: screen.getByRole("button", { name: "Update delivery" }) };
}

it.each(["", "100"])("refuses to save an unchanged mass with a split reading of '%s'", async raw => {
  const { save, reading, form } = await open();
  fireEvent.change(reading, { target: { value: raw } });
  await act(async () => { fireEvent.submit(form); });
  expect(save).not.toHaveBeenCalled();
  expect(screen.getByText(raw ? "Enter a moisture from 0 to less than 100%." : "Enter the measured moisture.")).toBeTruthy();
});

it("refuses to save an unchanged mass with a selected sub-bin the load never reaches", async () => {
  const { save, form, button } = await open();
  fireEvent.click(screen.getByRole("button", { name: "Change the sub-bins in this load" }));
  fireEvent.click(await screen.findByRole("checkbox", { name: /^P2/ }));
  fireEvent.click(screen.getByRole("button", { name: "Move P2 up" }));
  fireEvent.click(screen.getByRole("button", { name: "Use this order" }));
  await waitFor(() => expect(screen.getByText(/Untick it under Change/)).toBeTruthy());
  await act(async () => { fireEvent.submit(form); });
  expect(save).not.toHaveBeenCalled();
  expect(button.hasAttribute("disabled")).toBe(true);
});

it("waits for the changed reading's preview before saving the correction", async () => {
  const { save, reading, form, button } = await open();
  let resolvePreview!: (value: unknown) => void;
  state.preview.mockImplementation(() => new Promise(resolve => { resolvePreview = resolve; }));
  fireEvent.change(reading, { target: { value: "30" } });
  await waitFor(() => expect(state.preview).toHaveBeenCalledWith(expect.objectContaining({ sources: [{ layerId: ids.a, moisturePercent: 30 }] })));
  expect(button.hasAttribute("disabled")).toBe(true);
  await act(async () => { fireEvent.submit(form); });
  expect(save).not.toHaveBeenCalled();
  await act(async () => { resolvePreview({ success: true, data: { basisFingerprint: "changed-basis", blockingMessage: null } }); });
  await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
  await act(async () => { fireEvent.submit(form); });
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ lines: [expect.objectContaining({ sources: [{ layerId: ids.a, moisturePercent: 30 }],
    correctsMovementId: ids.movement, basisFingerprint: "changed-basis" })] }), expect.any(Function), undefined);
});

it("allows a metadata-only save without requesting a stock correction preview", async () => {
  const { save, form } = await open();
  await act(async () => { fireEvent.submit(form); });
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ lines: [expect.objectContaining({ id: ids.line, deliveredWetMassKg: 100, moisturePercent: 20, sources: undefined })] }), expect.any(Function), undefined);
  // An unchanged line carries no stock correction at all.
  const [line] = save.mock.calls[0][0].lines;
  expect(line).not.toHaveProperty("correctsMovementId");
  expect(line).not.toHaveProperty("basisFingerprint");
  expect(state.preview).not.toHaveBeenCalled();
});

it("treats a saved reading typed again as 20.0 as unchanged, so the line is not posted again", async () => {
  const { save, reading, form } = await open();
  fireEvent.change(reading, { target: { value: "20.0" } });
  await act(async () => { fireEvent.submit(form); });
  const [line] = save.mock.calls[0][0].lines;
  expect(line).not.toHaveProperty("correctsMovementId");
  expect(line.sources).toBeUndefined();
  expect(state.preview).not.toHaveBeenCalled();
});

it("keeps a saved single-moisture draw on a split bin as saved on a metadata-only save", async () => {
  // Posted through the API with one moisture: valid on a split bin. History rebuilds its sub-bin from the allocations.
  state.posted = [false, false];
  const save = vi.fn();
  const { container } = render(<QueryClientProvider client={client}><DeliveryForm delivery={delivery} onSubmit={save} /></QueryClientProvider>);
  await screen.findByRole("spinbutton", { name: /^P1 moisture/ });
  await act(async () => { fireEvent.submit(container.querySelector("form")!); });
  // No readings are asked for, and the line is not posted again.
  expect(screen.queryByText("Enter the measured moisture.")).toBeNull();
  expect(save).toHaveBeenCalledTimes(1);
  const [line] = save.mock.calls[0][0].lines;
  expect(line).toMatchObject({ id: ids.line, deliveredWetMassKg: 100, moisturePercent: 20, sources: undefined });
  expect(line).not.toHaveProperty("correctsMovementId");
  expect(state.preview).not.toHaveBeenCalled();
});

it("asks a saved single-moisture draw on a split bin for readings once its wet mass changes", async () => {
  state.posted = [false, false];
  const save = vi.fn();
  const { container } = render(<QueryClientProvider client={client}><DeliveryForm delivery={delivery} onSubmit={save} /></QueryClientProvider>);
  await screen.findByRole("spinbutton", { name: /^P1 moisture/ });
  fireEvent.change(screen.getByRole("spinbutton", { name: /^Wet mass/ }), { target: { value: "90" } });
  await act(async () => { fireEvent.submit(container.querySelector("form")!); });
  expect(save).not.toHaveBeenCalled();
});

it("keeps a single-moisture order as saved while another order posts its bin again, and drops the repost once that edit is undone", async () => {
  state.siblings = true;
  state.posted = [false, true];
  const save = vi.fn();
  const two = { ...delivery, lines: [delivery.lines[0], { ...delivery.lines[0], id: ids.lineTwo, orderId: ids.orderTwo, deliveredWetMassKg: 40, orderCode: "OR-26-002" }] } as unknown as FormDelivery;
  const { container } = render(<QueryClientProvider client={client}><DeliveryForm delivery={two} onSubmit={save} /></QueryClientProvider>);
  const row = (index: number) => screen.getByTestId(`delivery-order-${index}`);
  fireEvent.click(within(await screen.findByTestId("delivery-order-1")).getAllByRole("button").find(button => button.hasAttribute("aria-controls"))!);
  const second = await within(row(1)).findByRole("spinbutton", { name: /Wet mass/ });
  fireEvent.change(second, { target: { value: "50" } });
  // The save posts the first order again at its saved moisture: its readings are not required.
  fireEvent.click(within(row(0)).getAllByRole("button").find(button => button.hasAttribute("aria-controls"))!);
  const firstReading = await within(row(0)).findByRole("spinbutton", { name: /^P1 moisture/ });
  expect((firstReading as HTMLInputElement).labels?.[0]?.textContent).not.toContain("Required");
  fireEvent.change(second, { target: { value: "40" } });
  await act(async () => { fireEvent.submit(container.querySelector("form")!); });
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  for (const line of save.mock.calls[0][0].lines) expect(line).not.toHaveProperty("correctsMovementId");
});

it("holds the trip's credit batch line while a bin posted again has no restore movement yet", async () => {
  state.siblings = true;
  state.historyPending = true;
  const two = { ...delivery, lines: [delivery.lines[0], { ...delivery.lines[0], id: ids.lineTwo, orderId: ids.orderTwo, deliveredWetMassKg: 40, orderCode: "OR-26-002" }] } as unknown as FormDelivery;
  render(<QueryClientProvider client={client}><DeliveryForm delivery={two} onSubmit={vi.fn()} /></QueryClientProvider>);
  // Removing the first saved order posts the bin again: the order left would otherwise plan against today's stock.
  fireEvent.click(await screen.findByRole("button", { name: "Remove OR-26-001" }));
  await waitFor(() => expect(screen.getAllByTestId(/^delivery-order-\d+$/)).toHaveLength(1));
  await new Promise((resolve) => setTimeout(resolve, 600));
  expect(state.creditPreview).not.toHaveBeenCalled();
  // The line says it is checking, not that a bin is missing.
  expect(screen.getByText(CREDIT_BATCH_LINE_PENDING)).toBeTruthy();
  expect(screen.queryByText(/^Choose /)).toBeNull();
});

it("keeps an unknown saved moisture unknown on a metadata-only save", async () => {
  state.mix = true;
  const save = vi.fn();
  const unknown = { ...delivery, lines: delivery.lines.map(line => ({ ...line, moistureContentPercent: null })) } as unknown as FormDelivery;
  const { container } = render(<QueryClientProvider client={client}><DeliveryForm delivery={unknown} onSubmit={save} /></QueryClientProvider>);
  await screen.findByRole("spinbutton", { name: /^Moisture/ });
  await act(async () => { fireEvent.submit(container.querySelector("form")!); });
  // No reading is asked for, none is sent, and the line is not posted again.
  expect(save).toHaveBeenCalledTimes(1);
  const [line] = save.mock.calls[0][0].lines;
  expect(line.moisturePercent).toBeUndefined();
  expect(line).not.toHaveProperty("correctsMovementId");
  expect(state.preview).not.toHaveBeenCalled();
  // The reading is not marked required until the order's stock changes.
  const moistureLabel = () => (screen.getByRole("spinbutton", { name: /^Moisture/ }) as HTMLInputElement).labels?.[0]?.textContent ?? "";
  expect(moistureLabel()).not.toContain("Required");
  fireEvent.change(screen.getByRole("spinbutton", { name: /^Wet mass/ }), { target: { value: "410" } });
  await waitFor(() => expect(moistureLabel()).toContain("Required"));
});

it("previews a changed order beside a saved sibling on its bin with every line, its place and the bin's first saved draw", async () => {
  state.siblings = true;
  const two = { ...delivery, lines: [...delivery.lines, { ...delivery.lines[0], id: ids.lineTwo, orderId: ids.orderTwo, deliveredWetMassKg: 60, orderCode: "OR-26-002" }] } as unknown as FormDelivery;
  render(<QueryClientProvider client={client}><DeliveryForm delivery={two} onSubmit={vi.fn()} /></QueryClientProvider>);
  // Two orders start closed: open the second, then change its reading.
  fireEvent.click(within(await screen.findByTestId("delivery-order-1")).getAllByRole("button").find(button => button.hasAttribute("aria-controls"))!);
  const reading = await within(screen.getByTestId("delivery-order-1")).findByRole("spinbutton", { name: /^P1 moisture/ });
  await waitFor(() => expect((reading as HTMLInputElement).value).toBe("20"));
  fireEvent.change(reading, { target: { value: "30" } });
  // The save reverses both draws and posts both again in list order, so the preview plans the same way.
  await waitFor(() => expect(state.preview).toHaveBeenCalledWith(
    expect.objectContaining({ storageLocationId: ids.bin, wetMassKg: 60, correctsMovementId: ids.movementTwo }),
    [
      expect.objectContaining({ id: ids.line, deliveredWetMassKg: 100, moisturePercent: 20 }),
      expect.objectContaining({ id: ids.lineTwo, deliveredWetMassKg: 60, sources: [{ layerId: ids.a, moisturePercent: 30 }], correctsMovementId: ids.movementTwo }),
    ],
    1,
    ids.movement,
  ));
});

// Each sub-bin holds 1,000 kg of solids (1,250 kg wet at 20%). The first saved order took 1,000 kg wet
// (800 kg solids) from P1; the second took 400 kg wet: P1's last 250 kg, then 150 kg from P2.
async function openSplitSiblings() {
  state.siblings = true;
  state.sources = [[{ layerId: ids.a, moisturePercent: 20 }], [{ layerId: ids.a, moisturePercent: 20 }, { layerId: ids.b, moisturePercent: 20 }]];
  const two = { ...delivery, lines: [{ ...delivery.lines[0], deliveredWetMassKg: 1000 },
    { ...delivery.lines[0], id: ids.lineTwo, orderId: ids.orderTwo, deliveredWetMassKg: 400, orderCode: "OR-26-002" }] } as unknown as FormDelivery;
  render(<QueryClientProvider client={client}><DeliveryForm delivery={two} onSubmit={vi.fn()} /></QueryClientProvider>);
  const row = (index: number) => screen.getByTestId(`delivery-order-${index}`);
  const openRow = async (index: number) => fireEvent.click(within(await screen.findByTestId(`delivery-order-${index}`)).getAllByRole("button").find(button => button.hasAttribute("aria-controls"))!);
  return { row, openRow };
}

it("reads a changed saved order's sub-bins after the saved order above it, as the save posts the bin again", async () => {
  const { row, openRow } = await openSplitSiblings();
  await openRow(1);
  await within(row(1)).findByRole("spinbutton", { name: /^P2 moisture/ });
  fireEvent.change(within(row(1)).getByRole("spinbutton", { name: /Wet mass/ }), { target: { value: "410" } });
  // P1 still holds only what the first order leaves, so the load reaches P2 and keeps both readings.
  await waitFor(() => expect(state.preview).toHaveBeenCalledWith(
    expect.objectContaining({ wetMassKg: 410, correctsMovementId: ids.movementTwo, sources: [{ layerId: ids.a, moisturePercent: 20 }, { layerId: ids.b, moisturePercent: 20 }] }),
    [expect.objectContaining({ id: ids.line }), expect.objectContaining({ id: ids.lineTwo, deliveredWetMassKg: 410 })],
    1,
    ids.movement,
  ));
  expect(within(row(1)).queryByText(/Untick/)).toBeNull();
});

it("holds the trip batch preview until every shared-bin order has its save request", async () => {
  const { row, openRow } = await openSplitSiblings();
  await openRow(1);
  const reading = await within(row(1)).findByRole("spinbutton", { name: /^P2 moisture/ });
  fireEvent.change(reading, { target: { value: "" } });
  expect(await screen.findByText("Credit batch: Complete each order on the shared bin.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "How the credit batch is chosen" })).toBeTruthy();
  await new Promise(resolve => setTimeout(resolve, PREVIEW_SETTLE_MS * 2));
  expect(state.creditPreview.mock.calls.some(([input]) => input.kind === "delivery-trip" && input.draws.some((line: { bin?: unknown }) => line.bin))).toBe(false);
  await openRow(1); // Close the row before submitting.
  const update = screen.getByRole("button", { name: "Update delivery" });
  expect(update.hasAttribute("disabled")).toBe(false);
  fireEvent.click(update);
  const missing = await within(row(1)).findByRole("spinbutton", { name: /^P2 moisture/, description: /Enter the measured moisture/ });
  fireEvent.change(missing, { target: { value: "30" } });
  await waitFor(() => expect(state.preview).toHaveBeenCalledWith(expect.objectContaining({ wetMassKg: 400 }), expect.any(Array), 1, ids.movement));
  const [, lines] = state.preview.mock.calls.find(([input]) => input.wetMassKg === 400)!;
  await waitFor(() => expect(state.creditPreview).toHaveBeenCalledWith(expect.objectContaining({
    kind: "delivery-trip", draws: [0, 1].map(position => expect.objectContaining({ group: { lines, position, restoreMovementId: ids.movement } })),
  })));
});

it("moves the saved order below to the next sub-bin once the order above empties P1", async () => {
  const at = delivery.deliveryDate.toISOString();
  const layers = [ids.a, ids.b].map((id, index) => ({ id, placedAt: at, postingSequence: BigInt(index), establishedDryBiocharKg: 1000,
    remainingDryBiocharKg: 1000, ingredientDrySolidsKg: 0, runs: [{ productionRunId: id, establishedDryKg: 1000, remainingDryKg: 1000 }] }));
  state.preview.mockImplementation(async (input, lines, target) => {
    let remaining = layers as Parameters<typeof planOutputStock>[0];
    for (const [position, line] of (lines ?? []).entries()) {
      const sources = position === target ? input.sources : line.sources ?? state.sources[position];
      try {
        remaining = planOutputStock(remaining, at, { kind: "ordered", wetKg: line.deliveredWetMassKg, sources }).remainingLayers;
      } catch (error) {
        if (!(error instanceof UntickSubBinError)) throw error;
        return { success: true, data: { refusedPosition: position, blockingMessage: "P1 is empty." } };
      }
    }
    return { success: true, data: { blockingMessage: null } };
  });
  const { row, openRow } = await openSplitSiblings();
  await openRow(0);
  await within(row(0)).findByRole("spinbutton", { name: /^P1 moisture/ });
  fireEvent.change(within(row(0)).getByRole("spinbutton", { name: /Wet mass/ }), { target: { value: "1250" } });
  // The first order's preview plans the bin as the save posts it again: the second order as saved after it.
  await waitFor(() => expect(state.preview).toHaveBeenCalledWith(
    expect.objectContaining({ wetMassKg: 1250, correctsMovementId: ids.movement }),
    [expect.objectContaining({ id: ids.line, deliveredWetMassKg: 1250 }), expect.objectContaining({ id: ids.lineTwo, deliveredWetMassKg: 400 })],
    0,
    ids.movement,
  ));
  // The second order reads what the first leaves (P2 only), but stays as saved: only its own edits change it.
  await openRow(1);
  expect(within(row(1)).queryByRole("spinbutton", { name: /^P1 moisture/ })).toBeNull();
  expect(await within(row(1)).findByText("P1 is empty.")).toBeTruthy();
  expect(within(row(0)).queryByText(/P1 is empty/)).toBeNull();
  // The edited order names the order its draw pushed out, so the operator knows why Save is disabled.
  expect(within(row(0)).getByText(/^With this wet mass, .+ no longer fits in the bin\.$/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Update delivery" }).hasAttribute("disabled")).toBe(true);
  expect(state.preview).not.toHaveBeenCalledWith(expect.objectContaining({ correctsMovementId: ids.movementTwo }), expect.anything(), expect.anything(), expect.anything());
});

it("clears a legacy zero distance override when saving a metadata edit", async () => {
  const { save, form } = await open({ ...delivery, distanceKmOverride: 0, distanceSource: "manual", distanceNote: "Legacy override note" });
  await act(async () => { fireEvent.submit(form); });
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ distanceKmOverride: null, distanceNote: null }), expect.any(Function), undefined);
});

// The two-state distance field's request mapping (GLOSSARY "Distance override").
const distanceInput = () => screen.getByRole("spinbutton", { name: /One-way distance/ }) as HTMLInputElement;
const OVERRIDE = "Override the one-way distance";
const RESET = "Reset to the location default";
const overridden = { ...delivery, distanceKmOverride: 60, distanceSource: "document", distanceNote: "Detour" } as unknown as FormDelivery;

it("shows the derived distance read-only and omits it on save", async () => {
  const { save, form } = await open({ ...delivery, recordedDistanceKm: 42, recordedDistanceSource: "manual" } as unknown as FormDelivery);
  expect(distanceInput().readOnly).toBe(true);
  expect(distanceInput().value).toBe("42");
  // Provenance reads behind the label's ⓘ, not as a visible state label.
  expect(screen.queryByText("Location default")).toBeNull();
  expect(screen.getByText("From the location default. Source: Manual entry.")).toBeTruthy();
  await act(async () => { fireEvent.submit(form); });
  expect(save).toHaveBeenCalledWith(expect.objectContaining({
    distanceKmOverride: undefined, distanceSource: undefined, distanceNote: undefined,
  }), expect.any(Function), undefined);
});

it("sets an override with its source and note", async () => {
  const { save, form } = await open({ ...delivery, recordedDistanceKm: 42, recordedDistanceSource: "manual" } as unknown as FormDelivery);
  fireEvent.click(screen.getByRole("button", { name: OVERRIDE }));
  expect(distanceInput().readOnly).toBe(false);
  expect(document.activeElement).toBe(distanceInput());
  fireEvent.change(distanceInput(), { target: { value: "60" } });
  fireEvent.change(screen.getByRole("combobox", { name: /Distance source/ }), { target: { value: "document" } });
  fireEvent.change(screen.getByRole("textbox", { name: /Distance note/ }), { target: { value: "Bridge closed" } });
  expect(screen.getByText("Override. Location default is 42 km.")).toBeTruthy();
  await act(async () => { fireEvent.submit(form); });
  expect(save).toHaveBeenCalledWith(expect.objectContaining({
    distanceKmOverride: 60, distanceSource: "document", distanceNote: "Bridge closed",
  }), expect.any(Function), undefined);
});

it("refuses an override with no distance", async () => {
  const { save, form } = await open();
  fireEvent.click(screen.getByRole("button", { name: OVERRIDE }));
  await act(async () => { fireEvent.submit(form); });
  expect(save).not.toHaveBeenCalled();
  expect(screen.getByText("Enter a distance, or reset the override.")).toBeTruthy();
});

it("preserves a saved override by omitting it", async () => {
  const { save, form } = await open(overridden);
  expect(distanceInput().value).toBe("60");
  expect(screen.getByRole("button", { name: RESET })).toBeTruthy();
  await act(async () => { fireEvent.submit(form); });
  expect(save).toHaveBeenCalledWith(expect.objectContaining({
    distanceKmOverride: undefined, distanceSource: undefined, distanceNote: undefined,
  }), expect.any(Function), undefined);
});

it("clears a saved override with null and returns to the derived distance", async () => {
  const { save, form } = await open({ ...overridden, recordedDistanceKm: 42, recordedDistanceSource: "manual" } as unknown as FormDelivery);
  fireEvent.click(screen.getByRole("button", { name: RESET }));
  expect(distanceInput().readOnly).toBe(true);
  expect(distanceInput().value).toBe("42");
  expect(screen.queryByRole("combobox", { name: /Distance source/ })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: OVERRIDE }));
  await act(async () => { fireEvent.submit(form); });
  expect(save).toHaveBeenCalledWith(expect.objectContaining({
    distanceKmOverride: null, distanceSource: undefined, distanceNote: null,
  }), expect.any(Function), undefined);
});

// A Sent refusal puts the saved override back, the open panel included.
const sentRefusal = () => vi.fn((_data, onRefusal) => onRefusal(new ActionError({
  error: "Sent to a Removal.", code: "certification_locked",
  issues: [{ path: ["distanceKmOverride"], code: "certification_locked", message: "Sent to a Removal." }],
}), "Delivery was not saved."));

it("closes a newly opened override after a Sent refusal restores the saved distance", async () => {
  const { form } = await open({ ...delivery, recordedDistanceKm: 42, recordedDistanceSource: "manual" } as unknown as FormDelivery, undefined, sentRefusal());
  fireEvent.click(screen.getByRole("button", { name: OVERRIDE }));
  fireEvent.change(distanceInput(), { target: { value: "60" } });
  await act(async () => { fireEvent.submit(form); });
  await waitFor(() => expect(distanceInput().readOnly).toBe(true));
  expect(distanceInput().value).toBe("42");
  expect(screen.queryByRole("combobox", { name: /Distance source/ })).toBeNull();
  expect(screen.getByRole("button", { name: OVERRIDE })).toBeTruthy();
});

it("restores a saved override the operator cleared before a Sent refusal", async () => {
  const { form } = await open({ ...overridden, recordedDistanceKm: 42, recordedDistanceSource: "manual" } as unknown as FormDelivery, undefined, sentRefusal());
  fireEvent.click(screen.getByRole("button", { name: RESET }));
  expect(distanceInput().value).toBe("42");
  await act(async () => { fireEvent.submit(form); });
  await waitFor(() => expect(distanceInput().value).toBe("60"));
  expect(screen.getByRole("button", { name: RESET })).toBeTruthy();
  expect((screen.getByRole("combobox", { name: /Distance source/ }) as HTMLSelectElement).value).toBe("document");
  expect((screen.getByRole("textbox", { name: /Distance note/ }) as HTMLInputElement).value).toBe("Detour");
});

// Edit mode: a compact refresh from location under the derived distance.
const recorded = { ...delivery, code: "DL-26-001", recordedDistanceKm: 42, recordedDistanceSource: "manual" } as unknown as FormDelivery;

it("offers a compact refresh from location only when the location distance changed", async () => {
  state.drift.mockResolvedValue({ success: true, data: drift });
  await open(recorded);
  const action = await screen.findByTestId("transport-distance-drift-action");
  expect(action.textContent).toContain("Location now 55 km.");
  expect((screen.getByRole("button", { name: "Refresh from location" }) as HTMLButtonElement).disabled).toBe(false);
});

it("shows no refresh action without drift or with an override", async () => {
  await open(recorded);
  await waitFor(() => expect(state.drift).toHaveBeenCalled());
  expect(screen.queryByTestId("transport-distance-drift-action")).toBeNull();
  cleanup();
  state.drift.mockClear().mockResolvedValue({ success: true, data: { ...drift, isOverridden: true, distanceKmOverride: 60 } });
  await open({ ...overridden, recordedDistanceKm: 42 } as unknown as FormDelivery);
  expect(screen.queryByTestId("transport-distance-drift-action")).toBeNull();
  expect(state.drift).not.toHaveBeenCalled();
});

it("asks to save or discard unsaved edits before refreshing", async () => {
  state.drift.mockResolvedValue({ success: true, data: drift });
  await open(recorded);
  await screen.findByTestId("transport-distance-drift-action");
  fireEvent.change(screen.getByRole("spinbutton", { name: /^Wet mass/ }), { target: { value: "120" } });
  await waitFor(() => expect(screen.getByTestId("transport-distance-drift-action").textContent).toContain("Save or discard"));
  expect(screen.getByTestId("transport-distance-drift-action").textContent).toContain("Save or discard your changes first.");
  expect((screen.getByRole("button", { name: "Refresh from location" }) as HTMLButtonElement).disabled).toBe(true);
});

it("refreshes with the drift's version and asks the sheet to reopen on the new one", async () => {
  state.drift.mockResolvedValue({ success: true, data: drift });
  state.refresh.mockResolvedValue({ success: true, data: { ...drift, expectedVersion: 4, recordedDistanceKm: 55, hasDrift: false } });
  const reopened = vi.fn(async () => undefined);
  const { save } = await open(recorded, reopened);
  fireEvent.click(await screen.findByRole("button", { name: "Refresh from location" }));
  const dialog = await screen.findByRole("dialog", { name: "Refresh distance from location?" });
  expect(dialog.textContent).toContain("The recorded distance changes from 42 km to 55 km");
  await act(async () => { fireEvent.click(within(dialog).getByRole("button", { name: "Refresh" })); });
  expect(state.refresh).toHaveBeenCalledWith({ entityId: ids.delivery, expectedVersion: 3 });
  await waitFor(() => expect(reopened).toHaveBeenCalledOnce());
  expect(save).not.toHaveBeenCalled();
});

// Date and time share the mass lock (#993): an Open delivery moves through one correction.
const LOCKED_REASON = "Correction blocked by application AP-001. Delete the application first.";
const dateInput = () => screen.getByLabelText(/Delivery date and time/) as HTMLInputElement;

it("posts a date-only change as a stock correction at the new time", async () => {
  const { save, form, button } = await open();
  expect(dateInput().disabled).toBe(false);
  fireEvent.change(dateInput(), { target: { value: "2026-10-02T09:30" } });
  await waitFor(() => expect(state.preview).toHaveBeenCalledWith(expect.objectContaining({
    correctsMovementId: ids.movement, occurredAt: "2026-10-02T09:30:00.000Z" })));
  await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
  await act(async () => { fireEvent.submit(form); });
  await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({
    deliveryDate: new Date("2026-10-02T09:30:00.000Z"), lines: [expect.objectContaining({ correctsMovementId: ids.movement, basisFingerprint: "fresh-basis" })] }), expect.any(Function), undefined));
});

it("shows a refusal caused by the new time under the date", async () => {
  const refusal = "This time moves the delivery past Lost mass (Oct 2, 2026, 08:00). Choose a time on the same side of that entry.";
  state.preview.mockResolvedValue({ success: true, data: { basisFingerprint: "fresh-basis", blockingMessage: refusal } });
  const { save, form } = await open();
  fireEvent.change(dateInput(), { target: { value: "2026-10-02T09:30" } });
  const field = dateInput().closest("[data-form-field]") ?? dateInput().parentElement!.parentElement!;
  await waitFor(() => expect(field.textContent).toContain(refusal));
  await act(async () => { fireEvent.submit(form); });
  expect(save).not.toHaveBeenCalled();
});

it("locks the date with the mass and explains why once", async () => {
  state.lockedReason = LOCKED_REASON;
  render(<QueryClientProvider client={client}><DeliveryForm delivery={delivery} onSubmit={vi.fn()} /></QueryClientProvider>);
  expect(await screen.findAllByText(LOCKED_REASON)).toHaveLength(1);
  expect(dateInput().disabled).toBe(true);
  expect((screen.getByRole("spinbutton", { name: /^Wet mass/ }) as HTMLInputElement).disabled).toBe(true);
});

it("names the locked order and its bin in the notice from two orders on", async () => {
  state.lockedReason = LOCKED_REASON;
  state.siblings = true;
  const two = { ...delivery, lines: [...delivery.lines, { ...delivery.lines[0], id: ids.lineTwo, orderId: ids.orderTwo, deliveredWetMassKg: 60, orderCode: "OR-26-002" }] } as unknown as FormDelivery;
  render(<QueryClientProvider client={client}><DeliveryForm delivery={two} onSubmit={vi.fn()} /></QueryClientProvider>);
  expect(await screen.findAllByText(`OR-26-001, Bin: ${LOCKED_REASON}`)).toHaveLength(1);
  // A locked order is refused on save, so neither order offers Remove; each says why.
  for (const code of ["OR-26-001", "OR-26-002"]) {
    const remove = screen.getByRole("button", { name: `Remove ${code}` });
    expect(remove.hasAttribute("disabled")).toBe(true);
    expect(remove.getAttribute("aria-description")).toBe(LOCKED_REASON);
  }
});

it("restores the saved delivery mass after a lineage refusal", async () => {
  const { save, form, button } = await open();
  save.mockImplementation((_data, onRefusal) => onRefusal(new ActionError({
    error: "Sent to a Removal.", code: "certification_locked",
    issues: [{ path: ["lines", 0, "sources"], code: "certification_locked", message: "Sent to a Removal." }],
  }), "Delivery was not saved."));
  const mass = screen.getByRole("spinbutton", { name: /^Wet mass/ }) as HTMLInputElement;
  fireEvent.change(mass, { target: { value: "120" } });
  await waitFor(() => expect(state.preview).toHaveBeenCalled());
  await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
  await act(async () => { fireEvent.submit(form); });
  await waitFor(() => expect(mass.value).toBe("100"));
  expect(screen.getByText("Locked. Your change was not saved.")).toBeTruthy();
});


it("restores a changed sub-bin reading when only sources are refused", async () => {
  const { save, reading, form, button } = await open();
  save.mockImplementation((_data, onRefusal) => onRefusal(new ActionError({
    error: "Sent to a Removal.", code: "certification_locked",
    issues: [{ path: ["lines", 0, "sources"], code: "certification_locked", message: "Sent to a Removal." }],
  }), "Delivery was not saved."));
  fireEvent.change(reading, { target: { value: "30" } });
  await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
  await act(async () => { fireEvent.submit(form); });
  await waitFor(() => expect((reading as HTMLInputElement).value).toBe("20"));
  expect(screen.getByText("Locked. Your change was not saved.")).toBeTruthy();
});

it("restores a refused order's own saved mass after an order above it was removed", async () => {
  state.siblings = true;
  const save = vi.fn((_data, onRefusal) => onRefusal(new ActionError({
    error: "Sent to a Removal.", code: "certification_locked",
    issues: [{ path: ["lines", 0, "deliveredWetMassKg"], code: "certification_locked", message: "Sent to a Removal." }],
  }), "Delivery was not saved."));
  const two = { ...delivery, lines: [delivery.lines[0], { ...delivery.lines[0], id: ids.lineTwo, orderId: ids.orderTwo, deliveredWetMassKg: 40, orderCode: "OR-26-002" }] } as unknown as FormDelivery;
  const { container } = render(<QueryClientProvider client={client}><DeliveryForm delivery={two} onSubmit={save} /></QueryClientProvider>);
  fireEvent.click(await screen.findByRole("button", { name: "Remove OR-26-001" }));
  await waitFor(() => expect(screen.getAllByTestId(/^delivery-order-\d+$/)).toHaveLength(1));
  // The second order now sits where the first was; a refusal of its mass (the save posts its bin again) puts
  // back its own 40 kg, not the first order's 100 kg.
  const mass = await within(screen.getByTestId("delivery-order-0")).findByRole("spinbutton", { name: /^Wet mass/ }) as HTMLInputElement;
  expect(mass.value).toBe("40");
  const button = screen.getByRole("button", { name: "Update delivery" });
  await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
  await act(async () => { fireEvent.submit(container.querySelector("form")!); });
  await waitFor(() => expect(save).toHaveBeenCalled());
  await waitFor(() => expect(mass.value).toBe("40"));
});

it.each(["one moisture", "positive remainder"] as const)("replays saved orders through the form with %s", async scenario => {
  const oneMoisture = scenario === "one moisture";
  const at = delivery.deliveryDate.toISOString();
  const layerIds = [ids.a, ids.b, "00000000-0000-4000-8000-00000000000d"];
  // Display precision hides the last digit. P1 holds just over 1 kg, and a
  // one-moisture replay takes just enough from P2 for the next kg to reach P3.
  const scale = BigInt(10) ** BigInt(13);
  const balances = [rational(scale + BigInt(1), scale), rational(oneMoisture ? scale + BigInt(9995) : scale - BigInt(1), scale), decimal(1)];
  const layers = layerIds.map((id, i) => ({ id, placedAt: at, postingSequence: BigInt(i), establishedDryBiocharKg: 2,
    remainingDryBiocharKg: 1, remainingSolidsKg: balances[i], ingredientDrySolidsKg: 0,
    runs: [{ productionRunId: id, establishedDryKg: 2, remainingDryKg: 1 }] }));
  const firstKg = oneMoisture ? 1.001 : 1;
  const moisture = oneMoisture ? 0.0999 : 0;
  const first = planOutputStock(layers, at, oneMoisture ? { kind: "wet", wetKg: firstKg, moisturePercent: moisture }
    : { kind: "ordered", wetKg: firstKg, sources: [{ layerId: ids.a, moisturePercent: moisture }] });
  const next = planOutputStock(first.remainingLayers, at, { kind: "wet", wetKg: 1, moisturePercent: 0 });
  const sources = next.allocations.map(({ layerId }) => ({ layerId, moisturePercent: 0 }));
  expect(sources.map(s => s.layerId)).toEqual(oneMoisture ? layerIds.slice(1) : layerIds.slice(0, 2));
  state.exactStock.mockResolvedValue({ stock: { status: "resolved", stockMode: "split",
    totals: { dryBiocharKg: decimal(3), estimatedWetKg: null, estimatedMoisturePercent: null },
    subBins: layerIds.map((layerId, i) => ({ layerId, code: `P${i + 1}`, placedAt: at, dryBiocharKg: decimal(1),
      solidsKg: balances[i], estimatedWetKg: decimal(1), estimatedMoisturePercent: decimal(0) })) } });
  state.siblings = true;
  state.posted = [!oneMoisture, true];
  state.sources = [first.allocations.map(({ layerId }) => ({ layerId, moisturePercent: moisture })), sources];
  const record = { ...delivery, lines: [{ ...delivery.lines[0], deliveredWetMassKg: firstKg, moistureContentPercent: moisture },
    { ...delivery.lines[0], id: ids.lineTwo, orderId: ids.orderTwo, deliveredWetMassKg: oneMoisture ? 1.001 : 0.5, orderCode: "OR-26-002" }] };
  const save = vi.fn();
  const { container } = render(<QueryClientProvider client={client}><DeliveryForm delivery={record} onSubmit={save} /></QueryClientProvider>);
  const row = within(await screen.findByTestId("delivery-order-1"));
  fireEvent.click(row.getAllByRole("button").find(button => button.hasAttribute("aria-controls"))!);
  await row.findByRole("spinbutton", { name: /^P2 moisture/ });
  fireEvent.change(row.getByRole("spinbutton", { name: /^Wet mass/ }), { target: { value: "1" } });
  await waitFor(() => expect(state.preview).toHaveBeenCalledWith(expect.objectContaining({ wetMassKg: 1, sources }),
    expect.any(Array), 1, ids.movement));
  for (const [index, id] of layerIds.entries()) {
    expect(!!row.queryByRole("spinbutton", { name: new RegExp(`^P${index + 1} moisture`) })).toBe(sources.some(s => s.layerId === id));
  }
  await waitFor(() => expect(screen.getByRole("button", { name: "Update delivery" }).hasAttribute("disabled")).toBe(false));
  await act(async () => { fireEvent.submit(container.querySelector("form")!); });
  await waitFor(() => expect(save.mock.calls[0]?.[0].lines[1].sources).toEqual(sources));
});
