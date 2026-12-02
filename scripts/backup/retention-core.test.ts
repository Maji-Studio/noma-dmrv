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
    const times = ["20260101-000000", "20251225-000000", "20251224-235959", "20251127-000000",
      "20251126-235959", "20250101-000000", "20241231-235959"].map(dump);
    const plan = planRetention(times, now);
    expect(times.map(name => plan.keep.find(k => k.name === name)?.reason)).toEqual([
      "newest dump", "last 7 days or newer", "earliest in ISO week", "earliest in ISO week",
      "earliest in calendar month", "earliest in calendar month", undefined,
    ]);
    expect(plan.delete).toEqual([times[6]]);
  });
  it("selects earliest representatives across Sunday/Monday and year boundaries", () => {
    const times = ["20260101-010000", "20251229-230000", "20251228-235959", "20251101-000000", "20251130-000000"].map(dump);
    const plan = planRetention(times, new Date("2026-01-13T00:00:00Z"));
    expect(plan.delete).toEqual([times[4]]);
    expect(plan.keep.map(k => k.name)).toContain(times[1]);
    // Without the newest exception, Jan 1 and Dec 29 belong to one ISO week.
    expect(planRetention([...times, dump("20260112-000000")], new Date("2026-01-13Z")).delete).toContain(times[0]);
  });
  it("keeps the last surviving archive after a long outage", () => {
    const names = ["20200101-000000", "20210101-000000"].map(dump);
    expect(planRetention(names, now)).toEqual({ keep: [{ name: names[1], reason: "newest dump" }], delete: [names[0]] });
  });
});
