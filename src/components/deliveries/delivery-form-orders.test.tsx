// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { planOutputStock } from "@/lib/output-stock/planner";
import { decimal } from "@/lib/output-stock/exact";
import { estimateStock, planWetRemovals, withMovement } from "@/lib/output-stock/moisture-estimate";
import type { RecordLockView } from "@/lib/record-lock-view";
import { DeliveryForm } from "./delivery-form";

type FormDelivery = NonNullable<React.ComponentProps<typeof DeliveryForm>["delivery"]>;

const ids = vi.hoisted(() => ({
  facility: "00000000-0000-4000-8000-000000000001", location: "00000000-0000-4000-8000-000000000002",
  orderOne: "00000000-0000-4000-8000-000000000003", orderTwo: "00000000-0000-4000-8000-000000000004",
  bin: "00000000-0000-4000-8000-000000000005", otherBin: "00000000-0000-4000-8000-000000000006",
  formulation: "00000000-0000-4000-8000-000000000007", otherFormulation: "00000000-0000-4000-8000-000000000008",
  a: "00000000-0000-4000-8000-00000000000a", b: "00000000-0000-4000-8000-00000000000b",
  line: "00000000-0000-4000-8000-00000000000c",
}));

const order = (id: string, code: string, quantityKg: number, formulationId: string) => ({
  id, code, name: `Order ${code}`, formulationId, formulationName: "Pure biochar", quantityKg, totalDeliveredKg: 0,
  customerLocationId: ids.location, customerName: "Customer", destinationName: "Site", destinationDistanceKm: 12, destinationDistanceSource: "manual",
});

const state = vi.hoisted(() => ({
  orders: [] as unknown[],
  subBinFailures: 0,
  preview: vi.fn(),
  matching: vi.fn(),
}));

vi.mock("@/fn/orders", () => ({ getOrdersForSelectFn: async () => ({ success: true, data: state.orders }) }));
vi.mock("@/fn/customers", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/fn/customers")>(),
  getDeliveryDestinationsFn: async () => ({ success: true, data: [{ id: ids.location, name: "Site", customerName: "Customer" }] }),
}));
vi.mock("@/fn/output-stock", () => ({
  getOutputStockHistoryFn: async () => ({ success: true, data: [] }),
  // Sub-bin P1 holds 400 kg of solids at 20%, so 500 kg wet; P2 holds 1,000 kg.
  getOutputSubBinsFn: async () => state.subBinFailures-- > 0 ? { success: false, error: "Sub-bins could not be loaded." } : ({ success: true, data: { stockMode: "split", drawOrder: "oldest_first", subBins: [[ids.a, "P1", 400], [ids.b, "P2", 1000]].map(([layerId, code, solidsKg]) => ({
    layerId, code, placedAt: "2026-09-12T12:00:00.000Z", dryMassKg: solidsKg, solidsKg, wetEstimateKg: Number(solidsKg) * 1.25, moisturePercent: 20, basis: null, recentMovements: [], ingredients: [],
  })) } }),
  getMatchingOutputBinsFn: (input: { formulationId: string }) => state.matching(input),
  previewOutputStockFn: (...args: unknown[]) => state.preview(...args),
}));
vi.mock("@/hooks/use-facility-context", () => ({
  useFacilityContext: () => ({ facilityId: ids.facility }), useFacilityClock: () => ({ timeZone: "UTC" }),
}));
vi.mock("@/hooks/use-facilities", () => ({ useFacility: () => ({ data: null }) }));
vi.mock("@/hooks/use-entities", () => ({
  useEntityOptions: () => ({ data: [] }),
  useEntityById: (_type: string, id: string | undefined) => ({ data: id ? { id, code: id.slice(-2), name: `Bin ${id.slice(-2)}` } : null }),
}));
vi.mock("@/components/transport-legs", () => ({ TransportRoutePreview: () => null }));
vi.mock("@/components/credit-batches/record-credit-batch-line", () => ({ RecordCreditBatchLine: () => null }));
vi.mock("@/components/storage-locations/output-stock-preview", () => ({ OutputStockPreview: () => null }));
vi.mock("./delivery-stock-details", () => ({ DeliveryStockDetails: () => null }));
vi.mock("./delivery-trailing-sections", () => ({ DeliveryEvidenceSection: () => null }));

let client: QueryClient;
beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  state.orders = [order(ids.orderOne, "OR-1", 500, ids.formulation), order(ids.orderTwo, "OR-2", 300, ids.formulation)];
  state.subBinFailures = 0;
  state.preview.mockReset().mockResolvedValue({ success: true, data: { basisFingerprint: "basis", blockingMessage: null, reestimate: null, discrepancySolidsKg: 0 } });
  state.matching.mockReset().mockResolvedValue({ success: true, data: [{ id: ids.bin, code: "B1", name: "Bin 05", dryMassKg: 1400, estimatedWetMassKg: 1750 }] });
  Element.prototype.scrollIntoView = vi.fn();
  window.matchMedia = vi.fn().mockImplementation(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
});
afterEach(() => { cleanup(); client.clear(); });

const renderForm = (props: Partial<React.ComponentProps<typeof DeliveryForm>> = {}) =>
  render(<QueryClientProvider client={client}><DeliveryForm onSubmit={vi.fn()} {...props} /></QueryClientProvider>);

async function pickLocation() {
  const trigger = screen.getByRole("combobox", { name: /^Customer location/ });
  await waitFor(() => expect(trigger.hasAttribute("disabled")).toBe(false));
  fireEvent.click(trigger);
  fireEvent.click(await screen.findByTestId(`entity-option-${ids.location}`));
}

async function pickOrder(row: number, orderId: string) {
  const trigger = await within(screen.getByTestId(`delivery-order-${row}`)).findByRole("combobox", { name: /^Order/ });
  fireEvent.click(trigger);
  fireEvent.click(await screen.findByTestId(`entity-option-${orderId}`));
}

const wetMass = (row: number) => within(screen.getByTestId(`delivery-order-${row}`)).getByRole("spinbutton", { name: /^Wet mass/ }) as HTMLInputElement;

it("plans the second order on a shared bin after the first: it reads the sub-bin the first one leaves", async () => {
  renderForm();
  await pickLocation();
  await pickOrder(0, ids.orderOne);
  // The only bin with stock is picked, and the whole open 500 kg: all of P1 at its 20% estimate.
  await waitFor(() => expect(wetMass(0).value).toBe("500"));
  const first = screen.getByTestId("delivery-order-0");
  fireEvent.change(await within(first).findByRole("spinbutton", { name: /^P1 moisture/ }), { target: { value: "20" } });

  fireEvent.click(screen.getByRole("button", { name: "Add order" }));
  await pickOrder(1, ids.orderTwo);
  // The bin keeps 1,250 kg after the first order, so the second takes its open 300 kg.
  await waitFor(() => expect(wetMass(1).value).toBe("300"));
  const second = screen.getByTestId("delivery-order-1");
  // P1 is empty once the first order is loaded: the second order starts in P2.
  const p2 = await within(second).findByRole("spinbutton", { name: /^P2 moisture/ });
  expect(within(second).queryByRole("spinbutton", { name: /^P1 moisture/ })).toBeNull();
  fireEvent.change(p2, { target: { value: "25" } });

  // The preview plans both orders in list order and returns the second one's draw.
  await waitFor(() => expect(state.preview).toHaveBeenCalledWith(
    expect.objectContaining({ storageLocationId: ids.bin, kind: "delivery", wetMassKg: 300, sources: [{ layerId: ids.b, moisturePercent: 25 }] }),
    [
      expect.objectContaining({ orderId: ids.orderOne, deliveredWetMassKg: 500, sources: [{ layerId: ids.a, moisturePercent: 20 }] }),
      expect.objectContaining({ orderId: ids.orderTwo, deliveredWetMassKg: 300, sources: [{ layerId: ids.b, moisturePercent: 25 }] }),
    ],
    1,
    // A new delivery has no saved draw to restore.
    undefined,
  ));
});

it("names an order above that does not fit without blaming the order below", async () => {
  renderForm();
  await pickLocation();
  await pickOrder(0, ids.orderOne);
  await waitFor(() => expect(wetMass(0).value).toBe("500"));
  fireEvent.change(await within(screen.getByTestId("delivery-order-0")).findByRole("spinbutton", { name: /^P1 moisture/ }), { target: { value: "20" } });
  fireEvent.click(screen.getByRole("button", { name: "Add order" }));
  await pickOrder(1, ids.orderTwo);
  await waitFor(() => expect(wetMass(1).value).toBe("300"));
  // The first order is refused when the second previews: the second order's mass plays no part in it.
  state.preview.mockResolvedValue({ success: true, data: { refusedPosition: 0, blockingMessage: "Only 400 kg remains." } });
  fireEvent.change(await within(screen.getByTestId("delivery-order-1")).findByRole("spinbutton", { name: /^P2 moisture/ }), { target: { value: "25" } });
  const second = screen.getByTestId("delivery-order-1");
  expect(await within(second).findByText("OR-1 does not fit in the bin, so this order shows no stock preview.")).toBeTruthy();
  expect(within(second).queryByText(/With this wet mass/)).toBeNull();
});

it("prefills the next order from the wet balance the save re-estimates after the preceding draw", async () => {
  const at = "2026-09-12T12:00:00.000Z";
  const layers = [ids.a, ids.b].map((id, i) => {
    const dry = i === 0 ? 400 : 1000;
    return { id, placedAt: at, postingSequence: BigInt(i), establishedDryBiocharKg: dry, remainingDryBiocharKg: dry, ingredientDrySolidsKg: 0,
      runs: [{ productionRunId: id, establishedDryKg: dry, remainingDryKg: dry }] };
  });
  const saved = planOutputStock(layers, at, { kind: "ordered", wetKg: 500, sources: [{ layerId: ids.a, moisturePercent: 80 }] });
  const bases = saved.remainingLayers.map(layer => ({ layerId: layer.id, placedAt: at,
    remainingSolidsKg: layer.remainingSolidsKg ?? decimal(layer.remainingDryBiocharKg),
    recorded: { solidsKg: decimal(layer.establishedDryBiocharKg), wetKg: decimal(Number(layer.establishedDryBiocharKg) * 1.25) },
    readings: [], removals: [] }));
  const left = estimateStock(withMovement(bases, { readings: [], removals: planWetRemovals(saved) }, at, BigInt(1), "delivery"), at).wetKg;
  expect(left).toBe(2750);
  // Picking the second order need not wait for the network to return the first preview.
  state.preview.mockImplementation(() => new Promise(() => {}));
  state.orders = [order(ids.orderOne, "OR-1", 500, ids.formulation), order(ids.orderTwo, "OR-2", 3000, ids.formulation)];
  renderForm();
  await pickLocation();
  await pickOrder(0, ids.orderOne);
  fireEvent.change(await screen.findByRole("spinbutton", { name: /^P1 moisture/ }), { target: { value: "80" } });
  await waitFor(() => expect(state.preview).toHaveBeenCalled());
  fireEvent.click(screen.getByRole("button", { name: "Add order" }));
  await pickOrder(1, ids.orderTwo);
  await waitFor(() => expect(wetMass(1).value).toBe(String(left)));
  fireEvent.change(wetMass(1), { target: { value: "" } });
  expect(await within(screen.getByTestId("delivery-order-1")).findByText("2,750 kg wet mass available to this order")).toBeTruthy();
});

it("reserves the second order's mass when replacing the first order", async () => {
  const replacement = "00000000-0000-4000-8000-00000000000d";
  state.orders = [order(ids.orderOne, "OR-1", 400, ids.formulation), order(ids.orderTwo, "OR-2", 300, ids.formulation),
    order(replacement, "OR-3", 1000, ids.formulation)];
  state.matching.mockResolvedValue({ success: true, data: [{ id: ids.bin, estimatedWetMassKg: 1000 }] });
  renderForm();
  await pickLocation();
  await pickOrder(0, ids.orderOne);
  await waitFor(() => expect(wetMass(0).value).toBe("400"));
  fireEvent.click(screen.getByRole("button", { name: "Add order" }));
  await pickOrder(1, ids.orderTwo);
  await waitFor(() => expect(wetMass(1).value).toBe("300"));
  fireEvent.click(within(screen.getByTestId("delivery-order-0")).getAllByRole("button").find(button => button.hasAttribute("aria-controls"))!);
  await pickOrder(0, replacement);
  await waitFor(() => expect(wetMass(0).value).toBe("700"));
});

it("keeps a slow bin lookup for an earlier order from writing over the order picked after it", async () => {
  state.orders = [order(ids.orderOne, "OR-1", 500, ids.formulation), order(ids.orderTwo, "OR-2", 300, ids.otherFormulation)];
  const answers: Record<string, (value: unknown) => void> = {};
  state.matching.mockImplementation(({ formulationId }: { formulationId: string }) => new Promise((resolve) => { answers[formulationId] = resolve; }));
  renderForm();
  await pickLocation();
  await pickOrder(0, ids.orderOne);
  await waitFor(() => expect(answers[ids.formulation]).toBeDefined());
  // The operator changes the order before the first lookup answers.
  await pickOrder(0, ids.orderTwo);
  await waitFor(() => expect(answers[ids.otherFormulation]).toBeDefined());
  await act(async () => { answers[ids.otherFormulation]({ success: true, data: [{ id: ids.otherBin, code: "B2", name: "Bin 06", dryMassKg: 800, estimatedWetMassKg: 1000 }] }); });
  await waitFor(() => expect(wetMass(0).value).toBe("300"));
  await act(async () => { answers[ids.formulation]({ success: true, data: [{ id: ids.bin, code: "B1", name: "Bin 05", dryMassKg: 1400, estimatedWetMassKg: 1750 }] }); });
  expect(wetMass(0).value).toBe("300");
  expect(within(screen.getByTestId("delivery-order-0")).getByRole("combobox", { name: /^Source bin/ }).textContent).toContain("Bin 06");
});

it("keeps a typed wet mass when the order changes, even when it equals the last prefill", async () => {
  renderForm();
  await pickLocation();
  await pickOrder(0, ids.orderOne);
  await waitFor(() => expect(wetMass(0).value).toBe("500"));
  // The operator types another mass, then the prefilled one again: it is now theirs.
  fireEvent.change(wetMass(0), { target: { value: "450" } });
  fireEvent.change(wetMass(0), { target: { value: "500" } });
  await pickOrder(0, ids.orderTwo);
  await waitFor(() => expect(within(screen.getByTestId("delivery-order-0")).getByText("200 kg more than OR-2 has open")).toBeTruthy());
  // Let the bin lookup for OR-2 answer: the 500 kg stays.
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
  expect(wetMass(0).value).toBe("500");
});

it("offers no Add order on a Sent delivery that only takes its first vehicle", async () => {
  const lock: RecordLockView = { level: "sent", heldBy: [], usedBy: [], freeFields: [], howToFree: null, returnedBy: [], canAssignDeliveryVehicle: true };
  const delivery = { id: "delivery-one", facilityId: ids.facility, customerLocationId: ids.location, deliveryDate: new Date("2026-10-01T12:00:00Z"),
    lines: [{ id: ids.line, orderId: ids.orderOne, storageLocationId: ids.bin, deliveredWetMassKg: 100, moistureContentPercent: 20, orderCode: "OR-1", formulationName: "Pure biochar", binName: "Bin" }],
    distanceKmOverride: null, distanceSource: null } as unknown as FormDelivery;
  renderForm({ delivery, lock });
  await screen.findByTestId("delivery-order-0");
  // OR-2 is still open at the location, yet the trip's orders are fixed.
  await waitFor(() => expect(screen.getByRole("combobox", { name: /^Customer location/ }).textContent).toContain("Site"));
  expect(screen.queryByRole("button", { name: "Add order" })).toBeNull();
});

it("keeps the entered orders when the same location is picked again", async () => {
  renderForm();
  await pickLocation();
  await pickOrder(0, ids.orderOne);
  await waitFor(() => expect(wetMass(0).value).toBe("500"));
  fireEvent.click(screen.getByRole("button", { name: "Add order" }));
  await pickOrder(1, ids.orderTwo);
  await waitFor(() => expect(wetMass(1).value).toBe("300"));
  await pickLocation();
  expect(screen.getAllByTestId(/^delivery-order-\d+$/)).toHaveLength(2);
  expect(wetMass(0).value).toBe("500");
  expect(wetMass(1).value).toBe("300");
});

it("offers an archived location on a new delivery only while one of its orders is still open", async () => {
  // Neither location is among the active destinations (archived, or its customer is).
  const archivedOpen = "00000000-0000-4000-8000-0000000000a1";
  const archivedDone = "00000000-0000-4000-8000-0000000000a2";
  state.orders = [
    { ...order(ids.orderOne, "OR-1", 500, ids.formulation), customerLocationId: archivedOpen },
    { ...order(ids.orderTwo, "OR-2", 300, ids.formulation), customerLocationId: archivedDone, totalDeliveredKg: 300 },
  ];
  renderForm();
  const trigger = screen.getByRole("combobox", { name: /^Customer location/ });
  await waitFor(() => expect(trigger.hasAttribute("disabled")).toBe(false));
  fireEvent.click(trigger);
  await screen.findByTestId(`entity-option-${ids.location}`);
  expect(screen.getByTestId(`entity-option-${archivedOpen}`)).toBeTruthy();
  expect(screen.queryByTestId(`entity-option-${archivedDone}`)).toBeNull();
});

it("offers to try a failed sub-bin lookup again beside its message", async () => {
  state.subBinFailures = 1;
  renderForm();
  await pickLocation();
  await pickOrder(0, ids.orderOne);
  const first = screen.getByTestId("delivery-order-0");
  expect(await within(first).findByText("Sub-bins could not be loaded.")).toBeTruthy();
  fireEvent.click(within(first).getByRole("button", { name: "Try again" }));
  expect(await within(first).findByRole("spinbutton", { name: /^P1 moisture/ })).toBeTruthy();
  expect(within(first).queryByText("Sub-bins could not be loaded.")).toBeNull();
});

it("asks before another location drops the orders entered, and keeps them on Keep editing", async () => {
  const otherLocation = "00000000-0000-4000-8000-0000000000b1";
  const otherOrder = "00000000-0000-4000-8000-0000000000b2";
  state.orders = [...state.orders, { ...order(otherOrder, "OR-3", 200, ids.formulation), customerLocationId: otherLocation, destinationName: "Other site" }];
  renderForm();
  await pickLocation();
  await pickOrder(0, ids.orderOne);
  await waitFor(() => expect(wetMass(0).value).toBe("500"));
  const pickOther = async () => {
    fireEvent.click(screen.getByRole("combobox", { name: /^Customer location/ }));
    fireEvent.click(await screen.findByTestId(`entity-option-${otherLocation}`));
  };
  await pickOther();
  expect(await screen.findByText("A delivery goes to one customer location. Changing it removes the order entered for Site.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
  await waitFor(() => expect(screen.queryByText("Discard unsaved changes?")).toBeNull());
  expect(wetMass(0).value).toBe("500");
  expect(screen.getByRole("combobox", { name: /^Customer location/ }).textContent).toContain("Site");

  await pickOther();
  fireEvent.click(await screen.findByRole("button", { name: "Discard changes" }));
  await waitFor(() => expect(screen.getByRole("combobox", { name: /^Customer location/ }).textContent).toContain("Other site"));
  expect(screen.getAllByTestId(/^delivery-order-\d+$/)).toHaveLength(1);
  expect(within(screen.getByTestId("delivery-order-0")).getByRole("combobox", { name: /^Order/ }).textContent).not.toContain("OR-1");
});

it("puts the focus on the new order's Order picker after Add order", async () => {
  renderForm();
  await pickLocation();
  await pickOrder(0, ids.orderOne);
  await waitFor(() => expect(wetMass(0).value).toBe("500"));
  fireEvent.click(screen.getByRole("button", { name: "Add order" }));
  await waitFor(() => expect(document.activeElement?.id).toBe("lines.1.orderId"));
});

it("counts an incomplete first order before prefilling a third order on the bin", async () => {
  const third = "00000000-0000-4000-8000-00000000000d";
  state.orders = [order(ids.orderOne, "OR-1", 400, ids.formulation), order(ids.orderTwo, "OR-2", 300, ids.formulation),
    order(third, "OR-3", 1000, ids.formulation)];
  state.matching.mockResolvedValue({ success: true, data: [{ id: ids.bin, estimatedWetMassKg: 1000 }] });
  state.preview.mockResolvedValue({ success: true, data: { afterEstimatedWetKg: 700 } });
  renderForm();
  await pickLocation();
  await pickOrder(0, ids.orderOne);
  await waitFor(() => expect(wetMass(0).value).toBe("400"));
  fireEvent.click(screen.getByRole("button", { name: "Add order" }));
  await pickOrder(1, ids.orderTwo);
  fireEvent.change(await within(screen.getByTestId("delivery-order-1")).findByRole("spinbutton", { name: /^P1 moisture/ }), { target: { value: "20" } });
  await waitFor(() => expect(state.preview).toHaveBeenCalled());
  fireEvent.click(screen.getByRole("button", { name: "Add order" }));
  await pickOrder(2, third);
  await waitFor(() => expect(wetMass(2).value).toBe("300"));
});

it("uses the edited first order when a pending bin lookup finishes", async () => {
  state.orders = [order(ids.orderOne, "OR-1", 300, ids.formulation), order(ids.orderTwo, "OR-2", 2000, ids.formulation)];
  const bins = { success: true, data: [{ id: ids.bin, code: "B1", name: "Bin", estimatedWetMassKg: 1750 }] };
  let finish!: (value: typeof bins) => void;
  state.matching.mockResolvedValue(bins);
  state.preview.mockImplementation(() => new Promise(() => {}));
  renderForm();
  await pickLocation();
  await pickOrder(0, ids.orderOne);
  fireEvent.change(await screen.findByRole("spinbutton", { name: /^P1 moisture/ }), { target: { value: "20" } });
  await waitFor(() => expect(state.preview).toHaveBeenCalled());
  state.matching.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  fireEvent.click(screen.getByRole("button", { name: "Add order" }));
  await pickOrder(1, ids.orderTwo);
  await waitFor(() => expect(finish).toBeDefined());
  const expand = (index: number) => fireEvent.click(within(screen.getByTestId(`delivery-order-${index}`)).getAllByRole("button").find(button => button.hasAttribute("aria-controls"))!);
  expand(0);
  fireEvent.change(wetMass(0), { target: { value: "500" } });
  await act(async () => finish(bins));
  expand(1);
  await waitFor(() => expect(wetMass(1).value).toBe("1250"));
});
