import { beforeEach, expect, it, vi } from "vitest";
import { getCertifierProjectByFacility } from "@/data-access/certification";
import { listPinnedRemovalTemplateIds } from "@/data-access/credit-batch-removal-template";
import { getLatestTemplateObservation } from "@/data-access/removal-template-observations";
import { requireOrgContext } from "@/lib/auth/server";
import { makeTestOrgContext } from "../../../tests/helpers/test-org";
import { loadRemovalTemplateFactors } from "./removal-template-factors";

vi.mock("@/lib/auth/server", () => ({ requireOrgContext: vi.fn() }));
vi.mock("@/data-access/utils", () => ({ requireOrgFacility: vi.fn() }));
vi.mock("@/data-access/certification", () => ({ getCertifierProjectByFacility: vi.fn() }));
vi.mock("@/data-access/credit-batch-removal-template", () => ({ listPinnedRemovalTemplateIds: vi.fn() }));
vi.mock("@/data-access/removal-template-observations", () => ({ getLatestTemplateObservation: vi.fn() }));

const ctx = makeTestOrgContext();
const facilityId = "11111111-1111-4111-8111-111111111111";
const currentId = "facility-template";

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(requireOrgContext).mockResolvedValue(ctx);
  vi.mocked(listPinnedRemovalTemplateIds).mockResolvedValue(["old-batch-template"]);
  vi.mocked(getLatestTemplateObservation).mockResolvedValue({
    definition: { groups: [] }, enrichment: {},
  } as never);
});

it("returns no Settings factors when the facility has no template, even with a historical batch pin", async () => {
  vi.mocked(getCertifierProjectByFacility).mockResolvedValue({ removalTemplateId: null } as never);

  await expect(loadRemovalTemplateFactors(facilityId)).resolves.toEqual({ success: true, data: null });
  expect(getLatestTemplateObservation).not.toHaveBeenCalled();
});

it("loads the observation for the template selected by the facility", async () => {
  vi.mocked(getCertifierProjectByFacility).mockResolvedValue({ removalTemplateId: currentId } as never);

  await expect(loadRemovalTemplateFactors(facilityId)).resolves.toEqual({ success: true, data: [] });
  expect(getLatestTemplateObservation).toHaveBeenCalledExactlyOnceWith(ctx, "isometric", currentId);
});
