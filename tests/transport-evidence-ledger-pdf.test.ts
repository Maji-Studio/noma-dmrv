import { describe, expect, it } from "vitest";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { TransportLeg } from "@/db/schema";
import { buildLedgerModel } from "@/lib/certification/evidence-ledger/build-model";
import { renderEvidenceLedgerPdf } from "@/lib/certification/evidence-ledger/pdf";

const MULTIPAGE_LEG_COUNT = 28;
// Points between baselines that still count as the same table row.
const ROW_BASELINE_TOLERANCE = 4;

function leg(index: number): TransportLeg {
  return {
    id: `leg-${index}`,
    entityType: "feedstock",
    entityId: `feedstock-${index}`,
    originName: `Supplier ${index}`,
    originGpsLatitude: -3.286,
    originGpsLongitude: 37.157,
    destinationName: "Facility",
    destinationGpsLatitude: -3.348,
    destinationGpsLongitude: 37.34,
    distanceKm: 0.5,
    distanceSource: "map_estimate",
    transportMethodType: "road",
    vehicleType: "Heavy truck",
    modelYear: null,
    loadMassKg: 10,
    calculationMethodType: "distance_based",
    isDerived: false,
  } as unknown as TransportLeg;
}

async function pageTexts(pdfBytes: Buffer): Promise<string[]> {
  const loadingTask = getDocument({
    data: new Uint8Array(pdfBytes),
    verbosity: 0,
  });
  const pdf = await loadingTask.promise;
  try {
    return await Promise.all(
      Array.from({ length: pdf.numPages }, async (_, index) => {
        const page = await pdf.getPage(index + 1);
        const content = await page.getTextContent();
        return content.items
          .flatMap((item) => ("str" in item ? [item.str] : []))
          .join(" ");
      }),
    );
  } finally {
    await loadingTask.destroy();
  }
}

/** Text items on the first page with their right edge and baseline (pt). */
async function firstPageItems(pdfBytes: Buffer): Promise<Array<{ str: string; right: number; y: number }>> {
  const loadingTask = getDocument({ data: new Uint8Array(pdfBytes), verbosity: 0 });
  const pdf = await loadingTask.promise;
  try {
    const content = await (await pdf.getPage(1)).getTextContent();
    return content.items.flatMap((item) =>
      "str" in item ? [{ str: item.str, right: item.transform[4] + item.width, y: Math.round(item.transform[5]) }] : [],
    );
  } finally {
    await loadingTask.destroy();
  }
}

describe("renderEvidenceLedgerPdf", () => {
  it.each([
    { manualContribution: undefined, total: "6.329" },
    { manualContribution: { count: 2, value: { magnitude: "406.8", unit: "kg * km" } }, total: "6.7358" },
  ])("prints the exact component submission value $total in the claim and subtotal", async ({ manualContribution, total }) => {
    const model = buildLedgerModel({
      legsByCategory: {
        feedstock: [],
        biochar: [{ ...leg(1), entityType: "biochar", distanceKm: 6.329, loadMassKg: 1000 }],
        sample: [],
      },
      componentLine: { component: { id: "trike", name: "Delivery by trike" }, category: "biochar", manualContribution },
      memberBatchCodes: "CB-26-001",
      organizationName: "Example Carbon",
      facilityName: "Dark Earth Hub",
      externalProjectId: "prj_TEST",
      generatedAtIso: "2026-07-13T00:00:00.000Z",
    });

    const compactText = (await pageTexts(await renderEvidenceLedgerPdf(model))).join(" ").replace(/\s+/g, "");
    expect(compactText).toContain(`${total}tonne·km`);
    // The leg row prints its exact t·km, so no rounding rows appear.
    expect(compactText).toMatch(/BL-01.*?MAP·ESTIMATE6\.329/);
    // The row prints the distance operand the exact t·km uses.
    expect(compactText).toContain("6.329km1,000kg");
    expect(compactText).not.toContain("km·rt");
    expect(compactText).not.toContain("DISPLAYEDROWSUM");
    // One value per sheet: no "matches" check line, and the legend explains
    // only the distance basis the legs use.
    expect(compactText).not.toContain("matchesthepreparedvalue");
    expect(compactText).toContain("Routedestimatebetweenrecordedlocations.");
    for (const unused of ["MAP·DERIVED", "MAP·MANUAL", "DOCUMENT"]) expect(compactText).not.toContain(unused);
    expect(compactText).toContain("tonne·kilometre=distance(km)×load(t).");
    expect(compactText).toMatch(new RegExp(`SUBTOTAL:BIOCHAR·(SUBMISSIONVALUE|1LEG)${total.replace(".", "\\.")}METHODNOTE`));
    if (manualContribution) {
      expect(compactText).toContain("Trips6.329t·km+2manualentries0.4068t·km");
      expect(compactText).toContain("MANUALENTRIES·20.4068SUBTOTAL");
    }
  });

  it("keeps the method and distance-basis apparatus together in a multipage ledger", async () => {
    const model = buildLedgerModel({
      legsByCategory: {
        feedstock: Array.from({ length: MULTIPAGE_LEG_COUNT }, (_, index) =>
          leg(index + 1),
        ),
        biochar: [
          {
            ...leg(100),
            entityType: "biochar",
            distanceKm: 5.0025,
            loadMassKg: 1000,
          },
        ],
        sample: [],
      },
      memberBatchCodes: "CB-26-001",
      organizationName: "Example Carbon",
      facilityName: "Dark Earth Hub",
      externalProjectId: "prj_TEST",
      generatedAtIso: "2026-07-13T00:00:00.000Z",
    });

    expect(model.categories[0].roundingAdjustmentTkm).not.toBeUndefined();
    const pages = await pageTexts(await renderEvidenceLedgerPdf(model));
    expect(pages.length).toBeGreaterThan(1);
    const extractedText = pages.join(" ").replace(/\s+/g, " ");
    const compactText = extractedText.replace(/\s+/g, "");
    expect(compactText).toContain("dMRV·EXAMPLECARBON");
    expect(compactText).not.toContain("DARKEARTHCARBON");
    expect(compactText).toContain("DISPLAYEDROWSUM");
    expect(compactText).toContain("0.5km10kg");
    expect(compactText).not.toContain("km·rt");
    expect(compactText).toContain("ROUNDINGADJUSTMENT");
    expect(compactText).not.toContain("SCALINGADJUSTMENT");

    const apparatusPage = pages.find(
      (text) =>
        text.includes("Each leg's contribution") &&
        text.includes("Routed estimate") &&
        text.includes("tonne·kilometre"),
    );
    expect(apparatusPage).toBeDefined();
  });

  it("prints long exact foot values in full, ending on the leg values' right edge", async () => {
    const trip = (index: number, oneWayKm: number) =>
      ({ ...leg(index), entityType: "biochar" as const, distanceKm: oneWayKm, loadMassKg: 50 });
    const long = "0.30000000000000004";
    const model = buildLedgerModel({
      legsByCategory: { feedstock: [], biochar: [trip(1, 1), trip(2, 2)], sample: [] },
      componentLine: { component: { id: "trike", name: "Delivery by trike" }, category: "biochar", automaticMagnitude: long },
      memberBatchCodes: "CB-26-001",
      organizationName: "Example Carbon",
      facilityName: "Dark Earth Hub",
      externalProjectId: "prj_TEST",
      generatedAtIso: "2026-07-13T00:00:00.000Z",
    });

    const items = await firstPageItems(await renderEvidenceLedgerPdf(model));
    const legValue = items.find((item) => item.str === "0.1");
    const footValues = items.filter((item) => item.str === long);
    expect(legValue).toBeDefined();
    // The claim prints it once; the subtotal prints it again.
    expect(footValues.length).toBeGreaterThanOrEqual(2);
    expect(footValues.at(-1)!.right).toBeCloseTo(legValue!.right, 0);
  });

  it("ends a short subtotal on the leg values' right edge", async () => {
    const model = buildLedgerModel({
      legsByCategory: {
        feedstock: [],
        biochar: [{ ...leg(1), entityType: "biochar", distanceKm: 240, loadMassKg: 600 }],
        sample: [],
      },
      componentLine: { component: { id: "truck", name: "Delivery by truck" }, category: "biochar" },
      memberBatchCodes: "CB-26-001",
      organizationName: "Example Carbon",
      facilityName: "Dark Earth Hub",
      externalProjectId: "prj_TEST",
      generatedAtIso: "2026-07-13T00:00:00.000Z",
    });

    const items = await firstPageItems(await renderEvidenceLedgerPdf(model));
    // Each value sits on its row label's line; mixed font sizes in a row put
    // their baselines a point or two apart.
    const onRowOf = (label: RegExp) => {
      const row = items.find((item) => label.test(item.str.replace(/\s+/g, "")));
      expect(row).toBeDefined();
      return items.find((item) => item.str === "144" && Math.abs(item.y - row!.y) <= ROW_BASELINE_TOLERANCE);
    };
    const legValue = onRowOf(/^BL-01$/);
    const subtotal = onRowOf(/^SUBTOTAL:/);
    expect(legValue).toBeDefined();
    expect(subtotal).toBeDefined();
    expect(subtotal!.right).toBeCloseTo(legValue!.right, 0);
  });
});
