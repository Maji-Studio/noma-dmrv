// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RecordLockView } from "@/lib/record-lock-view";
import { ActionError } from "@/lib/action-error";
import { DeliveryForm } from "./delivery-form";

type FormDelivery = NonNullable<React.ComponentProps<typeof DeliveryForm>["delivery"]>;
import { useCreateCustomerLocation, useUpdateCustomerLocation, useDeleteCustomerLocation } from "@/hooks/use-customers";
import { orderKeys } from "@/hooks/order-query-keys";
import { customerKeys } from "@/hooks/customer-query-keys";
import { expectStayedClean, renderReportingDirty } from "../../../tests/helpers/form-dialog-dirty";

const LOCATION = "00000000-0000-4000-8000-000000000007";
const orderRow = (id: string, code: string, distanceKm: number) => ({
  id, code, name: `Order ${code}`, formulationId: "mix", formulationName: "Pure biochar", quantityKg: 1000, totalDeliveredKg: 0,
  customerLocationId: LOCATION, customerName: "Customer", destinationName: "Site", destinationDistanceKm: distanceKm, destinationDistanceSource: "manual",
});
const state = vi.hoisted(() => ({ refreshed: undefined as unknown as FormDelivery | undefined, locked: false, distance: 12, save: vi.fn(), read: vi.fn(), options: [] as { id: string; code: string; name: string }[] }));
vi.mock("@/fn/deliveries", () => ({ getDeliveryWithRelationsFn: async () => ({ success: true, data: state.refreshed }) }));
vi.mock("@/fn/orders", () => ({
  getOrdersForSelectFn: () => {
    state.read();
    return Promise.resolve({ success: true, data: [orderRow("order-one", "ORD-1", state.distance), orderRow("order-two", "ORD-2", state.distance)] });
  },
}));
vi.mock("@/fn/customers", () => ({
  getDeliveryDestinationsFn: async () => ({ success: true, data: [{ id: LOCATION, name: "Site", customerName: "Customer" }] }),
  createCustomerLocationFn: (...args: unknown[]) => state.save(...args),
  updateCustomerLocationFn: (...args: unknown[]) => state.save(...args),
  deleteCustomerLocationFn: (...args: unknown[]) => state.save(...args),
}));
vi.mock("@/hooks/use-facility-context", () => ({
  useFacilityContext: () => ({ facilityId: "facility-one" }),
  useFacilityClock: () => ({ timeZone: "UTC" }),
}));
vi.mock("@/hooks/use-facilities", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/hooks/use-facilities")>(), useFacility: () => ({ data: null }),
}));
vi.mock("@/hooks/use-output-stock", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/hooks/use-output-stock")>(),
  useOutputStockHistory: () => ({ data: [{ id: "movement-one", kind: "delivery", deliveryId: "delivery-one", deliveryLineId: "00000000-0000-4000-8000-0000000000a6", editLockedReason: state.locked ? "Locked because newer stock entries were recorded on this bin after it." : null }] }),
  useMatchingOutputBins: () => ({ data: [] }),
}));
vi.mock("@/hooks/use-sub-bin-draw", () => ({ useSubBinDraw: () => ({ active: false, usesSingleMoisture: true, query: {} }) }));
vi.mock("@/hooks/use-output-draw-draft", () => ({ useOutputDrawDraft: () => ({
  preview: {}, estimate: null, gate: () => ({ canSave: true, submitDisabled: false }), beginSubmit: vi.fn(),
}) }));
vi.mock("@/components/transport-legs", () => ({ TransportRoutePreview: () => null }));
vi.mock("./delivery-stock-details", () => ({ DeliveryStockDetails: () => null }));
vi.mock("./delivery-trailing-sections", () => ({ DeliveryEvidenceSection: () => null }));
vi.mock("@/fn/entities", () => ({ searchEntitiesFn: async () => ({ success: true, data: [] }) }));
vi.mock("@/hooks/use-entities", () => ({
  useEntityOptions: () => ({ data: state.options }),
  useEntityById: (entityType: string) => ({ data: entityType === "storageLocation"
    ? { id: "bin-one", code: "BIN-1", name: "Source bin" }
    : { id: "order-one", code: "ORD-1", name: "Order one" } }),
}));

const delivery = {
  vehicleId: "00000000-0000-4000-8000-000000000003",
  id: "delivery-one", facilityId: "facility-one", orderId: "order-one", storageLocationId: "bin-one",
  deliveryDate: new Date("2026-10-01T12:00:00Z"), deliveredWetMassKg: 100,
  lines: [{ id: "00000000-0000-4000-8000-0000000000a6", orderId: "order-one", storageLocationId: "bin-one", deliveredWetMassKg: 100, moistureContentPercent: 20, orderCode: "OR-26-001", formulationName: "Pure biochar", binName: "Bin" }], customerLocationId: LOCATION,
  moistureContentPercent: 20, recordedDistanceKm: 12, recordedDistanceSource: "manual", distanceKmOverride: null, distanceSource: null,
} as unknown as FormDelivery;
/** The saved delivery with real UUIDs on its line, so the form's own validation passes. */
const validated = (saved: typeof delivery) => ({
  ...saved,
  lines: saved.lines.map((line) => ({ ...line, orderId: "00000000-0000-4000-8000-000000000001", storageLocationId: "00000000-0000-4000-8000-000000000002" })),
});
let client: QueryClient;
function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } } });
  state.refreshed = undefined;
  state.distance = 12;
  state.locked = false;
    vi.clearAllMocks();
  state.save.mockImplementation(async () => {
    state.distance = 34;
    return { success: true, data: { id: "location-one", customerId: "customer-one", version: 2 } };
  });
  Element.prototype.scrollIntoView = vi.fn();
  window.matchMedia = vi.fn().mockImplementation(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
});
afterEach(() => { cleanup(); client.clear(); });

it("opens the existing delivery's order picker with only Edit and keeps the saved order", async () => {
  render(<DeliveryForm delivery={delivery} onSubmit={vi.fn()} />, { wrapper });
  const trigger = screen.getByRole("combobox", { name: /^Order/ });
  // A saved order cannot be swapped: the trigger opens only to edit the order record, with no clear button.
  expect(trigger.hasAttribute("disabled")).toBe(false);
  expect(trigger.getAttribute("aria-readonly")).toBe("true");
  expect(within(trigger.parentElement!).queryByTestId("entity-select-clear")).toBeNull();
  fireEvent.click(trigger);
  const menu = await screen.findByTestId("entity-select-listbox");
  expect(within(menu).getByTestId("entity-select-edit").textContent).toBe("Edit Order one");
  expect(menu.children).toHaveLength(1);
  expect(within(menu).queryAllByRole("option")).toHaveLength(0);
  fireEvent.keyDown(trigger, { key: "Escape" });
  // The saved order reads from its record (mocked as ORD-1), like the bin.
  expect(trigger.textContent).toContain("ORD-1");
});

it("opens the existing delivery's source bin picker with only Edit and keeps the saved bin", async () => {
  render(<DeliveryForm delivery={delivery} onSubmit={vi.fn()} />, { wrapper });
  const trigger = screen.getByRole("combobox", { name: /^Source bin/ });
  expect(trigger.hasAttribute("disabled")).toBe(false);
  expect(trigger.getAttribute("aria-readonly")).toBe("true");
  expect(within(trigger.parentElement!).queryByTestId("entity-select-clear")).toBeNull();
  fireEvent.click(trigger);
  const menu = await screen.findByTestId("entity-select-listbox");
  expect(within(menu).getByTestId("entity-select-edit").textContent).toBe("Edit Source bin");
  expect(menu.children).toHaveLength(1);
  expect(within(menu).queryAllByRole("option")).toHaveLength(0);
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  fireEvent.keyDown(trigger, { key: "Escape" });
  // The bin picker searches the server, so the saved bin reads by its record's name.
  expect(trigger.textContent).toBe("Source bin");
});

it("keeps the existing delivery's customer location read-only", () => {
  render(<DeliveryForm delivery={delivery} onSubmit={vi.fn()} />, { wrapper });
  const trigger = screen.getByRole("combobox", { name: /^Customer location/ });
  expect(trigger.hasAttribute("disabled")).toBe(true);
  expect(trigger.getAttribute("aria-readonly")).toBe("true");
});

it.each(["create", "update", "delete"] as const)("preserves the open delivery's recorded distance after a nested location %s without saving its parents", async (operation) => {
  const parentSave = vi.fn();
  client.setQueryData(orderKeys.select("other-facility"), []);
  client.setQueryData(customerKeys.deliveryDestinations(), []);
  render(<DeliveryForm delivery={delivery} onSubmit={parentSave} />, { wrapper });
  await waitFor(() => expect((screen.getByRole("spinbutton", { name: /One-way distance/ }) as HTMLInputElement).value).toBe("12"));
  const { result } = renderHook(() => ({
    create: useCreateCustomerLocation(), update: useUpdateCustomerLocation(), delete: useDeleteCustomerLocation("customer-one"),
  }), { wrapper });
  await act(async () => {
    if (operation === "create") await result.current.create.mutateAsync({ customerId: "customer-one", name: "Destination", country: "TZ", gpsLatitude: -7, gpsLongitude: 35, isDefault: false });
    else if (operation === "update") await result.current.update.mutateAsync({ locationId: "location-one", expectedVersion: 1, facilityDistances: [{ facilityId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", distanceKm: 34, distanceSource: "manual" }] });
    else await result.current.delete.mutateAsync({ locationId: "location-one", expectedVersion: 1 });
  });
  await waitFor(() => expect(client.getQueryData<{ destinationDistanceKm: number }[]>(orderKeys.select("facility-one", "delivery-one"))?.[0]?.destinationDistanceKm).toBe(34));
  expect((screen.getByRole("spinbutton", { name: /One-way distance/ }) as HTMLInputElement).value).toBe("12");
  expect(client.getQueryState(orderKeys.select("other-facility"))?.isInvalidated).toBe(true);
  // A new, renamed or removed location reaches the new-delivery destination picker.
  expect(client.getQueryState(customerKeys.deliveryDestinations())?.isInvalidated).toBe(true);
  expect(state.read).toHaveBeenCalledTimes(2);
  expect(parentSave).not.toHaveBeenCalled();
});

it("shows the recorded distance even when the order already has a different live pair", async () => {
  state.distance = 80;
  render(<DeliveryForm delivery={delivery} onSubmit={vi.fn()} />, { wrapper });
  await waitFor(() => expect(client.getQueryData<{ destinationDistanceKm: number }[]>(orderKeys.select("facility-one", "delivery-one"))?.[0]?.destinationDistanceKm).toBe(80));
  expect((screen.getByRole("spinbutton", { name: /One-way distance/ }) as HTMLInputElement).value).toBe("12");
});

it("allows an Open delivery's mass, moisture and event time to be edited", () => {
  state.locked = false;
  render(<DeliveryForm delivery={delivery} onSubmit={vi.fn()} />, { wrapper });
  expect(screen.getByRole("spinbutton", { name: /^Wet mass/ }).hasAttribute("disabled")).toBe(false);
  expect(screen.getByRole("spinbutton", { name: /^Moisture/ }).hasAttribute("disabled")).toBe(false);
  expect(screen.getByLabelText(/Delivery date and time/).hasAttribute("disabled")).toBe(false);
});

it("locks the order's mass and moisture when newer stock entries follow it", () => {
  state.locked = true;
  render(<DeliveryForm delivery={delivery} onSubmit={vi.fn()} />, { wrapper });
  expect(screen.getByRole("spinbutton", { name: /^Wet mass/ }).hasAttribute("disabled")).toBe(true);
  expect(screen.getByRole("spinbutton", { name: /^Moisture/ }).hasAttribute("disabled")).toBe(true);
});

// Date, mass and moisture post one correction, so a locked order locks the date too and says why.
it("locks the delivery date with the newer-stock reason", () => {
  state.locked = true;
  render(<DeliveryForm delivery={delivery} onSubmit={vi.fn()} />, { wrapper });
  expect(screen.getByLabelText(/Delivery date and time/).hasAttribute("disabled")).toBe(true);
  expect(screen.getByText("Locked because newer stock entries were recorded on this bin after it.")).toBeTruthy();
});

it.each([
  [["deliveredAt"], "Enter a time at or before now."],
  [["lines", 0, "moisturePercent"], "Enter a valid moisture reading."],
  [["lines", 0, "sources"], "Refresh the source stock."],
  // Stock posting names on a delivery edit: a future posting date and a cleared load mass.
  [["occurredAt"], "Date and time cannot be in the future. Enter a time at or before now."],
  [["lines", 0, "deliveredWetMassKg"], "Enter the wet mass."],
] as const)("shows the operation's %j refusal beside the delivery field", async (path, message) => {
  const validDelivery = validated(delivery);
  const onSubmit = vi.fn((_data, onRefusal) => {
    expect(onRefusal(new ActionError({ error: "Refused", issues: [{ path: [...path], code: path.at(-1) === "deliveredWetMassKg" ? "invalid_type" : "validation_failed", message }] }), "Delivery was not saved. Try again.")).toBeNull();
  });
  const { container } = render(<DeliveryForm delivery={validDelivery} onSubmit={onSubmit} />, { wrapper });
  fireEvent.submit(container.querySelector("form")!);
  expect(await screen.findByText(message)).toBeTruthy();
});

it("splits a partly shown refusal: the date at its field, the driver in the footer text", async () => {
  const validDelivery = validated(delivery);
  let footer: string | null | undefined;
  const onSubmit = vi.fn((_data, onRefusal) => {
    footer = onRefusal(new ActionError({ error: "Refused", issues: [
      { path: ["deliveredAt"], code: "validation_failed", message: "Enter a time at or before now." },
      { path: ["driverId"], code: "validation_failed", message: "Driver was not found." },
    ] }), "Delivery was not saved. Try again.");
  });
  const { container } = render(<DeliveryForm delivery={validDelivery} onSubmit={onSubmit} />, { wrapper });
  fireEvent.submit(container.querySelector("form")!);
  expect(await screen.findByText("Enter a time at or before now.")).toBeTruthy();
  expect(footer).toBe("Driver was not found.");
});

it("refuses a typed zero override with the server's message", async () => {
  render(<DeliveryForm delivery={delivery} onSubmit={vi.fn()} />, { wrapper });
  fireEvent.click(screen.getByRole("button", { name: "Override the one-way distance" }));
  const input = screen.getByRole("spinbutton", { name: /One-way distance/ });
  fireEvent.change(input, { target: { value: "0" } });
  fireEvent.blur(input);
  expect(await screen.findByText("Distance must be greater than 0")).toBeTruthy();
});

it("reports a handled mass refusal and focuses its field", async () => {
  const validDelivery = validated(delivery);
  const onSubmit = vi.fn((_data, onRefusal) => {
    expect(onRefusal(new ActionError({ error: "Refused", issues: [{ path: ["lines", 0, "deliveredWetMassKg"], code: "conflict", message: "Only 100 kg remains on this order." }] }), "Delivery was not saved. Try again.")).toBeNull();
  });
  const { container } = render(<DeliveryForm delivery={validDelivery} onSubmit={onSubmit} />, { wrapper });
  fireEvent.submit(container.querySelector("form")!);
  await screen.findByText("Only 100 kg remains on this order.");
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("spinbutton", { name: /^Wet mass/ })));
});

it("refreshes a missing snapshot after a nested repair without discarding the delivery draft", async () => {
  const opened = { ...validated(delivery), version: 3, recordedDistanceKm: null, recordedDistanceSource: null };
  state.refreshed = opened;
  const parentSave = vi.fn();
  const { container } = render(<DeliveryForm delivery={opened} onSubmit={parentSave} />, { wrapper });
  fireEvent.change(screen.getByRole("spinbutton", { name: /^Wet mass/ }), { target: { value: "125" } });
  const { result } = renderHook(() => useUpdateCustomerLocation(), { wrapper });
  state.save.mockImplementation(async () => {
    state.refreshed = { ...opened, version: 4, recordedDistanceKm: 34, recordedDistanceSource: "manual" };
    return { success: true, data: { id: "location-one", customerId: "customer-one", version: 2 } };
  });
  await act(async () => {
    await result.current.mutateAsync({ locationId: "location-one", expectedVersion: 1,
      facilityDistances: [{ facilityId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", distanceKm: 34, distanceSource: "manual" }] });
  });
  await waitFor(() => expect((screen.getByRole("spinbutton", { name: /One-way distance/ }) as HTMLInputElement).value).toBe("34"));
  expect((screen.getByRole("spinbutton", { name: /^Wet mass/ }) as HTMLInputElement).value).toBe("125");
  expect(parentSave).not.toHaveBeenCalled();
  fireEvent.submit(container.querySelector("form")!);
  await waitFor(() => expect(parentSave).toHaveBeenCalledWith(
    expect.objectContaining({ lines: [expect.objectContaining({ deliveredWetMassKg: 125 })] }), expect.any(Function), 4,
  ));
});

const dirtyStates = () => renderReportingDirty(<DeliveryForm onSubmit={vi.fn()} onCancel={vi.fn()} />, { wrapper }).states;
/** A new delivery starts at its customer location: the Orders list offers only that location's open orders. */
async function pickLocation() {
  const trigger = screen.getByRole("combobox", { name: /^Customer location/ });
  await waitFor(() => expect(trigger.hasAttribute("disabled")).toBe(false));
  fireEvent.click(trigger);
  fireEvent.click(await screen.findByTestId(`entity-option-${LOCATION}`));
}

it("stays clean while the facility's orders load and nothing is picked", async () => {
  const states = dirtyStates();
  const trigger = screen.getByRole("combobox", { name: /^Customer location/ });
  await waitFor(() => expect(state.read).toHaveBeenCalled());
  await waitFor(() => expect(trigger.textContent).toContain("Select customer location"));
  expect(screen.getByText("Select a customer location first")).toBeTruthy();
  expectStayedClean(states);
});

it("turns dirty once the operator picks a location and then an order", async () => {
  const states = dirtyStates();
  await pickLocation();
  // The location opens one blank order whose Order picker offers only that location's open orders.
  const order = await screen.findByRole("combobox", { name: /^Order/ });
  fireEvent.click(order);
  expect(await screen.findByTestId("entity-option-order-one")).toBeTruthy();
  fireEvent.click(await screen.findByTestId("entity-option-order-two"));
  await waitFor(() => expect(order.textContent).toContain("ORD-2"));
  await waitFor(() => expect(states.at(-1)).toBe(true));
});

it("asks for the vehicle on a new delivery, with the required marker and the CERT chip, and refuses a save without one", async () => {
  const onSubmit = vi.fn();
  render(<DeliveryForm onSubmit={onSubmit} />, { wrapper });
  const label = screen.getByText("Vehicle", { selector: "label" });
  expect(within(label).getByText("Required")).toBeTruthy();
  expect(screen.getAllByText(/Required for certification/).length).toBeGreaterThan(0);
  await pickLocation();
  fireEvent.click(screen.getByRole("button", { name: /Create delivery/ }));
  expect(await screen.findAllByText("Select a vehicle.")).not.toHaveLength(0);
  expect(onSubmit).not.toHaveBeenCalled();
});

const SENT_REMOVAL = { kind: "removal", id: "removal-1", label: null, facilityId: "facility-one" };
const sentLock = (canAssignDeliveryVehicle: boolean): RecordLockView => ({
  level: "sent", heldBy: [SENT_REMOVAL], usedBy: [SENT_REMOVAL], freeFields: [], howToFree: null, returnedBy: [], canAssignDeliveryVehicle,
});

it("keeps only the Vehicle picker open on a sent delivery that can still get its first vehicle", () => {
  render(<DeliveryForm delivery={delivery} lock={sentLock(true)} onSubmit={vi.fn()} />, { wrapper });
  const isDisabled = (name: RegExp) => screen.getByRole("combobox", { name }).hasAttribute("disabled");
  expect(isDisabled(/Vehicle/)).toBe(false);
  expect(isDisabled(/^Order/)).toBe(true);
  expect(isDisabled(/^Source bin/)).toBe(true);
  expect(screen.getByRole("spinbutton", { name: /^Wet mass/ }).hasAttribute("disabled")).toBe(true);
  expect(screen.getByRole("spinbutton", { name: /^Moisture/ }).hasAttribute("disabled")).toBe(true);
  expect(screen.getByRole("button", { name: /Override the one-way distance/i }).hasAttribute("disabled")).toBe(true);
});
