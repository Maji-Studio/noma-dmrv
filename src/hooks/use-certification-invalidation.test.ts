import { activityKeys } from "./activity-query-keys";
import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { creditBatchKeys } from "./credit-batch-query-keys";
import { onboardingKeys } from "./onboarding-query-keys";
import { SubmissionStreamStalledError } from "@/lib/certification/submission-progress-client";

const reactQueryMocks = vi.hoisted(() => ({
  useQueries: vi.fn(),
  useQuery: vi.fn(),
  useMutation: vi.fn(),
  useQueryClient: vi.fn(),
}));

vi.mock("@tanstack/react-query", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-query")>();
  return { ...actual, ...reactQueryMocks };
});

import { getRemovalCertifyRefetchInterval, getRemovalPreflightRefetchInterval, getRemovalsHubRefetchInterval, useFacilityCertifierSummary, useRemovalPreflightSummaries, useRemovalsForFacility, useSaveFacilityCertifierMapping, useSubmitGhgStatementToVerifier, useCreateRemovalWithBatches, useDeleteRemoval, useSubmitRemoval } from "./use-certification";
import { certificationKeys } from "./certification-query-keys";
import { dashboardOverviewKeys } from "./dashboard-overview-query-keys";

describe("certificationKeys", () => {
  it("keys removal enrichment by selected facility and removal id", () => {
    expect(
      certificationKeys.removalPreflight("facility-1", "removal-1"),
    ).toEqual([
      "certification",
      "removal-preflight",
      "facility-1",
      "removal-1",
    ]);
  });
});

describe("useSaveFacilityCertifierMapping", () => {
  it("invalidates adopted batch rows, previews and activity alongside mapping and onboarding caches", async () => {
    const queryClient = new QueryClient();
    reactQueryMocks.useQueryClient.mockReturnValue(queryClient);
    reactQueryMocks.useMutation.mockClear();
    const facilityId = "facility-1";
    const batchId = "batch-1";
    const affectedKeys = [
      certificationKeys.facilityMapping(facilityId),
      certificationKeys.certifyContextForCreditBatch(batchId),
      onboardingKeys.status(facilityId, "org-1"),
      creditBatchKeys.list({ facilityId }),
      creditBatchKeys.detail(batchId),
      creditBatchKeys.pageModel(batchId),
      creditBatchKeys.previews([batchId]),
      activityKeys.creditBatch(batchId),
      activityKeys.creditBatchSummary(batchId),
    ];
    for (const key of affectedKeys) {
      queryClient.setQueryData(key, { certifier: null, version: 1 });
      expect(queryClient.getQueryState(key)?.isInvalidated).toBe(false);
    }

    useSaveFacilityCertifierMapping();

    const [{ onSuccess, onSettled }] = reactQueryMocks.useMutation.mock.calls[0] as [{
      onSuccess: (data: unknown, variables: { facilityId: string }) => void;
      onSettled: () => Promise<unknown>;
    }];
    await onSuccess({}, { facilityId });
    await onSettled();

    for (const key of affectedKeys) {
      expect(queryClient.getQueryState(key)?.isInvalidated, JSON.stringify(key)).toBe(true);
    }
    queryClient.clear();
  });

  it("invalidates GHG Statements and activity when a mapping save is refused", async () => {
    const queryClient = new QueryClient();
    reactQueryMocks.useQueryClient.mockReturnValue(queryClient);
    reactQueryMocks.useMutation.mockClear();
    const affectedKeys = [
      certificationKeys.ghgStatementsForFacility("facility-1"),
      certificationKeys.ghgStatementState("statement-1"),
      activityKeys.creditBatchSummary("batch-1"),
    ];
    const batchKey = creditBatchKeys.detail("batch-1");
    for (const key of [...affectedKeys, batchKey]) queryClient.setQueryData(key, {});

    useSaveFacilityCertifierMapping();

    const [{ onSettled }] = reactQueryMocks.useMutation.mock.calls[0] as [{
      onSettled: (data: undefined, error: Error) => Promise<unknown>;
    }];
    await onSettled(undefined, new Error("Mapping save refused"));

    for (const key of affectedKeys) {
      expect(queryClient.getQueryState(key)?.isInvalidated, JSON.stringify(key)).toBe(true);
    }
    expect(queryClient.getQueryState(batchKey)?.isInvalidated).toBe(false);
    queryClient.clear();
  });
});

describe("useSubmitRemoval", () => {
  it("preserves streamed failure details in the mutation rejection", async () => {
    reactQueryMocks.useQueryClient.mockReturnValue({ invalidateQueries: vi.fn() });
    reactQueryMocks.useMutation.mockClear();
    useSubmitRemoval("facility");
    const [{ mutationFn }] = reactQueryMocks.useMutation.mock.calls[0] as [{
      mutationFn: (vars: { input: { removalId: string; compilationHash: string }; onProgress: () => void }) => Promise<unknown>;
    }];
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
      type: "error", error: "The reviewed data changed.",
      failureKind: "changed_since_review", attemptId: "attempt-2",
    }) + "\n")));
    try {
      await expect(mutationFn({
        input: { removalId: "removal-1", compilationHash: "review-hash" }, onProgress: () => undefined,
      })).rejects.toMatchObject({
        message: "The reviewed data changed.", failureKind: "changed_since_review", attemptId: "attempt-2",
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("refreshes the dashboard, batch to-dos and list states once an attempt settles", async () => {
    const invalidateQueries = vi.fn().mockResolvedValue(undefined);
    reactQueryMocks.useQueryClient.mockReturnValue({ invalidateQueries });
    reactQueryMocks.useMutation.mockClear();

    useSubmitRemoval("facility");

    const [{ onSuccess, onError, onSettled }] = reactQueryMocks.useMutation.mock.calls[0] as [{
      onSuccess: () => unknown;
      onError: (error: Error) => unknown;
      onSettled: () => unknown;
    }];
    for (const settle of [() => onSuccess(), () => onError(new Error("Submit failed"))]) {
      invalidateQueries.mockClear();
      await settle();
      await onSettled();
      expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: dashboardOverviewKeys.all });
      expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: creditBatchKeys.emissionLinesForFacility("facility") });
      expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: creditBatchKeys.emissionsOverview("facility") });
      // Health summaries and to-dos are certification keys.
      expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: certificationKeys.all });
    }
  });
});

describe("useCreateRemovalWithBatches", () => {
  it("refreshes the dashboard once a draft Removal is created, so Needs attention lists it", async () => {
    const invalidateQueries = vi.fn().mockResolvedValue(undefined);
    reactQueryMocks.useQueryClient.mockReturnValue({ invalidateQueries });
    reactQueryMocks.useMutation.mockClear();

    useCreateRemovalWithBatches();

    const [{ onSuccess }] = reactQueryMocks.useMutation.mock.calls[0] as [{ onSuccess: (data: unknown, input: { facilityId: string }) => unknown }];
    await onSuccess({}, { facilityId: "facility" });
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: dashboardOverviewKeys.all });
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: creditBatchKeys.emissionLinesForFacility("facility") });
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: creditBatchKeys.emissionsOverview("facility") });
  });
});

describe("useDeleteRemoval", () => {
  it("refreshes the dashboard once a Removal is deleted", async () => {
    const invalidateQueries = vi.fn().mockResolvedValue(undefined);
    reactQueryMocks.useQueryClient.mockReturnValue({ invalidateQueries });
    reactQueryMocks.useMutation.mockClear();

    useDeleteRemoval();

    const [{ onSuccess }] = reactQueryMocks.useMutation.mock.calls[0] as [{ onSuccess: (data: unknown, input: { facilityId: string }) => unknown }];
    await onSuccess({}, { facilityId: "facility" });
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: dashboardOverviewKeys.all });
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: creditBatchKeys.emissionLinesForFacility("facility") });
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: creditBatchKeys.emissionsOverview("facility") });
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: certificationKeys.all });
  });
});

describe("useSubmitGhgStatementToVerifier", () => {
  it.each([
    new Error("Submit failed"),
    new SubmissionStreamStalledError(),
  ])("refreshes certification queries after $name", async (error) => {
    const invalidateQueries = vi.fn().mockResolvedValue(undefined);
    reactQueryMocks.useQueryClient.mockReturnValue({ invalidateQueries });
    reactQueryMocks.useMutation.mockClear();

    useSubmitGhgStatementToVerifier();

    const [{ onError }] = reactQueryMocks.useMutation.mock.calls[0] as [{
      onError: (error: Error) => void;
    }];
    await onError(error);
    expect(invalidateQueries).toHaveBeenCalledTimes(6);
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: dashboardOverviewKeys.all });
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: creditBatchKeys.emissionAllocationPrefix() });
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: creditBatchKeys.details() });
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: activityKeys.all });
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: certificationKeys.all,
    });
  });
});

describe("getRemovalCertifyRefetchInterval", () => {
  it("polls only for a locked submission or future measurement blocker", () => {
    expect(getRemovalCertifyRefetchInterval(undefined)).toBe(false);
    expect(
      getRemovalCertifyRefetchInterval({
        latestSubmission: null,
        futureDatedMeasurements: [],
      }),
    ).toBe(false);
    expect(
      getRemovalCertifyRefetchInterval({
        latestSubmission: { lockedAt: new Date() },
        futureDatedMeasurements: [],
      }),
    ).toBe(60_000);
    expect(
      getRemovalCertifyRefetchInterval({
        latestSubmission: null,
        futureDatedMeasurements: ["Application APP-1 is dated in the future."],
      }),
    ).toBe(60_000);
  });

  it("polls while a Removal deletion lease hides Delete", () => {
    expect(
      getRemovalCertifyRefetchInterval({
        latestSubmission: null,
        futureDatedMeasurements: [],
        deletionInProgress: true,
      }),
    ).toBe(60_000);
  });
});

describe("getRemovalPreflightRefetchInterval", () => {
  it("polls only while the removal submission lock is in flight", () => {
    expect(getRemovalPreflightRefetchInterval(undefined)).toBe(false);
    expect(
      getRemovalPreflightRefetchInterval({ lockInFlight: false }),
    ).toBe(false);
    expect(getRemovalPreflightRefetchInterval({ lockInFlight: true })).toBe(
      60_000,
    );
  });

  it("polls while a Removal deletion lease hides Delete", () => {
    expect(
      getRemovalPreflightRefetchInterval({
        lockInFlight: false,
        deletionInProgress: true,
      }),
    ).toBe(60_000);
    expect(
      getRemovalPreflightRefetchInterval({
        lockInFlight: false,
        deletionInProgress: false,
      }),
    ).toBe(false);
  });

  it("is wired into every removal preflight query", () => {
    reactQueryMocks.useQueries.mockReturnValue([
      { data: undefined, isError: false, refetch: vi.fn() },
      { data: undefined, isError: false, refetch: vi.fn() },
    ]);

    useRemovalPreflightSummaries("facility-1", ["removal-1", "removal-2"]);

    const [{ queries }] = reactQueryMocks.useQueries.mock.calls[0] as [{
      queries: Array<{
        refetchInterval: (query: {
          state: { data: { lockInFlight: boolean } | undefined };
        }) => number | false;
      }>;
    }];
    expect(queries).toHaveLength(2);
    for (const query of queries) {
      expect(
        query.refetchInterval({ state: { data: { lockInFlight: true } } }),
      ).toBe(60_000);
      expect(
        query.refetchInterval({ state: { data: { lockInFlight: false } } }),
      ).toBe(false);
    }
  });
});

describe("getRemovalsHubRefetchInterval", () => {
  it("polls while any hub row holds a Removal deletion lease", () => {
    expect(getRemovalsHubRefetchInterval(undefined)).toBe(false);
    expect(
      getRemovalsHubRefetchInterval({
        removals: [{ deletionInProgress: false }],
      }),
    ).toBe(false);
    expect(
      getRemovalsHubRefetchInterval({
        removals: [{ deletionInProgress: false }, { deletionInProgress: true }],
      }),
    ).toBe(60_000);
  });

  it("is wired into the removals hub query, so the fallback lease refreshes without preflight", () => {
    reactQueryMocks.useQuery.mockClear();
    reactQueryMocks.useQuery.mockReturnValue({ data: undefined });

    useRemovalsForFacility("facility-1");

    const [options] = reactQueryMocks.useQuery.mock.calls[0] as [{
      refetchInterval: (query: {
        state: { data: { removals: { deletionInProgress: boolean }[] } | undefined };
      }) => number | false;
    }];
    expect(
      options.refetchInterval({
        state: { data: { removals: [{ deletionInProgress: true }] } },
      }),
    ).toBe(60_000);
    expect(options.refetchInterval({ state: { data: undefined } })).toBe(false);
  });
});

describe("useFacilityCertifierSummary", () => {
  it("refetches on mount by default", () => {
    reactQueryMocks.useQuery.mockClear();
    useFacilityCertifierSummary("facility-1");
    expect(reactQueryMocks.useQuery.mock.calls[0][0]).not.toHaveProperty("refetchOnMount");
  });

  it("only reads the cache when asked to", () => {
    reactQueryMocks.useQuery.mockClear();
    useFacilityCertifierSummary("facility-1", true, { readCacheOnly: true });
    expect(reactQueryMocks.useQuery.mock.calls[0][0]).toMatchObject({
      refetchOnMount: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
    });
  });
});
