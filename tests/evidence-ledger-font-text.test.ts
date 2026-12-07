/**
 * Text drawn with the evidence-ledger fonts copies out of the PDF as written.
 *
 * fontkit caches one glyph object per glyph id with the code points it was
 * first created with; the guard in evidence-ledger/fonts.ts keeps glyphs
 * fetched without code points out of that cache. These cases cover glyphs
 * that other characters also reach: a ligature (arrow_up draws ↑) and a
 * substitution (i before a combining accent draws ı).
 */
import { describe, expect, it } from "vitest";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { Font } from "@react-pdf/renderer";
import type { TransportLeg } from "@/db/schema";
import { buildLedgerModel } from "@/lib/certification/evidence-ledger/build-model";
import { renderEvidenceLedgerPdf } from "@/lib/certification/evidence-ledger/pdf";

const common = {
  organizationName: "Example Carbon",
  memberBatchCodes: "CB-1",
  facilityName: "Example facility",
  externalProjectId: "prj-test",
  generatedAtIso: "2026-01-31T00:00:00.000Z",
};

const transportLeg = {
  id: "leg-1",
  entityType: "biochar",
  entityId: "biochar-1",
  originName: "Example facility",
  originGpsLatitude: -8.3,
  originGpsLongitude: 35.28,
  destinationName: "Coffee field",
  destinationGpsLatitude: -8.91,
  destinationGpsLongitude: 33.46,
  distanceKm: 240,
  distanceSource: "map_estimate",
  transportMethodType: "road",
  vehicleType: "truck",
  modelYear: null,
  loadMassKg: 600,
  calculationMethodType: "distance_based",
  isDerived: true,
} as unknown as TransportLeg;

describe("evidence ledger font text", () => {
  it("keeps every character of a ligature whose glyph also has its own code point", async () => {
    // DM Sans draws "arrow_up" as the ↑ glyph. If that glyph were cached for
    // the ↑ character alone, the eight characters would count as one.
    const destinationName = "North arrow_up terrace, coffee block beside the river";
    const bytes = await renderEvidenceLedgerPdf(buildLedgerModel({
      ...common,
      legsByCategory: { feedstock: [], biochar: [{ ...transportLeg, destinationName }], sample: [] },
      componentLine: { component: { id: "truck", name: "Delivery by truck" }, category: "biochar" },
    }));
    const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0 });
    try {
      const content = await (await (await task.promise).getPage(1)).getTextContent();
      const text = content.items.flatMap((item) => ("str" in item ? [item.str] : [])).join("").replace(/\s+/g, "");
      expect(text).toContain(destinationName.replace(/\s+/g, ""));
      expect(text).not.toContain("↑");
    } finally {
      await task.destroy();
    }
  });

  it("copies an accented i as i, not as a dotless ı", async () => {
    // DM Sans swaps i for ı before a combining accent; the ı glyph must keep
    // the i it came from, or "Río" copies out of the PDF as "Rı́o".
    const destinationName = "Río field";
    const bytes = await renderEvidenceLedgerPdf(buildLedgerModel({
      ...common,
      legsByCategory: { feedstock: [], biochar: [{ ...transportLeg, destinationName }], sample: [] },
      componentLine: { component: { id: "truck", name: "Delivery by truck" }, category: "biochar" },
    }));
    const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0 });
    try {
      const content = await (await (await task.promise).getPage(1)).getTextContent();
      const text = content.items.flatMap((item) => ("str" in item ? [item.str] : [])).join("").normalize("NFC");
      expect(text).toContain(destinationName);
      expect(text).not.toContain("ı");
    } finally {
      await task.destroy();
    }
  });

  it("leaves no glyph without code points in the font cache after rendering", async () => {
    await renderEvidenceLedgerPdf(buildLedgerModel({
      ...common,
      legsByCategory: { feedstock: [], biochar: [transportLeg], sample: [] },
      componentLine: { component: { id: "truck", name: "Delivery by truck" }, category: "biochar" },
    }));
    // Tripwire for a fontkit upgrade: the guard in fonts.ts wraps these members.
    const cached: Array<{ codePoints: number[] }> = [];
    for (const family of ["DM Sans", "DM Mono"]) {
      for (const source of Font.getRegisteredFonts()[family].sources) {
        const font = source.data as unknown as {
          _glyphs: Record<number, { codePoints: number[] } | undefined>;
          _getBaseGlyph: unknown;
        } | null;
        // react-pdf loads only the faces a document uses.
        if (!font) continue;
        expect(typeof font._getBaseGlyph).toBe("function");
        for (const glyph of Object.values(font._glyphs)) if (glyph) cached.push(glyph);
      }
    }
    expect(cached.length).toBeGreaterThan(0);
    expect(cached.filter((glyph) => glyph.codePoints.length === 0)).toEqual([]);
  });
});
