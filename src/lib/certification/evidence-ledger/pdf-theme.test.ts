import { createElement as h } from "react";
import { describe, expect, it } from "vitest";
import { Document, Page, Path } from "@react-pdf/renderer";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { NOMA_MARK_PATH } from "@/lib/noma-mark";
import { C, MASTHEAD_MARK_SIZE, nomaMark, renderLedgerToBuffer, t, theme, v } from "./pdf-theme";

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

describe("claim head", () => {
  it("wraps a long right-hand text beside the label instead of over it", async () => {
    const label = "Prepared for submission: durability eligibility";
    const right = "judged on the pooled replicate mean of every lab replicate in the batch";
    const bytes = await renderLedgerToBuffer(h(Document, {}, h(Page, { size: "A4", style: theme.page },
      v(theme.claim, {}, v(theme.claimHead, {}, t(theme.claimHeadLabel, label), t(theme.claimHeadEq, right))))));
    const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0 });
    try {
      const content = await (await (await task.promise).getPage(1)).getTextContent();
      const items = content.items.flatMap((item) =>
        "str" in item && item.str.trim()
          ? [{ str: item.str, x: item.transform[4], right: item.transform[4] + item.width, y: Math.round(item.transform[5]) }]
          : [],
      );
      // The label prints letter-spaced and uppercase; the right text does not.
      const isLabel = (str: string) => str === str.toUpperCase();
      const labelRight = Math.max(...items.filter((item) => isLabel(item.str)).map((item) => item.right));
      const rightItems = items.filter((item) => !isLabel(item.str));
      expect(new Set(rightItems.map((item) => item.y)).size).toBeGreaterThan(1);
      for (const item of rightItems) expect(item.x).toBeGreaterThan(labelRight);
    } finally {
      await task.destroy();
    }
  });
});
