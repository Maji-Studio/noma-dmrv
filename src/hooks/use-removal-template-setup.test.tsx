// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { certificationKeys } from "./certification-query-keys";
import { useApplyRemovalTemplateSetup, useRemovalTemplateFactors, useRemovalTemplateSetup } from "./use-removal-template-setup";

const actions = vi.hoisted(() => ({ loadSetup: vi.fn(), applySetup: vi.fn(), loadFactors: vi.fn() }));
vi.mock("@/fn/certification/removal-template-setup", () => ({
  loadRemovalTemplateSetup: actions.loadSetup,
  applyRemovalTemplateSetup: actions.applySetup,
}));
vi.mock("@/fn/certification/removal-template-factors", () => ({
  loadRemovalTemplateFactors: actions.loadFactors,
}));

const facilityId = "facility-1";
const factorsKey = certificationKeys.removalTemplateFactors(facilityId);
const oldFactors = { groups: [] };
const newFactors = { groups: [{ key: "transport" }] };

function queryHarness() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return { client, wrapper };
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe("Removal template factor refresh", () => {
  it("refreshes a parallel factor read that started before the setup read wrote the observation", async () => {
    const initialFactors = Promise.withResolvers<unknown>();
    const setup = Promise.withResolvers<unknown>();
    actions.loadSetup.mockReturnValue(setup.promise);
    actions.loadFactors.mockReturnValueOnce(initialFactors.promise).mockResolvedValue({ success: true, data: newFactors });
    const { client, wrapper } = queryHarness();
    renderHook(() => {
      useRemovalTemplateSetup(facilityId);
      useRemovalTemplateFactors(facilityId);
    }, { wrapper });
    expect(actions.loadFactors).toHaveBeenCalledTimes(1);

    setup.resolve({ success: true, data: {} });
    await waitFor(() => expect(client.getQueryData(factorsKey)).toEqual(newFactors));
    await act(async () => initialFactors.resolve({ success: true, data: oldFactors }));
    expect(client.getQueryData(factorsKey)).toEqual(newFactors);
  });

  it("invalidates factors if a setup mutation rejects after refreshing the observation", async () => {
    actions.applySetup.mockResolvedValue({ success: false, error: "The template changed." });
    const { client, wrapper } = queryHarness();
    client.setQueryData(factorsKey, oldFactors);
    const { result } = renderHook(() => useApplyRemovalTemplateSetup(), { wrapper });

    await act(async () => {
      await expect(result.current.mutateAsync({
        facilityId, removalTemplateId: "template-1", fingerprints: { fullFingerprint: "full", semanticFingerprint: "semantic" },
        planFingerprint: "plan", answers: {}, overrides: {}, batchVersions: [],
      })).rejects.toThrow();
    });
    expect(client.getQueryState(factorsKey)?.isInvalidated).toBe(true);
  });
});
