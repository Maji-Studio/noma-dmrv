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
 * The fontkit 2.0 TTFFont members the cache guard wraps. `_glyphs` and
 * `_getBaseGlyph` are internal; tests/evidence-ledger-font-text.test.ts
 * fails if a fontkit upgrade changes them.
 */
type GlyphCachingFont = {
  _glyphs: Record<number, unknown>;
  _getBaseGlyph(id: number, codePoints?: number[]): unknown;
  getGlyph(id: number, codePoints?: number[]): unknown;
};

let registered = false;

/**
 * Register the fonts with react-pdf, once per process, with each source's
 * load wrapped to guard fontkit's glyph cache.
 *
 * fontkit keeps one glyph object per glyph id, with the code points it was
 * first created with, and react-pdf's line breaking counts characters through
 * `glyph.codePoints`. Composite glyphs (DM Sans builds `;` from `,` and `.`)
 * fetch their parts with no code points, both when drawn and when a finished
 * PDF subsets the font. If that happens before any layout reaches the comma,
 * every later ledger in the process counts each comma as zero characters, and
 * its line breaks drift into the middle of words ("then f" / "loors").
 *
 * The guard builds such a glyph fresh and keeps it out of the cache, so every
 * layout sees the glyphs a fresh process would. react-pdf still loads only the
 * faces a document uses, and the guard is in place before layout reads one.
 */
export function registerEvidenceLedgerFonts(): void {
  if (registered) return;

  for (const family of FAMILIES) {
    Font.register(family);
    for (const source of Font.getRegisteredFonts()[family.family].sources) guardOnLoad(source);
  }

  // The ledger has long org names and GPS strings; the default hyphenation
  // callback would insert soft hyphens mid-token. Disable it so wrapping
  // happens on whitespace only (matches the HTML mockup's word-wrap).
  Font.registerHyphenationCallback((word) => [word]);

  registered = true;
}

type FontSource = ReturnType<typeof Font.getFont>;

function guardOnLoad(source: FontSource): void {
  const load = source.load.bind(source);
  source.load = () => {
    const loading = load();
    // react-pdf sets this synchronously inside load(); keep it to compare.
    const attempt = source.loadResultPromise;
    return loading.then(
      () => {
        if (source.data) keepCodePointlessGlyphsUncached(source.data as unknown as GlyphCachingFont);
      },
      (error: unknown) => {
        // react-pdf keeps a rejected load for good; clear it so a later
        // render can retry a transient read failure. Only clear this
        // attempt: a render that shared it may fail after a retry began.
        if (source.loadResultPromise === attempt) source.loadResultPromise = null;
        throw error;
      },
    );
  };
}

const guardedFonts = new WeakSet<object>();

function keepCodePointlessGlyphsUncached(font: GlyphCachingFont): void {
  if (guardedFonts.has(font)) return;
  guardedFonts.add(font);
  const getBaseGlyph = font._getBaseGlyph.bind(font);
  const getGlyph = font.getGlyph.bind(font);
  const uncached = (id: number) => {
    const glyph = getBaseGlyph(id);
    delete font._glyphs[id];
    return glyph;
  };
  font._getBaseGlyph = (id, codePoints = []) =>
    codePoints.length > 0 || font._glyphs[id] ? getBaseGlyph(id, codePoints) : uncached(id);
  font.getGlyph = (id, codePoints = []) =>
    codePoints.length > 0 || font._glyphs[id] ? getGlyph(id, codePoints) : uncached(id);
}
