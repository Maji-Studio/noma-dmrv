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

  it("keeps Edit and Delete out of the row menu of a run that opens read only", () => {
    const actions = (readOnly: boolean) => {
      const column = createColumns(() => {}, () => {}, { "run-1": { level: "open" } } as never, () => readOnly).find((candidate) => candidate.id === "actions");
      const cell = (column?.cell as (context: { row: { original: unknown } }) => { props: { children: { props: { actions: { label: string }[] } } } })({ row: { original: { id: "run-1", code: "RUN-1", facilityId: "f1" } } });
      return cell.props.children.props.actions.map((action) => action.label);
    };
    expect(actions(false)).toEqual(["Open details", "Edit", "Delete"]);
    expect(actions(true)).toEqual(["Open details"]);
  });
});
