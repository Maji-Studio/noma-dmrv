import { expect, it } from "vitest";
import { planMirror } from "./mirror-core";

it("copies missing and size-changed objects, including empty files, and never removes destination-only keys", () => {
  const source = [{ key: "same", size: 3 }, { key: "changed", size: 2 }, { key: "nested/empty", size: 0 }];
  const destination = [{ key: "old", size: 1 }, source[0], { key: "changed", size: 5 }];
  expect(planMirror(source, destination)).toEqual(source.slice(1));
  expect(planMirror([], destination)).toEqual([]);
});
