// @vitest-environment jsdom
/**
 * The record sheet as rendered: what the operator reads once the sheet has
 * said each fact once (pure parts in chain-record-links.test.ts).
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { UNKNOWN_FACILITY_TIMEZONE } from "@/lib/date-utils";
import { binLineage, BIN_NODE } from "@/lib/chain-of-custody/bin-test-fixtures";
import { ChainRecordSheet } from "./chain-record-sheet";
import { useChainGraph } from "./use-chain-graph";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
afterEach(cleanup);

const INTAKE = "feedstock:feedstock-1";

/** Lineage 1 with a 0.4 kg draw through the cob pile. */
function smallDraw() {
  const lineage = binLineage(1);
  const sources = lineage.sources!.map((source) => ({
    ...source,
    feedstocks: source.feedstocks.map((feedstock) => ({ ...feedstock, wetMassUsedKg: 0.4 })),
    feedstockDraws: source.feedstockDraws!.map((draw) => ({ ...draw, wetMassKg: 0.4 })),
  }));
  return { ...lineage, sources, feedstocks: sources[0]!.feedstocks };
}

function renderSheet(nodeId: string) {
  const { nodes, edges } = useChainGraph(smallDraw(), { timeZone: UNKNOWN_FACILITY_TIMEZONE });
  render(
    <ChainRecordSheet
      nodeId={nodeId}
      nodes={nodes}
      edges={edges}
      facilityId="facility-1"
      onClose={vi.fn()}
      onOpenNode={vi.fn()}
      onViewRecord={vi.fn()}
    />,
  );
  return screen.getByRole("dialog");
}

it("keeps a 0.4 kg intake draw visible once its single link drops the repeated figure", () => {
  const sheet = renderSheet(INTAKE);
  // The key figure carries the movement...
  expect(sheet.textContent).toMatch(/0\.4\s*kg/);
  expect(sheet.textContent).not.toMatch(/(^|[^.\d])0\s*kg/);
  // ...and the one Went to row stays a link to the bin, without the figure again.
  const row = within(sheet).getByRole("button", { name: /Cob pile/ });
  expect(row.textContent).not.toMatch(/kg/);
});

it("shows the bin's draw at the same precision", () => {
  const sheet = renderSheet(BIN_NODE.feedstock);
  expect(sheet.textContent).toMatch(/0\.4\s*kg/);
});
