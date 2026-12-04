/**
 * The Map's geography and the Trail's evidence never show a bin, so they read
 * the chain's records only: they neither pay for nor fail on the bin and
 * stock read that the chain endpoint adds for the Flow and the record sheet.
 */
import { expect, it, vi } from "vitest";
import type { OrgContext } from "@/lib/auth/server";

const reads = vi.hoisted(() => ({ records: 0, withBins: 0 }));
vi.mock("./chain-of-custody", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./chain-of-custody")>()),
  getChainOfCustodyRecords: vi.fn(async () => {
    reads.records += 1;
    throw new Error("records read");
  }),
  getChainOfCustodyData: vi.fn(async () => {
    reads.withBins += 1;
    throw new Error("bin read");
  }),
}));

const { getChainOfCustodyGeoData } = await import("./chain-of-custody-geo");
const { getApplicationTrailEvidence } = await import("./chain-of-custody-trail");
const ctx: OrgContext = { organizationId: "org-1", userId: "user-1", orgRole: "admin", isPlatformAdmin: false };

it.each([
  ["geography", getChainOfCustodyGeoData],
  ["trail evidence", getApplicationTrailEvidence],
])("reads the %s from the chain's records, without bins", async (_name, load) => {
  reads.records = 0;
  reads.withBins = 0;
  await expect(load(ctx, "application-1")).rejects.toThrow("records read");
  expect(reads).toEqual({ records: 1, withBins: 0 });
});
