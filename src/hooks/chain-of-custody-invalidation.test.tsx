import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { chainOfCustodyKeys } from "./chain-of-custody-query-keys";
import { useCreateApplication, useDeleteApplication, useUpdateApplication } from "./use-applications";
import { useArchiveCustomerLocation, useDeleteCustomerLocation, useUpdateCustomerLocation } from "./use-customers";
import { facilityKeys } from "./facilities-query-keys";
import { useUpdateFacility } from "./use-facilities";
import { productionRunKeys } from "./production-runs-query-keys";
import { entityKeys } from "./entity-query-keys";
import { creditBatchKeys } from "./credit-batch-query-keys";
import { dashboardOverviewKeys } from "./dashboard-overview-query-keys";
import { useCreateSupplierLocation, useDeleteSupplierLocation, useUpdateSupplierLocation } from "./use-suppliers";
import { useCreateTransportLeg, useDeleteTransportLeg, useUpdateTransportLeg } from "./use-transport-legs";

const ID = "11111111-1111-4111-8111-111111111111";
const VERSION = 1;
const ORIGINAL_TIMEZONE = "UTC";
const CHANGED_TIMEZONE = "Africa/Dar_es_Salaam";
const mocks = vi.hoisted(() => ({ write: vi.fn() }));
vi.mock("@/fn/applications", () => ({
  createApplicationFn: mocks.write,
  updateApplicationFn: mocks.write,
  deleteApplicationFn: mocks.write,
}));
vi.mock("@/fn/customers", () => ({
  updateCustomerLocationFn: mocks.write,
  deleteCustomerLocationFn: mocks.write,
  archiveCustomerLocationFn: mocks.write,
}));
vi.mock("@/fn/facilities", () => ({ updateFacilityFn: mocks.write }));
vi.mock("@/fn/suppliers", () => ({
  createSupplierLocationFn: mocks.write,
  updateSupplierLocationFn: mocks.write,
  deleteSupplierLocationFn: mocks.write,
}));
vi.mock("@/fn/transport-legs", () => ({
  createTransportLegFn: mocks.write,
  updateTransportLegFn: mocks.write,
  deleteTransportLegFn: mocks.write,
}));

beforeAll(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => {
  mocks.write.mockResolvedValue({ success: true, data: { id: ID, customerId: ID } });
});

it("refreshes facility-local run dates only when the saved time zone changed or was unknown", async () => {
  for (const source of ["detail", "list", "unknown"] as const) {
    for (const optimistic of [true, false]) {
      for (const timezone of [ORIGINAL_TIMEZONE, CHANGED_TIMEZONE]) {
        const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
        const original = { id: ID, timezone: ORIGINAL_TIMEZONE, version: VERSION };
        if (source === "detail") client.setQueryData(facilityKeys.detail(ID), original);
        if (source === "list") client.setQueryData(facilityKeys.list(), { items: [original] });
        const keys = [
          productionRunKeys.list({ facilityId: ID }), productionRunKeys.detail(ID),
          entityKeys.list("productionRun", "2026-10", { facilityId: ID }),
          entityKeys.detail("productionRun", ID),
          dashboardOverviewKeys.overview(ID, "week"),
          creditBatchKeys.productionRunOptions(ID),
        ];
        for (const key of keys) client.setQueryData(key, {});
        mocks.write.mockResolvedValue({ success: true, data: { ...original, timezone } });
        function Harness() {
          const mutation = useUpdateFacility(undefined, { optimistic });
          return <button onClick={() => mutation.mutateAsync({ facilityId: ID, expectedVersion: VERSION, timezone })}>Save</button>;
        }
        let renderer!: ReactTestRenderer;
        await act(async () => {
          renderer = create(<QueryClientProvider client={client}><Harness /></QueryClientProvider>);
        });
        try {
          await act(async () => { await renderer.root.findByType("button").props.onClick(); });
          for (const key of keys) {
            expect(client.getQueryState(key)?.isInvalidated).toBe(source === "unknown" || timezone !== ORIGINAL_TIMEZONE);
          }
        } finally {
          act(() => renderer.unmount());
          client.clear();
        }
      }
    }
  }
});

const writes = {
  "application create": useCreateApplication,
  "application update": useUpdateApplication,
  "application delete": useDeleteApplication,
  "customer location update": useUpdateCustomerLocation,
  "customer location delete": function useCustomerDelete() { return useDeleteCustomerLocation(ID); },
  "customer location archive": function useCustomerArchive() { return useArchiveCustomerLocation(ID); },
  facility: function useFacilityWrite() { return useUpdateFacility(undefined, { optimistic: false }); },
  "supplier location create": useCreateSupplierLocation,
  "supplier location delete": function useSupplierDelete() { return useDeleteSupplierLocation(ID); },
  "supplier location update": function useSupplierWrite() { return useUpdateSupplierLocation(ID); },
  "transport leg create": useCreateTransportLeg,
  "transport leg update": function useLegUpdate() { return useUpdateTransportLeg("feedstock", ID); },
  "transport leg delete": function useLegDelete() { return useDeleteTransportLeg("feedstock", ID); },
} as const;

it.each(Object.keys(writes) as (keyof typeof writes)[])(
  "%s changes refresh fresh application and credit-batch CoC caches only after success",
  async (write) => {
    const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    const keys = [
      chainOfCustodyKeys.detail(ID), chainOfCustodyKeys.geo(ID), chainOfCustodyKeys.trail(ID),
      chainOfCustodyKeys.batch("batch"), chainOfCustodyKeys.batchGeo("batch"),
      chainOfCustodyKeys.batchGeo("batch", "run"),
    ];
    for (const key of keys) client.setQueryData(key, {});
    const unrelatedKey = ["unrelated"];
    client.setQueryData(unrelatedKey, {});
    const useWrite = writes[write] as () => { mutateAsync: (input: unknown) => Promise<unknown> };
    const input = {
      applicationId: ID, locationId: ID, facilityId: ID, supplierId: ID,
      entityType: "feedstock", entityId: ID, legId: ID, expectedVersion: 1,
    };
    function Harness() {
      const mutation = useWrite();
      return <button onClick={() => mutation.mutateAsync(input)}>Save</button>;
    }
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<QueryClientProvider client={client}><Harness /></QueryClientProvider>);
    });
    try {
      // The create hook returns the ActionResult unthrown (existing behavior), so only the others reject.
      if (write !== "application create") {
        mocks.write.mockResolvedValueOnce({ success: false, error: "Save refused" });
        await act(async () => {
          await expect(renderer.root.findByType("button").props.onClick()).rejects.toThrow("Save refused");
        });
        for (const key of keys) expect(client.getQueryState(key)?.isInvalidated).toBe(false);
      }
      await act(async () => { await renderer.root.findByType("button").props.onClick(); });
      for (const key of keys) expect(client.getQueryState(key)?.isInvalidated).toBe(true);
      expect(client.getQueryState(unrelatedKey)?.isInvalidated).toBe(false);
    } finally {
      act(() => renderer.unmount());
      client.clear();
    }
  },
);
