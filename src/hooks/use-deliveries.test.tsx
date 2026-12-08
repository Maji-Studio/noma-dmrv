// @vitest-environment jsdom
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DeliveryFilterData } from "@/schemas/deliveries";
import { deliveryKeys, useDeliveries, useUpdateDelivery } from "./use-deliveries";

const mocks = vi.hoisted(() => ({ list: vi.fn(), update: vi.fn() }));
vi.mock("@/fn/deliveries", () => ({ getDeliveriesFn: mocks.list, updateDeliveryFn: mocks.update }));
vi.mock("./transport-distance-query-keys", () => ({ invalidateRecordedTransport: vi.fn() }));
vi.mock("./use-output-stock", () => ({ invalidateAfterFailedStockSave: vi.fn(), outputStockKeys: {} }));
vi.mock("./use-biochar-products", () => ({ biocharProductKeys: {} }));
vi.mock("./use-chain-of-custody", () => ({ chainOfCustodyKeys: {} }));
vi.mock("./use-orders", () => ({ orderKeys: {} }));
vi.mock("./use-storage-locations", () => ({ storageLocationKeys: {} }));
import { certificationKeys } from "./certification-query-keys";
import { creditBatchKeys } from "./credit-batch-query-keys";
vi.mock("./use-dashboard-overview", () => ({ dashboardOverviewKeys: {} }));

const CHUNK_SIZE = 100;
const EXACT_ID_COUNT = CHUNK_SIZE * 2 + 1;
const ids = Array.from({ length: EXACT_ID_COUNT }, (_, index) =>
  `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
);
let client: QueryClient;
function Wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  mocks.list.mockReset();
  mocks.list.mockImplementation(async (filters: Partial<DeliveryFilterData>) => ({
    success: true,
    data: {
      items: filters.ids?.map((id) => ({ id })) ?? [], total: filters.ids?.length ?? 0,
      page: filters.page, pageSize: filters.pageSize, totalPages: 1,
    },
  }));
});
afterEach(() => { cleanup(); client.clear(); });

it("loads every exact id in bounded chunks with scoped query keys", async () => {
  const filters = { ids, facilityId: "facility", creditBatchId: "batch", search: "DL", page: 4, pageSize: 20 };
  const { result } = renderHook(() => useDeliveries(filters), { wrapper: Wrapper });
  await waitFor(() => expect(result.current.isLoading).toBe(false));
  const requests = mocks.list.mock.calls.map(([request]) => request);
  expect(requests).toEqual([
    { ...filters, ids: ids.slice(0, CHUNK_SIZE), page: 1, pageSize: CHUNK_SIZE },
    { ...filters, ids: ids.slice(CHUNK_SIZE, CHUNK_SIZE * 2), page: 1, pageSize: CHUNK_SIZE },
    { ...filters, ids: ids.slice(CHUNK_SIZE * 2), page: 1, pageSize: 1 },
  ]);
  expect(result.current.error).toBeNull();
  expect(result.current.data).toMatchObject({ total: EXACT_ID_COUNT, page: 1, pageSize: EXACT_ID_COUNT, totalPages: 1 });
  expect(result.current.data?.items.map((item) => item.id)).toEqual(ids);
  for (const request of requests) expect(client.getQueryData(deliveryKeys.list(request))).toBeDefined();
});

it("preserves ordinary pagination when no exact ids are present", async () => {
  const filters = { facilityId: "facility", page: 3, pageSize: 20 };
  const { result } = renderHook(() => useDeliveries(filters), { wrapper: Wrapper });
  await waitFor(() => expect(result.current.isLoading).toBe(false));
  expect(mocks.list).toHaveBeenCalledExactlyOnceWith(filters);
  expect(result.current.data).toMatchObject({ page: 3, pageSize: 20 });
});

it("keeps exact-id reads disabled until their facility is ready", () => {
  renderHook(() => useDeliveries({ ids }, { enabled: false }), { wrapper: Wrapper });
  expect(mocks.list).not.toHaveBeenCalled();
});

it("surfaces a chunk failure instead of hiding it behind the other records", async () => {
  mocks.list.mockImplementation(async (filters: Partial<DeliveryFilterData>) =>
    filters.ids?.[0] === ids[CHUNK_SIZE]
      ? { success: false, error: "Deliveries could not be loaded." }
      : { success: true, data: { items: [], total: 0, page: 1, pageSize: CHUNK_SIZE, totalPages: 0 } },
  );
  const { result } = renderHook(() => useDeliveries({ ids }), { wrapper: Wrapper });
  await waitFor(() => expect(result.current.error).toBeInstanceOf(Error));
  expect(result.current.error?.message).toBe("Deliveries could not be loaded.");
});

it("refreshes batch emissions and Removal review after changing only the vehicle", async () => {
  const invalidate = vi.spyOn(client, "invalidateQueries");
  mocks.update.mockResolvedValue({ success: true, data: { id: ids[0], savedProducts: [] } });
  const { result } = renderHook(() => useUpdateDelivery(), { wrapper: Wrapper });
  await result.current.mutateAsync({ deliveryId: ids[0], expectedVersion: 1, vehicleId: ids[1] });
  expect(invalidate).toHaveBeenCalledWith({ queryKey: creditBatchKeys.all });
  expect(invalidate).toHaveBeenCalledWith({ queryKey: certificationKeys.all });
});

it("refreshes application balances and line choices after replacing lines", async () => {
  const invalidate = vi.spyOn(client, "invalidateQueries");
  mocks.update.mockResolvedValue({ success: true, data: { id: ids[0], facilityId: ids[1], savedProducts: [] } });
  const { result } = renderHook(() => useUpdateDelivery(), { wrapper: Wrapper });
  await result.current.mutateAsync({ deliveryId: ids[0], expectedVersion: 1,
    lines: [{ orderId: ids[2], storageLocationId: ids[3], deliveredWetMassKg: 20, moisturePercent: 0 }] });
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ["applications", "deliveryOptions", ids[1]] });
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ["applications", "deliveryOptions", undefined] });
});

it("keeps each cached line's order, product and bin names when an update returns bare lines", async () => {
  const named = { id: ids[5], deliveredWetMassKg: 100, orderCode: "OR-26-001", formulationName: "Pure biochar", binName: "Bin A" };
  const listKey = deliveryKeys.list({ page: 1 } as Partial<DeliveryFilterData>);
  client.setQueryData(listKey, { items: [{ id: ids[0], version: 1, lines: [named] }], total: 1, page: 1, pageSize: 20, totalPages: 1 });
  client.setQueryData(deliveryKeys.detailWithRelations(ids[0]), { id: ids[0], version: 1, lines: [named] });
  const bare = { id: ids[5], deliveredWetMassKg: 120 };
  mocks.update.mockResolvedValueOnce({ success: true, data: { id: ids[0], version: 2, lines: [bare], savedProducts: [] } });
  const { result } = renderHook(() => useUpdateDelivery(), { wrapper: Wrapper });
  await result.current.mutateAsync({ deliveryId: ids[0], expectedVersion: 1, vehicleId: ids[1] });
  const kept = { ...named, deliveredWetMassKg: 120 };
  expect(client.getQueryData<{ items: object[] }>(listKey)?.items[0]).toMatchObject({ version: 2, lines: [kept] });
  expect(client.getQueryData(deliveryKeys.detailWithRelations(ids[0]))).toMatchObject({ version: 2, lines: [kept] });

  // An order added keeps the retained order's names and takes its own saved values.
  const added = { id: ids[6], deliveredWetMassKg: 5 };
  mocks.update.mockResolvedValueOnce({ success: true, data: { id: ids[0], version: 3, lines: [bare, added], savedProducts: [] } });
  await result.current.mutateAsync({ deliveryId: ids[0], expectedVersion: 2, vehicleId: ids[1] });
  expect(client.getQueryData(deliveryKeys.detailWithRelations(ids[0]))).toMatchObject({ version: 3, lines: [kept, added] });
});
