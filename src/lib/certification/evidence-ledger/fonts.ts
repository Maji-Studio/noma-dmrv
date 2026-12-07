/**
 * Registers the bundled DM Sans / DM Mono TTFs with react-pdf.
 *
 * The TTFs live alongside this module (./fonts/*.ttf) and are read by absolute
 * path at render time. `process.cwd()` is the repo root both under `pnpm dev`
 * and `next start`; for the Vercel serverless bundle these files must be traced
 * via `outputFileTracingIncludes` in next.config (deploy step — see
 * docs/open-questions.md). Registration is idempotent so repeated renders in a
 * warm Fluid instance don't re-register.
 */
import path from "node:path";
import { Font } from "@react-pdf/renderer";

const FONT_DIR = path.join(
  process.cwd(),
  "src/lib/certification/evidence-ledger/fonts",
);

const FAMILIES = [
  {
    family: "DM Sans",
    fonts: [
      { src: path.join(FONT_DIR, "DMSans-Regular.ttf"), fontWeight: 400 },
      { src: path.join(FONT_DIR, "DMSans-Medium.ttf"), fontWeight: 500 },
      { src: path.join(FONT_DIR, "DMSans-SemiBold.ttf"), fontWeight: 600 },
      { src: path.join(FONT_DIR, "DMSans-Bold.ttf"), fontWeight: 700 },
    ],
  },
  {
    family: "DM Mono",
    fonts: [
      { src: path.join(FONT_DIR, "DMMono-Regular.ttf"), fontWeight: 400 },
      { src: path.join(FONT_DIR, "DMMono-Medium.ttf"), fontWeight: 500 },
    ],
  },
];

/**
 * Mapped characters whose glyph a ligature also produces: DM Sans turns
 * "arrow_up" into ↑ and both families build ¼ ½ ¾ from sequences. Priming
 * these would give the glyph one code point, so the eight characters of
 * "arrow_up" would count as one. They are not parts of composite glyphs, so
 * skipping them keeps the comma fix and leaves them to their first use.
 */
const LIGATURE_OUTPUTS: ReadonlySet<number> = new Set([
  0x00bc, // ¼
  0x00bd, // ½
  0x00be, // ¾
  0x2191, // ↑
  0x2193, // ↓
]);

let registered = false;
let glyphCachePrimed: Promise<void> | null = null;

function registerEvidenceLedgerFonts(): void {
  if (registered) return;

  for (const family of FAMILIES) Font.register(family);

  // The ledger has long org names and GPS strings; the default hyphenation
  // callback would insert soft hyphens mid-token. Disable it so wrapping
  // happens on whitespace only (matches the HTML mockup's word-wrap).
  Font.registerHyphenationCallback((word) => [word]);

  registered = true;
}

/**
 * Register the fonts and prime fontkit's glyph cache, once per process.
 *
 * fontkit keeps one glyph object per glyph id, with the code points it was
 * first created with, and react-pdf's line breaking counts characters through
 * `glyph.codePoints`. When a PDF finishes, the font subsetter loads the parts
 * of composite glyphs (DM Sans builds `;` from `,` and `.`) with no code
 * points. If the subsetter reaches the comma before any layout does, every
 * later ledger in the process counts each comma as zero characters, and its
 * line breaks drift into the middle of words ("then f" / "loors").
 *
 * Looking up every mapped code point first means each glyph is created with
 * its own character, so the subsetter only ever reuses those objects. The
 * exception is LIGATURE_OUTPUTS, below.
 */
export function prepareEvidenceLedgerFonts(): Promise<void> {
  registerEvidenceLedgerFonts();
  glyphCachePrimed ??= primeGlyphCache().catch((error: unknown) => {
    glyphCachePrimed = null;
    throw error;
  });
  return glyphCachePrimed;
}

async function primeGlyphCache(): Promise<void> {
  for (const { family } of FAMILIES) {
    for (const source of Font.getRegisteredFonts()[family].sources) {
      // react-pdf keeps a rejected load for good; clear it so a later
      // render can retry a transient read failure.
      await source.load().catch((error: unknown) => {
        source.loadResultPromise = null;
        throw error;
      });
      const font = source.data;
      if (!font) continue;
      for (const codePoint of font.characterSet) {
        if (!LIGATURE_OUTPUTS.has(codePoint)) font.glyphForCodePoint(codePoint);
      }
    }
  }
}
