// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { createColumns } from "./production-run-list";

describe("production run list columns", () => {
  it("labels the output columns Output, never Biochar, for every run", () => {
    const headers = createColumns(() => {}, () => {}, {} as never)
      .map((column) => column.header)
      .filter((header): header is string => typeof header === "string");
    const headerOf = (key: string) => createColumns(() => {}, () => {}, {} as never).find((column) => "accessorKey" in column && column.accessorKey === key)?.header;
    expect(headerOf("biocharOutputKg")).toBe("Output wet mass");
    expect(headerOf("biocharDryMassKg")).toBe("Output dry mass");
    expect(headerOf("biocharMoisturePercent")).toBe("Output moisture");
    expect(headers).toContain("Output wet mass");
    expect(headers).toContain("Output dry mass");
    expect(headers.filter((header) => /Biochar (wet|dry) mass/.test(header))).toEqual([]);
  });
});
