import { expect, it, vi } from "vitest";
import type { DbTransaction } from "@/db";
import { makeTestOrgContext } from "../../tests/helpers/test-org";
import { assertComponentFileClaimFresh } from "./component-file-claim";
import { getLatestTemplateObservations } from "./removal-template-observations";
import { listEmissionLineFilesForBatches } from "./emission-line-files";
import { loadBatchesEmissionAutomaticFacts } from "./batch-emission-automatic-figures";

vi.mock("./removal-template-observations", () => ({ getLatestTemplateObservations: vi.fn() }));
vi.mock("./emission-line-files", () => ({ listEmissionLineFilesForBatches: vi.fn() }));
vi.mock("./batch-emission-automatic-figures", () => ({ loadBatchesEmissionAutomaticFacts: vi.fn() }));

it("passes the template sources into file review and excludes generated transport evidence from uploaded anchors", async () => {
  const types = ["trike", "truck"];
  const lineSources = Object.fromEntries(types.map(type => [type, { automaticSource: "delivery-transport",
    scope: "operating", origin: "reviewed", entryPolicy: "additive", vehicleTypes: [type] }]));
  vi.mocked(getLatestTemplateObservations).mockResolvedValue([{ externalTemplateId: "template", lineSources,
    definition: { groups: [{ components: types.map(id => ({ id, inputs: [{ type: "monitored", key: "mass_distance" }] })) }] },
  }] as never);
  vi.mocked(loadBatchesEmissionAutomaticFacts).mockResolvedValue({ batch: {
    automaticFigures: { "delivery-transport": { magnitude: "12", unit: "km * tonne" } },
    deliveryComponentFigures: { '["trike"]': { magnitude: "12", count: 1 }, '["truck"]': { magnitude: "0", count: 0 } },
  } });
  vi.mocked(listEmissionLineFilesForBatches).mockResolvedValue([{ anchor: { id: "anchor", creditBatchId: "batch", componentId: "trike", version: 1 },
    document: { id: "file", fileName: "trip.pdf", version: 1 } }] as never);
  const ctx = makeTestOrgContext();
  const tx = {} as DbTransaction;
  // Transport generates its evidence, so no uploaded component anchor enters the frozen set.
  await expect(assertComponentFileClaimFresh(ctx, tx, [{ id: "batch", removalTemplateId: "template" }], [], "removal")).resolves.toBeUndefined();
  expect(loadBatchesEmissionAutomaticFacts).toHaveBeenCalledWith(ctx, ["batch"], { removalId: "removal", templatesByBatch: { batch: expect.objectContaining({ lineSources }) } }, tx);
});
