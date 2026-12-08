// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { ProductionRunWithRelations } from "@/data-access/production-runs";
import type { RecordLockView } from "@/lib/record-lock-view";
import { createColumns, isReadOnlyRun, productionRunRowActions } from "./production-run-list";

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
    const run = { id: "run-1", code: "RUN-1", facilityId: "f1" } as ProductionRunWithRelations;
    const lock: RecordLockView = { level: "open", heldBy: [], usedBy: [], freeFields: [], howToFree: null, returnedBy: [] };
    const labels = (readOnly: boolean) =>
      productionRunRowActions({ run, lock, readOnly, onEdit: () => {}, onDelete: () => {} }).map((action) => action.label);
    expect(labels(false)).toEqual(["Open details", "Edit", "Delete"]);
    expect(labels(true)).toEqual(["Open details"]);
  });

  it("reads a run only when it is outside the working facility or archived", () => {
    const active = { facilityId: "f1", archivedAt: null };
    const archived = { facilityId: "f1", archivedAt: new Date("2026-01-01T00:00:00Z") };
    expect(isReadOnlyRun(active, "f1")).toBe(false);
    expect(isReadOnlyRun(archived, "f1")).toBe(true);
    expect(isReadOnlyRun(active, "f2")).toBe(true);
    expect(isReadOnlyRun(active, null)).toBe(true);
  });
});
