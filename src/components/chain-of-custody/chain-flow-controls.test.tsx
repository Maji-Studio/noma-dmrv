// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { FLOW_FIT_PADDING } from "./chain-constants";
import { FlowControls } from "./chain-flow-graph";
import { WAYPOINT_NODE_TYPE } from "./flow-waypoint-layout";

const controls = vi.hoisted(() => ({ props: null as null | Record<string, unknown> }));
vi.mock("@xyflow/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@xyflow/react")>()),
  Controls: (props: Record<string, unknown>) => {
    controls.props = props;
    return null;
  },
}));
afterEach(cleanup);

it("fits the records and headers on Fit, never the bin waypoints", () => {
  const nodes = [
    { id: "column:run", type: "flowColumn", position: { x: 0, y: 0 }, data: {} },
    { id: "production-run:run-1", type: "chainNode", position: { x: 0, y: 40 }, data: {} },
    { id: "storage-bin:bb-1", type: WAYPOINT_NODE_TYPE, position: { x: 900, y: 900 }, data: {} },
  ];
  render(<FlowControls nodes={nodes} />);
  expect(controls.props?.fitViewOptions).toEqual({
    nodes: [{ id: "column:run" }, { id: "production-run:run-1" }],
    padding: FLOW_FIT_PADDING,
  });
});
