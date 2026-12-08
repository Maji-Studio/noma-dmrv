import { expect, it } from "vitest";
import { readGhgDraftsSettled } from "./read-ghg-drafts-settled";

it("reads four drafts at once and attempts every mirror even after a rejection", async () => {
  const mirrors = Array.from({ length: 11 }, (_, index) => index);
  const attempted: number[] = [];
  const failure = new Error("registry read failed");
  let inFlight = 0;
  let peak = 0;
  const reads = await readGhgDraftsSettled(mirrors, async id => {
    attempted.push(id);
    peak = Math.max(peak, ++inFlight);
    await Promise.resolve();
    inFlight--;
    if (id === 1) throw failure;
    return id;
  });
  expect(peak).toBe(4);
  expect(attempted).toEqual(mirrors);
  expect(reads).toEqual(mirrors.map(id => id === 1
    ? { status: "rejected", reason: failure }
    : { status: "fulfilled", value: id }));
});
