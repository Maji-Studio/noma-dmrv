// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { createColumns } from "./production-run-list";

describe("production run list columns", () => {
  it("labels the output columns Output, never Biochar, for every run", () => {
    const headers = createColumns(() => {}, () => {}, {} as never)
      .map((column) => column.header)
      .filter((header): header is string => typeof header === "string");
    expect(headers).toContain("Output wet mass");
    expect(headers).toContain("Output dry mass");
    expect(headers.filter((header) => /Biochar (wet|dry) mass/.test(header))).toEqual([]);
  });
});
