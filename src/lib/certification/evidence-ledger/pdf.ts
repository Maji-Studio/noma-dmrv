/**
 * Transport Emissions Evidence Ledger — react-pdf renderer.
 *
 * Re-implements the approved HTML/CSS mockup in react-pdf's flexbox subset
 * (no CSS grid/tables there, so the "tables" are flex rows with fixed column
 * widths). Built from a pure `LedgerModel`; the only side effect is font
 * registration. `createElement` is used instead of JSX so this module renders
 * identically under Next's server bundle and a plain Node/tsx verifier, with no
 * dependency on the project's JSX transform.
 *
 * Design tokens and the shared document chrome (masthead, claim frame, table
 * frame, apparatus, footer) come from ./pdf-theme — the single source both
 * evidence ledgers draw on; only transport-specific styles live here.
 */
import { createElement as h, type ReactElement } from "react";
import { Document, Page, StyleSheet, Text } from "@react-pdf/renderer";
import { FACILITY_NOT_FOUND, formatCount, MISSING_VALUE } from "@/lib/copy-utils";
import { canonicalDecimal } from "@/lib/isometric/template-observations/units";
import { C, MONO, SANS, mastheadWordmark, renderLedgerToBuffer, t, theme, v } from "./pdf-theme";
import type { LedgerCategory, LedgerDistanceBasis, LedgerModel } from "./types";

const CAT_COLOR: Record<LedgerCategory["key"], string> = {
  feedstock: C.burnt,
  biochar: C.pink,
  sample: C.plum,
};

// Column widths in points (A4 content ≈ 527pt; route flexes). t·km is generous
// (60pt) so 4-digit-thousands subtotals never sit flush against the edge, and
// distance fits an exact "24.2468 km · rt" on one line.
// Numeric columns carry a left gap (paddingLeft) so right-aligned values don't
// touch the next column ("4,500 kg" against "Road").
const COL = { leg: 30, distance: 78, mass: 52, mode: 50, basis: 72, tkm: 60 };
const GAP = 8;

// ── Number formatting (DM Mono, tabular) ─────────────────────────────────────
const nf2 = (n: number): string =>
  n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const nfi = (n: number): string => n.toLocaleString("en-US");
// The same decimal the exact t·km uses, with thousands grouping on the integer part.
const nfExact = (n: number): string => {
  const [whole, fraction] = (canonicalDecimal(n) ?? String(n)).split(".");
  return `${BigInt(whole).toLocaleString("en-US")}${fraction ? `.${fraction}` : ""}`;
};

// Chrome (page, masthead, claim frame, section head, table frame, apparatus,
// footer) comes from the shared theme; the entries below are transport-specific.
const styles = {
  ...theme,
  ...StyleSheet.create({
  // Claim band body
  claimRow: { flexDirection: "row" },
  claimCell: {
    flex: 1,
    paddingVertical: 10,
    paddingHorizontal: 11,
    borderRightWidth: 1,
    borderRightColor: C.ink12,
  },
  claimCellTotal: { flexBasis: 0, flexGrow: 1.25, backgroundColor: C.ink, borderRightWidth: 0 },
  claimCatRow: { flexDirection: "row", alignItems: "center" },
  swatch: { width: 7, height: 7, marginRight: 5 },
  claimCat: {
    fontFamily: MONO,
    fontSize: 8,
    letterSpacing: 0.9,
    textTransform: "uppercase",
  },
  claimVal: { fontFamily: MONO, fontWeight: 500, fontSize: 22, marginTop: 4, letterSpacing: -0.4 },
  claimUnit: { fontFamily: MONO, fontSize: 8, color: C.ink40, marginTop: 2 },
  claimCheck: { fontFamily: MONO, fontSize: 7.5, color: C.green, marginTop: 5 },
  // Component ledgers: one value, its unit set beside it on the baseline.
  claimValRow: { flexDirection: "row", alignItems: "flex-end" },
  claimValUnit: { fontFamily: MONO, fontSize: 8, color: C.ink55, marginLeft: 8, marginBottom: 4 },
  claimBreakdown: { fontFamily: MONO, fontSize: 7.5, color: C.ink55, marginTop: 4 },

  // Leg table body. Rows run a little tighter than the theme's so a
  // ten-leg component, its foot rows and the apparatus fit on one page.
  tr: { ...theme.tr, paddingVertical: 4.5 },
  legRef: { fontFamily: MONO, fontSize: 8.5, color: C.ink70, fontWeight: 500 },
  routeLine: { fontFamily: SANS, fontSize: 9, lineHeight: 1.3 },
  routeArrow: { color: C.ink40 },
  geo: { fontFamily: MONO, fontSize: 6.5, color: C.ink40, marginTop: 2 },
  qtyUnit: { color: C.ink40, fontSize: 7 },
  oneWay: { fontFamily: MONO, fontSize: 6.5, color: C.ink40, marginTop: 2, textAlign: "right" },
  modeText: { fontFamily: MONO, fontSize: 8 },
  veh: { fontFamily: SANS, fontSize: 7, color: C.ink40, marginTop: 1 },
  // Plain text, not a chip: every row carries one, and a bordered chip wrapped
  // "MAP · ESTIMATE" onto two lines and doubled the row height.
  prov: {
    fontFamily: MONO,
    fontSize: 6.5,
    color: C.ink55,
    letterSpacing: 0.3,
    textTransform: "uppercase",
    marginTop: 2,
  },
  provDerived: { color: C.plum },
  tkm: { fontFamily: MONO, fontWeight: 500, fontSize: 10, textAlign: "right" },

  subLabel: {
    fontFamily: MONO,
    fontSize: 8,
    color: C.ink70,
    letterSpacing: 1,
    textTransform: "uppercase",
  },
  subVal: { fontFamily: MONO, fontWeight: 500, fontSize: 11, textAlign: "right" },

  // Apparatus: the note and legend share the width evenly so each legend
  // entry stays on one or two lines. Legend keys are short ("Map · derived"):
  // 72pt column.
  apparatus: { ...theme.apparatus, marginTop: 14 },
  noteCol: { ...theme.noteCol, flex: 1 },
  legendKey: { ...theme.legendKey, width: 72 },

  // Component ledgers name their registry component under the title.
  componentName: { fontFamily: SANS, fontSize: 11, color: C.ink70, marginTop: 6, maxWidth: 300 },
  }),
};

function masthead(model: LedgerModel): ReactElement {
  const left = v(styles.mastheadLeft, {},
    mastheadWordmark(model.organizationName),
    t(styles.eyebrow, "TRANSPORTATION MODULE V1.1 · DISTANCE BASED · EQUATION 3"),
    h(Text, { style: styles.title }, "Transport Emissions\nEvidence Ledger"),
    model.component ? t(styles.componentName, model.component.name) : null,
  );
  const pair = (label: string, val: string) =>
    v(styles.metaPair, {}, t(styles.metaLabel, label), t(styles.metaVal, val));
  const right = v(styles.metaCol, {},
    pair("Member batches", model.memberBatchCodes ?? MISSING_VALUE.none),
    pair("Facility", model.facilityName ?? FACILITY_NOT_FOUND),
    pair("Registry project", model.externalProjectId ?? MISSING_VALUE.notSet),
    model.component
      ? pair("Registry component", model.component.id)
      : pair("Legs reconciled", `${model.totalLegs} across ${formatCount(model.categories.length, "category", "categories")}`),
  );
  return v(styles.masthead, {}, left, right);
}

/** One category's cell on the combined ledger's claim band. */
function claimCell(cat: LedgerCategory): ReactElement {
  return v(styles.claimCell, {},
    v(styles.claimCatRow, {},
      v([styles.swatch, { backgroundColor: CAT_COLOR[cat.key] }], {}),
      t(styles.claimCat, cat.name.split(" ")[0]),
    ),
    t(styles.claimVal, nf2(cat.subtotalTkm)),
    t(styles.claimUnit, `tonne·km · ${formatCount(cat.legs.length, "leg")}`),
    t(styles.claimCheck, "•  matches the prepared value"),
  );
}

/**
 * A component ledger carries one category and one value: the value, its unit
 * and leg count, and the trips + manual entries split when there is one. The
 * category chip, the formula and the "matches" line would only repeat the
 * section head and the subtotal right below.
 */
function componentClaimBand(model: LedgerModel, cat: LedgerCategory): ReactElement {
  const manual = model.manualEntries;
  return v(styles.claim, {},
    v(styles.claimHead, {},
      t(styles.claimHeadLabel, "Prepared for submission: mass · distance"),
    ),
    v(styles.claimRow, {}, v(styles.claimCell, {},
      v(styles.claimValRow, {},
        t([styles.claimVal, { marginTop: 0 }], model.submittedMagnitude ?? nf2(cat.subtotalTkm)),
        t(styles.claimValUnit, `tonne·km · ${formatCount(cat.legs.length, "leg")}`),
      ),
      manual
        ? t(
          styles.claimBreakdown,
          `Trips ${model.tripsMagnitude} t·km + ${formatCount(manual.count, "manual entry", "manual entries")} ${manual.magnitude} t·km`,
        )
        : null,
    )),
  );
}

function claimBand(model: LedgerModel): ReactElement {
  if (model.component && model.categories[0]) return componentClaimBand(model, model.categories[0]);
  const totalCell = v([styles.claimCell, styles.claimCellTotal], {},
    t([styles.claimCat, { color: "rgba(255,255,255,0.75)" }], "Total mass·distance"),
    t([styles.claimVal, { color: C.paper }], nf2(model.totalTkm)),
    t([styles.claimUnit, { color: "rgba(255,255,255,0.55)" }], "tonne·kilometres"),
    t(
      [styles.claimCheck, { color: C.greenLite }],
      `•  ${formatCount(model.totalLegs, "leg")} ${
        model.totalLegs === 1 ? "matches" : "match"
      } the prepared values`,
    ),
  );
  const cells = [...model.categories.map(claimCell), totalCell];
  const equation = "value = sum of distance × mass for each category";
  return v(styles.claim, {},
    v(styles.claimHead, {},
      t(styles.claimHeadLabel, "Prepared for submission: mass · distance"),
      t(styles.claimHeadEq, equation),
    ),
    v(styles.claimRow, {}, ...cells),
  );
}

function routeCell(leg: LedgerCategory["legs"][number]): ReactElement {
  const origin = leg.originName ?? MISSING_VALUE.notRecorded;
  const dest = leg.destinationName ?? MISSING_VALUE.notRecorded;
  const geo =
    leg.originGeo || leg.destinationGeo
      ? `${leg.originGeo ?? MISSING_VALUE.notRecorded} › ${leg.destinationGeo ?? MISSING_VALUE.notRecorded}`
      : "coordinates not recorded";
  return v({ flex: 1, paddingRight: 8 }, {},
    h(Text, { style: styles.routeLine },
      origin,
      h(Text, { style: styles.routeArrow }, "  ›  "),
      dest,
    ),
    t(styles.geo, geo),
  );
}

function legRow(leg: LedgerCategory["legs"][number], isLast: boolean): ReactElement {
  // Exact rows print their operands in full so the row can be recomputed.
  const num = (n: number) => leg.tkmMagnitude ? nfExact(n) : nfi(n);
  return v([styles.tr, isLast && styles.trLast], { wrap: false },
    t([styles.legRef, { width: COL.leg }], leg.ref),
    routeCell(leg),
    // Counted round trip on top (it feeds the t·km), the entered one-way
    // distance under it so the doubling is visible on the row.
    v({ width: COL.distance, paddingLeft: 4 }, {},
      h(Text, { style: styles.qty },
        num(leg.distanceKm),
        h(Text, { style: styles.qtyUnit }, " km · rt")),
      t(styles.oneWay, `${num(leg.oneWayDistanceKm)} one way`),
    ),
    h(Text, { style: [styles.qty, { width: COL.mass, paddingLeft: GAP }] },
      leg.massMissing ? MISSING_VALUE.notRecorded : num(leg.loadMassKg),
      leg.massMissing ? "" : h(Text, { style: styles.qtyUnit }, " kg")),
    v({ width: COL.mode, paddingLeft: GAP }, {},
      t(styles.modeText, leg.mode),
      leg.vehicle ? t(styles.veh, leg.vehicle) : null,
    ),
    v({ width: COL.basis, paddingLeft: GAP }, {},
      t([styles.prov, leg.basis === "Map · derived" && styles.provDerived], leg.basis),
    ),
    h(Text, { style: [styles.tkm, { width: COL.tkm, paddingLeft: GAP }] }, leg.tkmMagnitude ?? nf2(leg.tkm)),
  );
}

function ledgerSection(cat: LedgerCategory, model: LedgerModel): ReactElement {
  const header = v(styles.sectionHead, { minPresenceAhead: 80 },
    v([styles.rule, { backgroundColor: CAT_COLOR[cat.key] }], {}),
    t(styles.sectionName, cat.name),
    t(styles.sectionTag, cat.tag),
    t(styles.sectionEqn, "round-trip distance × mass ÷ 1000 = t·km"),
  );
  const th = v(styles.th, {},
    t([styles.thText, { width: COL.leg }], "Leg"),
    t([styles.thText, { flex: 1 }], "Route"),
    t([styles.thText, { width: COL.distance, textAlign: "right", paddingLeft: 4 }], "Distance"),
    t([styles.thText, { width: COL.mass, textAlign: "right", paddingLeft: GAP }], "Load mass"),
    t([styles.thText, { width: COL.mode, paddingLeft: GAP }], "Mode"),
    t([styles.thText, { width: COL.basis, paddingLeft: GAP }], "Basis"),
    t([styles.thText, { width: COL.tkm, textAlign: "right", paddingLeft: GAP }], "t·km"),
  );
  const rows = cat.legs.map((leg, i) => legRow(leg, i === cat.legs.length - 1));
  const footRow = (
    label: string,
    value: string,
    unit: string | null,
    override?: Record<string, unknown>,
  ) =>
    v([styles.tfoot, override], {},
      t([styles.subLabel, { flex: 1 }], label),
      // The unit sits beside the value, as in the leg rows, so each foot row
      // is one line.
      h(Text, { style: [styles.subVal, { width: COL.tkm + 40 }] },
        value,
        unit ? h(Text, { style: styles.qtyUnit }, ` ${unit}`) : null,
      ),
    );
  // Intermediate operand rows sit on the lighter wash; the submitted subtotal
  // keeps the default emphasized footer treatment.
  const operandRow = { backgroundColor: C.sea };
  const stackedRow = { borderTopWidth: 1, borderTopColor: C.ink12 };
  const operandRows =
    cat.roundingAdjustmentTkm == null || cat.displayedRowSumTkm == null
      ? []
      : [
          footRow(
            `Displayed row sum: ${cat.key} · ${formatCount(cat.legs.length, "leg")}`,
            cat.displayedRowSumMagnitude ?? nf2(cat.displayedRowSumTkm),
            "t·km",
            operandRow,
          ),
          footRow(
            "Rounding adjustment: displayed rows to recorded sum",
            cat.roundingAdjustmentMagnitude ?? nf2(cat.roundingAdjustmentTkm),
            "t·km",
            { ...operandRow, ...stackedRow },
          ),
        ];
  const manual = model.component ? model.manualEntries : undefined;
  if (manual) operandRows.push(footRow(
    `Manual entries · ${manual.count}`, manual.magnitude, "t·km",
    operandRows.length ? { ...operandRow, ...stackedRow } : operandRow,
  ));
  const subtotal = footRow(
    `Subtotal: ${cat.key} · ${operandRows.length ? "submission value" : formatCount(cat.legs.length, "leg")}`,
    model.submittedMagnitude ?? nf2(cat.subtotalTkm),
    "t·km",
    operandRows.length ? stackedRow : undefined,
  );
  const foot = operandRows.length ? v({}, {}, ...operandRows, subtotal) : subtotal;
  return v(styles.section, {}, header, v(styles.table, {}, th, ...rows, foot));
}

const METHOD_NOTE_COMBINED =
  "Each leg's contribution is distance × mass, summed per category into the single " +
  "mass and distance value prepared for Isometric Certify. The removal template's fixed transport factor is applied " +
  "by the registry. Vehicle type and model year are Transportation module records. noma prepares distance and mass; Certify computes " +
  "the sum of (distance × mass) over legs, times that factor. This sheet shows the " +
  "per-leg breakdown behind each prepared value. The per-leg bills of lading remain attached " +
  "as Sources on the Removal.";

const METHOD_NOTE_COMPONENT =
  "Certify multiplies the value by the component's transport factor. " +
  "Vehicle type and model year are Transportation module records.";

/** What each distance basis means, in the order the legend lists them. */
const BASIS_LEGEND: ReadonlyArray<readonly [LedgerDistanceBasis, string]> = [
  ["Map · derived", "Routed estimate, auto-derived from the stored supplier / customer distance."],
  ["Map · manual", "Routed estimate, entered for this leg."],
  ["Map · estimate", "Routed estimate between recorded locations."],
  ["Document", "Distance taken from the trip's document."],
];

function apparatus(model: LedgerModel): ReactElement {
  const componentMethod =
    "The sheet lists only the legs this registry component counts; their sum" +
    (model.manualEntries ? " plus the manual entries" : "") +
    " is the value prepared for it. " +
    METHOD_NOTE_COMPONENT;
  const note = v(styles.noteCol, {},
    t(styles.noteH, "Method note"),
    t(styles.noteBody, model.component ? componentMethod : METHOD_NOTE_COMBINED),
  );
  const legendRow = (k: string, d: string) =>
    v(styles.legendRow, {}, t(styles.legendKey, k), t(styles.legendDesc, d));
  // Only the bases the sheet's legs use, so the legend explains this sheet.
  const used = new Set(model.categories.flatMap(cat => cat.legs.map(leg => leg.basis)));
  const legend = v(styles.legendCol, {},
    t(styles.noteH, "Distance basis"),
    ...BASIS_LEGEND.filter(([basis]) => used.has(basis)).map(([basis, desc]) => legendRow(basis, desc)),
    legendRow("t·km", "tonne·kilometre = distance (km) × load (t)."),
  );
  return v(styles.apparatus, { wrap: false }, note, legend);
}

function footer(model: LedgerModel): ReactElement {
  const date = model.generatedAtIso.slice(0, 10);
  return v(styles.footer, { fixed: true },
    t(
      styles.footerText,
      `NOMA DMRV · TRANSPORT EVIDENCE LEDGER · ${formatCount(model.totalLegs, "leg").toUpperCase()}`,
    ),
    h(Text, {
      style: styles.footerText,
      render: ({ pageNumber, totalPages }: { pageNumber: number; totalPages: number }) =>
        `GENERATED ${date} · PAGE ${pageNumber} / ${totalPages}`,
    }),
  );
}

function buildDocument(model: LedgerModel): ReactElement {
  const sections = model.categories
    .filter((c) => c.legs.length > 0)
    .map(cat => ledgerSection(cat, model));
  return h(Document, {
    title: `Transport Emissions Evidence Ledger${model.memberBatchCodes ? `: ${model.memberBatchCodes}` : ""}${model.component ? `, ${model.component.name}` : ""}`,
    author: "noma dMRV",
    subject: "Transport mass and distance by leg for the prepared registry values",
  },
    h(Page, { size: "A4", style: styles.page },
      masthead(model),
      claimBand(model),
      ...sections,
      apparatus(model),
      footer(model),
    ),
  );
}

export async function renderEvidenceLedgerPdf(model: LedgerModel): Promise<Buffer> {
  return renderLedgerToBuffer(buildDocument(model));
}
