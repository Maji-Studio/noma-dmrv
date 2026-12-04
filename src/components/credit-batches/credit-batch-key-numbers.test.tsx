import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeLine } from "@/components/emissions/emission-line-test-fixtures";
import { CreditBatchKeyNumbers } from "./credit-batch-page-header";

const litres = { magnitude: "2.7", unit: "kgCO2e / liter", kgPerInputUnit: 2.7, inputUnit: "L", inputKind: "volume" as const };
const diesel = makeLine({ componentId: "diesel", co2eFactor: litres, total: { magnitude: "100", unit: "L" } } as never);
const direct = makeLine({ componentId: "ch4", co2eFactor: null, total: { magnitude: "1", unit: "kg" } } as never);

const state = vi.hoisted(() => ({
  preview: null as null | { co2eStoredTonnes: number | null; missingInputs: string[] },
  lines: { data: undefined } as { data?: unknown[]; error?: unknown; isError?: boolean },
  removalTemplateId: null as string | null,
  tab: "overview" as string,
  batchRefreshFailed: false,
  useLines: vi.fn(),
}));

vi.mock("next/link", () => ({ default: ({ children }: { children: unknown }) => <a>{children as never}</a> }));
vi.mock("./credit-batch-page-context", () => ({
  useCreditBatchPage: () => ({
    tab: state.tab,
    batchRefreshFailed: state.batchRefreshFailed,
    batch: { id: "b1", facilityId: "f1", co2eStoredPreview: state.preview, removalTemplateId: state.removalTemplateId },
    pageModel: undefined,
    pageModelError: null,
    go: vi.fn(),
  }),
}));
vi.mock("@/hooks/use-certification", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/use-certification")>()),
  useBatchDurabilitySummary: () => ({ data: undefined, isError: false }),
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
    state.useLines.mockReset().mockImplementation((scope) => scope ? state.lines : {});
    state.preview = null;
    state.lines = { data: undefined };
  });

  it("keeps the CO₂e stored cell and three columns when there is no figure and no gap sentence", () => {
    state.preview = { co2eStoredTonnes: null, missingInputs: [] };
    const html = renderToStaticMarkup(<CreditBatchKeyNumbers />);
    expect(html).toContain("CO₂e stored");
    expect(html).not.toContain("Carbon estimate");
    expect(html).toContain("Not yet computed");
    expect(html).toContain("sm:grid-cols-3");
    expect(html).not.toContain("sm:grid-cols-2");
    expect(html.match(/<dt/g)).toHaveLength(3);
  });

  it("adds the net preview as a second line under the stored figure", () => {
    state.preview = { co2eStoredTonnes: 4, missingInputs: [] };
    state.lines = { data: [diesel] };
    const html = renderToStaticMarkup(<CreditBatchKeyNumbers />);
    expect(html).toContain("Before project emissions");
    expect(html).toContain("3.73 t after emissions (preview)");
  });

  it("leaves the net line to the headline on the Emissions tab", () => {
    state.tab = "emissions";
    state.preview = { co2eStoredTonnes: 4, missingInputs: [] };
    state.lines = { data: [diesel] };
    const html = renderToStaticMarkup(<CreditBatchKeyNumbers />);
    expect(html).toContain("CO₂e stored");
    expect(html).not.toContain("after emissions (preview)");
  });

  it("disables the emissions read when the batch has no Removal template", () => {
    state.removalTemplateId = null;
    state.preview = { co2eStoredTonnes: 4, missingInputs: [] };
    state.lines = { data: [diesel] };
    expect(renderToStaticMarkup(<CreditBatchKeyNumbers />)).not.toContain("after emissions (preview)");
    expect(state.useLines).toHaveBeenCalledWith(null);
  });

  it("shows a plain net when a recorded component has no preview", () => {
    state.preview = { co2eStoredTonnes: 4, missingInputs: [] };
    state.lines = { data: [diesel, direct] };
    const html = renderToStaticMarkup(<CreditBatchKeyNumbers />);
    expect(html).toContain("3.73 t after emissions (preview)");
    expect(html).not.toContain("at most");
  });

  it("gives the emissions alone when there is no stored figure", () => {
    state.preview = { co2eStoredTonnes: null, missingInputs: [] };
    state.lines = { data: [diesel] };
    expect(renderToStaticMarkup(<CreditBatchKeyNumbers />)).toContain("270 kg emissions (preview)");
  });

  it("hides the previous net when a refetch fails with cached lines", () => {
    state.preview = { co2eStoredTonnes: 4, missingInputs: [] };
    state.lines = { data: [diesel], error: new Error("blocked"), isError: true };
    expect(renderToStaticMarkup(<CreditBatchKeyNumbers />)).not.toContain("after emissions (preview)");
  });

  it("hides the net when the batch refresh failed and the stored CO₂e is the older read", () => {
    state.preview = { co2eStoredTonnes: 4, missingInputs: [] };
    state.lines = { data: [diesel] };
    state.batchRefreshFailed = true;
    const html = renderToStaticMarkup(<CreditBatchKeyNumbers />);
    expect(html).toContain("CO₂e stored");
    expect(html).not.toContain("after emissions (preview)");
  });

  it("adds nothing without lines (no template, a failed read, still loading) or without a previewed component", () => {
    state.preview = { co2eStoredTonnes: 4, missingInputs: [] };
    for (const lines of [{ data: undefined }, { data: undefined, error: new Error("blocked") }, { data: [] }, { data: [direct] }]) {
      state.lines = lines;
      expect(renderToStaticMarkup(<CreditBatchKeyNumbers />)).not.toContain("(preview)");
    }
  });
});
