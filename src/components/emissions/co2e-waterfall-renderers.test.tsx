// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WaterfallChart } from "@/components/chain-of-custody/sankey/waterfall-chart";
import { buildWaterfall } from "@/components/chain-of-custody/sankey/waterfall-model";
import { START_FILL } from "@/components/ui/chart-tokens";
import { buildBatchSankey } from "@/lib/chain-of-custody/sankey";
import { buildCo2eBalance } from "./co2e-balance-model";
import { buildChartModel } from "./co2e-chart-model";
import { Co2eWaterfallChart, chartFits, valueLines } from "./co2e-waterfall-chart";
import { Co2eWaterfallRows } from "./co2e-waterfall-rows";
import { Co2eWaterfall } from "./co2e-waterfall";
import { makeLine } from "./emission-line-test-fixtures";

afterEach(cleanup);

const chartTokens = vi.hoisted(() => ({
  HATCH_CELL: 9,
  HATCH_ANGLE_DEG: 30,
  HATCH_STROKE: "var(--test-hatch)",
  STEP_FILL: "var(--test-step-fill)",
  STEP_STROKE: "var(--test-step-stroke)",
}));
vi.mock("@/components/ui/chart-tokens", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/components/ui/chart-tokens")>(),
  ...chartTokens,
}));

const onSelect = () => {};

it("fills the plot and row track when the broken axis spans less than a kilogram", () => {
  const power = makeLine({
    displayName: "Power",
    total: { magnitude: "1", unit: "kWh" },
    co2eFactor: { magnitude: "0.1", unit: "kgCO2e / kWh", inputKind: "energy", inputUnit: "kWh", kgPerInputUnit: 0.1 },
  });
  const balance = buildCo2eBalance([power], { tonnes: 4, gap: null });
  const model = buildChartModel(balance, { perGroup: false, breakAxis: true });
  expect(model.broken).toBe(true);
  expect(model.axisMax - model.axisMin).toBeCloseTo(0.2);

  const width = 800;
  const plotHeight = 200;
  const { container } = render(
    <Co2eWaterfallChart model={model} width={width} plotHeight={plotHeight} descending activeKey={null}
      pinnedKey={null} onHover={onSelect} onSelect={onSelect} ariaLabel="CO₂e chart" />,
  );
  const ticks = container.querySelectorAll(`line[x2="${width}"]`);
  const bottom = Number(ticks[0].getAttribute("y1"));
  const top = Number(ticks[ticks.length - 1].getAttribute("y1"));
  expect(bottom - top).toBeCloseTo(plotHeight);
  expect(Number(container.querySelector(`rect[fill="${START_FILL}"]`)?.getAttribute("height"))).toBeCloseTo(plotHeight);

  render(<Co2eWaterfallRows model={model} groupLabels={new Map()} activeKey={null} onSelect={onSelect} ariaLabel="CO₂e rows" />);
  const rows = within(screen.getByRole("list", { name: "CO₂e rows" }));
  const stored = rows.getByRole("button", { name: /^CO₂e stored:/ }).querySelector<HTMLElement>("[style*='width']");
  const step = rows.getByRole("button", { name: /^Power:/ }).querySelector<HTMLElement>("[style*='width']");
  expect(stored?.style.width).toBe("100%");
  expect(Number.parseFloat(step?.style.width ?? "")).toBeCloseTo(50);
});

it("draws zero and keeps every gridline in the plot for a negative net", () => {
  const power = makeLine({
    total: { magnitude: "130", unit: "kWh" },
    co2eFactor: { magnitude: "1", unit: "kgCO2e / kWh", inputKind: "energy", inputUnit: "kWh", kgPerInputUnit: 1 },
  });
  const balance = buildCo2eBalance([power], { tonnes: 0.1, gap: null });
  expect(balance.netKg).toBe(-30);
  const model = buildChartModel(balance, { perGroup: false, breakAxis: true });
  const width = 800;
  const plotHeight = 200;
  const { container } = render(
    <Co2eWaterfallChart model={model} width={width} plotHeight={plotHeight} descending activeKey={null}
      pinnedKey={null} onHover={onSelect} onSelect={onSelect} ariaLabel="CO₂e chart" />,
  );

  const ticks = [...container.querySelectorAll('svg text[text-anchor="end"]')];
  expect(ticks.map((tick) => tick.textContent)).toEqual(["-50", "0", "50", "100"]);
  const gridlines = [...container.querySelectorAll(`line[x2="${width}"]`)];
  const bottom = Number(gridlines[0].getAttribute("y1"));
  const top = Number(gridlines.at(-1)?.getAttribute("y1"));
  expect(bottom - top).toBeCloseTo(plotHeight);
});

it("draws chart hatches and step colors from the shared waterfall tokens", () => {
  const model = buildChartModel(buildCo2eBalance([makeLine({
    displayName: "Power",
    total: { magnitude: "20", unit: "kWh" },
    co2eFactor: { magnitude: "0.5", unit: "kgCO2e / kWh", inputKind: "energy", inputUnit: "kWh", kgPerInputUnit: 0.5 },
  })], { tonnes: 4, gap: null }), { perGroup: false, breakAxis: false });
  const props = { width: 800, plotHeight: 200, activeKey: null, pinnedKey: null, onHover: onSelect, onSelect };
  const { container } = render(
    <>
      <WaterfallChart {...props} model={buildWaterfall(buildBatchSankey([]))} />
      <Co2eWaterfallChart {...props} model={model} descending ariaLabel="CO₂e chart" />
      <Co2eWaterfallRows model={model} groupLabels={new Map()} activeKey={null} onSelect={onSelect} ariaLabel="CO₂e rows" />
    </>,
  );

  const patterns = container.querySelectorAll("pattern");
  expect(patterns).toHaveLength(2);
  for (const pattern of patterns) {
    expect(pattern.getAttribute("width")).toBe(String(chartTokens.HATCH_CELL));
    expect(pattern.getAttribute("height")).toBe(String(chartTokens.HATCH_CELL));
    expect(pattern.getAttribute("patternTransform")).toBe(`rotate(${chartTokens.HATCH_ANGLE_DEG})`);
    expect(pattern.querySelector("line")?.getAttribute("stroke")).toBe(chartTokens.HATCH_STROKE);
  }
  const step = container.querySelector(`rect[fill="${chartTokens.STEP_FILL}"]`);
  expect(step?.getAttribute("stroke")).toBe(chartTokens.STEP_STROKE);
  const row = within(screen.getByRole("list", { name: "CO₂e rows" })).getByRole("button", { name: /^Power:/ });
  const bar = row.querySelector<HTMLElement>("[style*='width']");
  expect(bar?.style.background).toBe(chartTokens.STEP_FILL);
  expect(bar?.style.border).toContain(chartTokens.STEP_STROKE);
});

it("dims the other steps' bars but keeps their figures and gap labels at full ink", () => {
  const power = makeLine({
    componentId: "power", displayName: "Power",
    total: { magnitude: "20", unit: "kWh" },
    co2eFactor: { magnitude: "0.5", unit: "kgCO2e / kWh", inputKind: "energy", inputUnit: "kWh", kgPerInputUnit: 0.5 },
  });
  const unconvertible = makeLine({ componentId: "ch4", displayName: "Methane", total: { magnitude: "1", unit: "kg" }, co2eFactor: null });
  const model = buildChartModel(buildCo2eBalance([power, unconvertible], { tonnes: 4, gap: null }), { perGroup: false, breakAxis: false });
  const { container } = render(
    <Co2eWaterfallChart model={model} width={800} plotHeight={200} descending activeKey="net" pinnedKey={null}
      onHover={onSelect} onSelect={onSelect} ariaLabel="CO₂e chart" />,
  );
  const dimmed = [...container.querySelectorAll("svg [opacity]")].filter((node) => node.getAttribute("opacity") !== "1");
  expect(dimmed.length).toBeGreaterThan(0);
  for (const node of dimmed) expect(node.querySelector("text")).toBeNull();
  for (const label of ["−10 kg", "Not in preview"]) {
    const text = [...container.querySelectorAll("svg text")].find((node) => node.textContent === label);
    expect(text).toBeDefined();
    expect(text?.closest("[opacity]")?.getAttribute("opacity") ?? "1").toBe("1");
  }
});

const FIT_COLUMNS = 13;
const FIT_WIDTH_STEP = 1;

function powerLine(index: number, partial: boolean) {
  return makeLine({
    componentId: `line-${index}`,
    displayName: `Power ${index}`,
    label: `Power ${index}`,
    groupKey: "pyrolysis",
    total: { magnitude: "10", unit: "kWh" },
    automaticFigure: { magnitude: "10", unit: "kWh" },
    records: partial ? { source: "productionRuns", count: 2, figure: { magnitude: "10", unit: "kWh" }, hasMissingReadings: true } : null,
    co2eFactor: { magnitude: "0.1", unit: "kgCO2e / kWh", inputKind: "energy", inputUnit: "kWh", kgPerInputUnit: 0.1 },
  });
}

it("keeps a chart of 13 columns with one partial step at the same width as a complete one", () => {
  const lines = Array.from({ length: FIT_COLUMNS - 2 }, (_, index) => powerLine(index, index === 0));
  const partial = buildChartModel(buildCo2eBalance(lines, { tonnes: 4, gap: null }), { perGroup: false, breakAxis: true });
  const partialColumn = partial.columns.find((column) => column.incomplete);
  expect(partialColumn?.value).not.toMatch(/at least/);
  expect(valueLines(partialColumn!, 0)).toEqual([partialColumn!.value]);
  const complete = buildChartModel(buildCo2eBalance(lines.map((line, index) => (index === 0 ? powerLine(index, false) : line)), { tonnes: 4, gap: null }), { perGroup: false, breakAxis: true });
  let width = FIT_WIDTH_STEP;
  while (!chartFits(complete, width)) width += FIT_WIDTH_STEP;
  expect(chartFits(partial, width)).toBe(true);
});

it("names applications in no Removal in the empty state on the Emissions tab (#1779)", () => {
  const balance = buildCo2eBalance([], { tonnes: null, gap: null, notInRemoval: { applicationIds: ["a1"], tonnes: 0.5, readOnly: false, allOutside: true } });
  render(<Co2eWaterfall balance={balance} selection={null} onSelect={onSelect} />);
  expect(screen.getByText("No emissions recorded yet")).toBeTruthy();
  expect(screen.getByText(/1 application \(500 kg CO₂e stored\) is not in a Removal yet\./)).toBeTruthy();
});
