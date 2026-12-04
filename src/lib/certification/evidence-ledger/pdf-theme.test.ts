import { describe, expect, it } from "vitest";
import { Path } from "@react-pdf/renderer";
import { NOMA_MARK_PATH } from "@/lib/noma-mark";
import { C, MASTHEAD_MARK_SIZE, nomaMark } from "./pdf-theme";

// @react-pdf/pdfkit's `_normalizeColor` mis-parses the 8-digit hex that
// @react-pdf/stylesheet folds `rgba()` into, so any translucent token paints
// border strokes bright red. Tokens must stay 6-digit hex, pre-flattened over
// paper — this guards the regression rather than the exact shades.
describe("evidence-ledger PDF tokens", () => {
  it.each(Object.entries(C))("%s is a 6-digit hex colour", (_name, value) => {
    expect(value).toMatch(/^#[0-9a-f]{6}$/);
  });
});

describe("nomaMark", () => {
  it("paints the official mark path in ink at the masthead size", () => {
    const mark = nomaMark();
    const props = mark.props as { style: { width: number; height: number }; children: { type: unknown; props: { d: string; fill: string } } };
    expect(props.style).toMatchObject({ width: MASTHEAD_MARK_SIZE, height: MASTHEAD_MARK_SIZE });
    expect(props.children.type).toBe(Path);
    expect(props.children.props).toEqual({ d: NOMA_MARK_PATH, fill: C.ink });
  });
});
