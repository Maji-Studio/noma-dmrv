import { describe, expect, it } from "vitest";
import { parseDumpTimestamp, planRetention } from "./retention-core";

const dump = (stamp: string) => `noma-production-${stamp}.dump`;
const now = new Date("2026-01-01T00:00:00Z");
describe("UTC retention", () => {
  it("accepts only exact UTC archive names with a real calendar date", () => {
    expect(parseDumpTimestamp("noma-staging-20240229-235959.dump")).toBe(Date.UTC(2024, 1, 29, 23, 59, 59));
    for (const name of [dump("20250229-000000"), dump("20260101-240000"), "unknown", "pre-reset/" + dump("20200101-000000")]) {
      expect(parseDumpTimestamp(name)).toBeNull();
      expect(planRetention([name], now).keep).toEqual([{ name, reason: "unrecognized name" }]);
    }
  });
  it("includes exact cutoff instants in each younger tier", () => {
    // Each dump is alone in its ISO week and month, so only age decides.
    const times = ["20260101-000000", "20251225-000000", "20251201-000000", "20251127-000000",
      "20251102-000000", "20250105-000000", "20241231-235959"].map(dump);
    const plan = planRetention(times, now);
    expect(times.map(name => plan.keep.find(k => k.name === name)?.reason)).toEqual([
      "newest dump", "last 7 days or newer", "earliest in calendar month", "earliest in ISO week",
      "earliest in calendar month", "earliest in calendar month", undefined,
    ]);
    expect(plan.delete).toEqual([times[6]]);
  });
  it("keeps a month's first dump even when its ISO week started in the previous month", () => {
    // Mon 29 Dec and Thu 1 Jan share an ISO week; 1 Jan is still January's first.
    const times = ["20251229-010000", "20260101-010000", "20260102-010000", "20260201-010000"].map(dump);
    const plan = planRetention(times, new Date("2026-02-20T00:00:00Z"));
    expect(plan.keep.map(k => k.name)).toEqual(expect.arrayContaining([times[0], times[1], times[3]]));
    expect(plan.delete).toEqual([times[2]]);
  });
  it("never loses a tier's representative while pruning every night for 400 days", () => {
    const start = Date.UTC(2025, 0, 1, 1, 17);
    const stamp = (t: number) => new Date(t).toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
    let kept: string[] = [];
    for (let day = 0; day < 400; day++) {
      const at = start + day * 86_400_000;
      kept = planRetention([...kept, dump(stamp(at))], new Date(at + 60_000)).keep.map(k => k.name);
    }
    const end = start + 399 * 86_400_000 + 60_000;
    const times = kept.map(name => parseDumpTimestamp(name)!);
    const ageDays = (t: number) => (end - t) / 86_400_000;
    // Every nightly dump younger than 7 days survives (the prune runs just after the dump).
    expect(times.filter(t => ageDays(t) <= 7)).toHaveLength(7);
    // Every calendar month within the year still has its first dump.
    const months = new Set(times.filter(t => ageDays(t) <= 365).map(t => new Date(t).toISOString().slice(0, 7)));
    const expected = new Set<string>();
    for (let t = end - 365 * 86_400_000; t <= end; t += 86_400_000) expected.add(new Date(t).toISOString().slice(0, 7));
    const firstFullMonth = [...expected].slice(1);
    expect([...months]).toEqual(expect.arrayContaining(firstFullMonth));
    // Retention stays bounded: 7 daily + about 5 weekly + about 13 monthly.
    expect(kept.length).toBeLessThanOrEqual(28);
  });
  it("keeps the last surviving archive after a long outage", () => {
    const names = ["20200101-000000", "20210101-000000"].map(dump);
    expect(planRetention(names, now)).toEqual({ keep: [{ name: names[1], reason: "newest dump" }], delete: [names[0]] });
  });
});
