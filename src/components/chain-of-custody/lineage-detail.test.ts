import { describe, expect, it } from "vitest";
import { detailPair, detailText, figuresDetail, rowMass, type LineageDetail } from "./lineage-detail";

const figures = (wetKg: number | null, dryKg: number | null, form: Parameters<typeof figuresDetail>[1]["form"]) =>
  ({ label: "Row", figures: { wetKg, dryKg, form } }) satisfies LineageDetail;

describe("detailText", () => {
  it.each([
    ["moved", 350, 315, "Wet: 350 kg · Dry: 315 kg"],
    ["moved", 350, null, "Wet: 350 kg · Dry: Not recorded"],
    ["moved", null, null, "Wet: Not recorded · Dry: Not recorded"],
    ["stock", 350, 315, "Wet: 350 kg · Dry: 315 kg"],
    // Stock reads at stock precision; a movement keeps a small figure visible.
    ["stock", 0.04, 0.03, "Wet: 0 kg · Dry: 0 kg"],
    ["moved", 0.04, 0.03, "Wet: 0.04 kg · Dry: 0.03 kg"],
    ["known", 350, 315, "Wet: 350 kg · Dry: 315 kg"],
    ["known", 350, null, "Wet: 350 kg"],
    ["known", null, 315, "Dry: 315 kg"],
    ["wet", 350, 315, "Wet: 350 kg"],
    ["kg", 350, 315, "350 kg"],
  ] as const)("reads %s figures %s and %s as %s", (form, wet, dry, expected) => {
    expect(detailText(figures(wet, dry, form))).toBe(expected);
  });

  it("shows plain text as it is", () => {
    expect(detailText({ label: "Field", text: "North field" })).toBe("North field");
  });
});

describe("detailPair", () => {
  it("reads a wet and dry pair, wet first, from its figures", () => {
    expect(detailPair(figures(350, 315, "moved"))).toEqual({ wet: "350 kg", dry: "315 kg", dryRecorded: true });
    expect(detailPair(figures(350, null, "moved"))).toEqual({ wet: "350 kg", dry: "Not recorded", dryRecorded: false });
  });

  it("is null for a single-sided figure and for text, however it reads", () => {
    expect(detailPair(figures(350, null, "known"))).toBeNull();
    expect(detailPair(figures(350, 315, "wet"))).toBeNull();
    expect(detailPair(figures(350, null, "kg"))).toBeNull();
    expect(detailPair({ label: "Look", text: "Wet: 350 kg · Dry: 315 kg" })).toBeNull();
  });
});

describe("figuresDetail", () => {
  it("leaves out a row with nothing to show", () => {
    expect(figuresDetail("Row", { wetKg: null, dryKg: null, form: "known" })).toBeNull();
    expect(figuresDetail("Row", { wetKg: null, dryKg: 5, form: "wet" })).toBeNull();
  });
});

describe("rowMass", () => {
  it("is the figures with their basis and side, only for a comparable entry", () => {
    const comparable = { ...figures(350, 315, "moved"), comparison: { basis: "recorded", side: "to" } } as const;
    expect(rowMass(comparable)).toEqual({ wetKg: 350, dryKg: 315, basis: "recorded", side: "to" });
    expect(rowMass({ ...figures(350, 315, "moved"), comparison: { basis: "applied" } })).toEqual({ wetKg: 350, dryKg: 315, basis: "applied" });
    expect(rowMass(figures(350, 315, "moved"))).toBeNull();
    expect(rowMass({ label: "Field", text: "North field" })).toBeNull();
  });
});
