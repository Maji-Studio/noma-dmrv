/**
 * Ledgers rendered one after another in the same process must wrap the same
 * way as a ledger rendered alone.
 *
 * fontkit caches one glyph object per glyph id, keeping the code points it was
 * first created with. Composite glyphs (DM Sans builds `;` from `,` and `.`)
 * fetch their parts without code points. If that is the first time the process
 * meets the comma glyph, the cache keeps a comma that maps to no characters,
 * and every later layout counts each comma as zero characters: line breaks
 * drift one character right per comma ("differences, then f" / "loors"). The
 * first test renders a transport ledger so a semicolon reaches the comma
 * before any layout does.
 *
 * Keep this in its own file: Vitest isolates modules per file, so fontkit's
 * cache starts empty here regardless of what other ledger tests render. The
 * tests share that cache and run in order.
 */
import { describe, expect, it } from "vitest";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { Font } from "@react-pdf/renderer";
import type { Sample, TransportLeg } from "@/db/schema";
import { buildLedgerModel } from "@/lib/certification/evidence-ledger/build-model";
import { buildDurabilityLedgerModel } from "@/lib/certification/evidence-ledger/durability-build-model";
import { buildThousandYearDurabilityLedgerModel } from "@/lib/certification/evidence-ledger/durability-1000-build-model";
import { renderDurabilityLedgerPdf } from "@/lib/certification/evidence-ledger/durability-pdf";
import { renderThousandYearDurabilityLedgerPdf } from "@/lib/certification/evidence-ledger/durability-1000-pdf";
import { renderEvidenceLedgerPdf } from "@/lib/certification/evidence-ledger/pdf";

// Text left of this x (pt) is the method note; the legend column starts further right.
const NOTE_COLUMN_RIGHT = 320;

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

const durabilityArgs = {
  ...common,
  attributionByRunId: new Map<string, number>(),
  batches: [{
    creditBatchId: "batch-1", creditBatchCode: "CB-1",
    runs: [{ id: "run-1", biocharDryMassKg: 100 }],
    samples: [{
      id: "sample-1", sampleCode: "S-1", samplingTime: new Date("2026-01-01"),
      labName: "Lab", hToCOrgRatio: 0.3, oToCOrgRatio: 0.1,
      totalCarbonPercent: 80, inorganicCarbonPercent: 1, organicCarbonPercent: 79,
      sReflectanceFraction: 0.9,
    } as Sample],
  }],
};

/** The method note's lines on page 1, joined with single spaces. */
async function methodNote(bytes: Buffer): Promise<string> {
  const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0 });
  try {
    const content = await (await (await task.promise).getPage(1)).getTextContent();
    const lines = new Map<number, string>();
    for (const item of content.items) {
      if (!("str" in item) || item.transform[4] > NOTE_COLUMN_RIGHT) continue;
      const y = Math.round(item.transform[5]);
      lines.set(y, (lines.get(y) ?? "") + item.str);
    }
    return [...lines.values()].join(" ").replace(/\s+/g, " ");
  } finally {
    await task.destroy();
  }
}

describe("evidence ledger fonts across renders", () => {
  it("wraps durability method notes on word boundaries after a transport ledger has rendered", async () => {
    await renderEvidenceLedgerPdf(buildLedgerModel({
      ...common,
      legsByCategory: { feedstock: [], biochar: [transportLeg], sample: [] },
      componentLine: { component: { id: "truck", name: "Delivery by truck" }, category: "biochar" },
    }));

    const thousand = await methodNote(await renderThousandYearDurabilityLedgerPdf(
      buildThousandYearDurabilityLedgerModel(durabilityArgs),
    ));
    expect(thousand).toContain(
      "The local preview averages those raw differences, then floors a negative mean at zero; " +
        "both the raw and credited means are disclosed. No total-minus-organic fallback",
    );
    expect(thousand).toContain("The registry combines the submitted lists");

    const twoHundred = await methodNote(await renderDurabilityLedgerPdf(buildDurabilityLedgerModel({
      ...durabilityArgs,
      facilityReferenceSoilTemperature: {
        declaredSoilTemperatureC: 12, effectiveSoilTemperatureC: 12,
        temperatureFloored: false, source: "Reference", method: "Declared", warnings: [],
      },
    })));
    expect(twoHundred).toContain(
      "per measured production batch, representative of the full range of physical characteristics",
    );
  });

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
        expect(font).not.toBeNull();
        expect(typeof font!._getBaseGlyph).toBe("function");
        for (const glyph of Object.values(font!._glyphs)) if (glyph) cached.push(glyph);
      }
    }
    expect(cached.length).toBeGreaterThan(0);
    expect(cached.filter((glyph) => glyph.codePoints.length === 0)).toEqual([]);
  });
});
