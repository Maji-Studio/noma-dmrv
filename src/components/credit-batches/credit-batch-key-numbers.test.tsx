import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeLine } from "@/components/emissions/emission-line-test-fixtures";
import { CreditBatchKeyNumbers } from "./credit-batch-page-header";

const litres = { magnitude: "2.7", unit: "kgCO2e / liter", kgPerInputUnit: 2.7, inputUnit: "L", inputKind: "volume" as const };
const diesel = makeLine({ componentId: "diesel", co2eFactor: litres, total: { magnitude: "100", unit: "L" } } as never);
const direct = makeLine({ componentId: "ch4", co2eFactor: null, total: { magnitude: "1", unit: "kg" } } as never);

/** Every application in a Removal unless `held` says less (#1779). */
const stored = (tonnes: number | null, held = tonnes, outside = 0) => ({
  co2eStoredTonnes: tonnes, missingInputs: [], heldCo2eStoredTonnes: held,
  notInRemoval: { applicationIds: Array.from({ length: outside }, (_, index) => `a${index}`), co2eStoredTonnes: tonnes === null || held === null ? null : tonnes - held },
});

const state = vi.hoisted(() => ({
  preview: null as null | { co2eStoredTonnes: number | null; missingInputs: string[]; heldCo2eStoredTonnes: number | null; notInRemoval: { applicationIds: string[]; co2eStoredTonnes: number | null; allOutside?: boolean } },
  lines: { data: undefined } as { data?: unknown[]; error?: unknown; isError?: boolean },
  removalTemplateId: null as string | null,
  tab: "overview" as string,
  batchRefreshFailed: false,
  readOnly: false,
  certifiedAt: null as Date | null,
  durability: undefined as undefined | Record<string, unknown>,
  useLines: vi.fn(),
}));

vi.mock("next/link", () => ({ default: ({ children }: { children: unknown }) => <a>{children as never}</a> }));
vi.mock("./credit-batch-page-context", () => ({
  useCreditBatchPage: () => ({
    tab: state.tab,
    batchRefreshFailed: state.batchRefreshFailed,
    readOnly: state.readOnly ? { reason: "archived" } : undefined,
    batch: { id: "b1", facilityId: "f1", co2eStoredPreview: state.preview, certifiedAt: state.certifiedAt, removalTemplateId: state.removalTemplateId },
    pageModel: undefined,
    pageModelError: null,
    go: vi.fn(),
  }),
}));
vi.mock("@/hooks/use-certification", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/use-certification")>()),
  useBatchDurabilitySummary: () => ({ data: state.durability, isError: false }),
}));
vi.mock("@/hooks/use-emission-entries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/use-emission-entries")>()),
  useBatchEmissionLines: state.useLines,
}));

describe("CreditBatchKeyNumbers", () => {
  beforeEach(() => {
    state.removalTemplateId = "template-1";
    state.tab = "overview";
    state.batchRefreshFailed = false;
    state.readOnly = false;
    state.certifiedAt = null;
    state.durability = undefined;
    state.useLines.mockReset().mockImplementation((scope) => scope ? state.lines : {});
    state.preview = null;
    state.lines = { data: undefined };
  });

  it("keeps the CO₂e stored cell and three columns when there is no figure and no gap sentence", () => {
    state.preview = stored(null);
    const html = renderToStaticMarkup(<CreditBatchKeyNumbers />);
    expect(html).toContain("CO₂e stored");
    expect(html).not.toContain("Carbon estimate");
    expect(html).toContain("Not yet computed");
    expect(html).toContain("sm:grid-cols-3");
    expect(html).not.toContain("sm:grid-cols-2");
    expect(html.match(/<dt/g)).toHaveLength(3);
  });

  it("names no application as not in a Removal on a marked batch", () => {
    state.preview = stored(4, 2, 1);
    state.lines = { data: [diesel] };
    expect(renderToStaticMarkup(<CreditBatchKeyNumbers />)).toContain("is not in a Removal yet");
    state.certifiedAt = new Date("2026-12-10");
    const html = renderToStaticMarkup(<CreditBatchKeyNumbers />);
    expect(html).not.toContain("not in a Removal");
    expect(html).toContain("CO₂e stored");
  });

  it("drops the sample to-do hint on a marked batch and keeps the count", () => {
    state.preview = stored(null);
    state.durability = { sampling: "sampled", usableReplicateCount: 0, minimumReplicates: 3, sampleCount: 0 };
    expect(renderToStaticMarkup(<CreditBatchKeyNumbers />)).toContain("A sampled credit batch needs 3");
    state.certifiedAt = new Date("2026-12-10");
    const html = renderToStaticMarkup(<CreditBatchKeyNumbers />);
    expect(html).toContain("0 of 3");
    expect(html).not.toContain("A sampled credit batch needs");
  });

  it("adds the net preview as a second line under the stored figure", () => {
    state.preview = stored(4);
    state.lines = { data: [diesel] };
    const html = renderToStaticMarkup(<CreditBatchKeyNumbers />);
    expect(html).toContain("Before project emissions");
    expect(html).toContain("3.73 t after emissions (preview)");
  });

  it("nets only applications a Removal holds and names the rest under the net (#1779)", () => {
    state.preview = stored(4, 2, 1);
    state.lines = { data: [diesel] };
    const html = renderToStaticMarkup(<CreditBatchKeyNumbers />);
    expect(html).toContain("≈ 4.00 t CO₂e");
    expect(html).toContain("1.73 t in Removals after emissions (preview)");
    expect(html).toContain("1 application (2 t CO₂e stored) is not in a Removal yet.");
  });

  it("names the left-out applications without a net, and drops yet on a read-only batch (#1779)", () => {
    state.preview = { ...stored(null, null, 1), notInRemoval: { applicationIds: ["a0"], co2eStoredTonnes: null } };
    state.lines = { data: [] };
    expect(renderToStaticMarkup(<CreditBatchKeyNumbers />)).toContain("1 application is not in a Removal yet.");
    state.preview = stored(4, 2, 1);
    state.lines = { data: [diesel] };
    state.readOnly = true;
    expect(renderToStaticMarkup(<CreditBatchKeyNumbers />)).toContain("1 application (2 t CO₂e stored) is not in any Removal.");
  });

  it("leaves the net line to the headline on the Emissions tab", () => {
    state.tab = "emissions";
    state.preview = stored(4);
    state.lines = { data: [diesel] };
    const html = renderToStaticMarkup(<CreditBatchKeyNumbers />);
    expect(html).toContain("CO₂e stored");
    expect(html).not.toContain("after emissions (preview)");
  });

  it("disables the emissions read when the batch has no Removal template", () => {
    state.removalTemplateId = null;
    state.preview = stored(4);
    state.lines = { data: [diesel] };
    expect(renderToStaticMarkup(<CreditBatchKeyNumbers />)).not.toContain("after emissions (preview)");
    expect(state.useLines).toHaveBeenCalledWith(null);
  });

  it("shows a plain net when a recorded component has no preview", () => {
    state.preview = stored(4);
    state.lines = { data: [diesel, direct] };
    const html = renderToStaticMarkup(<CreditBatchKeyNumbers />);
    expect(html).toContain("3.73 t after emissions (preview)");
    expect(html).not.toContain("at most");
  });

  it("gives the emissions alone when there is no stored figure", () => {
    state.preview = stored(null);
    state.lines = { data: [diesel] };
    expect(renderToStaticMarkup(<CreditBatchKeyNumbers />)).toContain("270 kg emissions (preview)");
  });

  it("hides the previous net when a refetch fails with cached lines", () => {
    state.preview = stored(4);
    state.lines = { data: [diesel], error: new Error("blocked"), isError: true };
    expect(renderToStaticMarkup(<CreditBatchKeyNumbers />)).not.toContain("after emissions (preview)");
  });

  it("still names the application in no Removal when the emissions read fails (#1779)", () => {
    state.preview = { ...stored(4, 0, 1), notInRemoval: { applicationIds: ["a0"], co2eStoredTonnes: 4, allOutside: true } };
    state.lines = { data: undefined, error: new Error("blocked"), isError: true };
    const html = renderToStaticMarkup(<CreditBatchKeyNumbers />);
    expect(html).not.toContain("(preview)");
    expect(html).toContain("1 application is not in a Removal yet.");
  });

  it("hides the net when the batch refresh failed and the stored CO₂e is the older read", () => {
    state.preview = stored(4);
    state.lines = { data: [diesel] };
    state.batchRefreshFailed = true;
    const html = renderToStaticMarkup(<CreditBatchKeyNumbers />);
    expect(html).toContain("CO₂e stored");
    expect(html).not.toContain("after emissions (preview)");
  });

  it("adds nothing without lines (no template, a failed read, still loading) or without a previewed component", () => {
    state.preview = stored(4);
    for (const lines of [{ data: undefined }, { data: undefined, error: new Error("blocked") }, { data: [] }, { data: [direct] }]) {
      state.lines = lines;
      expect(renderToStaticMarkup(<CreditBatchKeyNumbers />)).not.toContain("(preview)");
    }
  });
});
