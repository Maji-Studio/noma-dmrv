import { beforeEach, describe, expect, it, vi } from "vitest";
import { MAFINGA_CODE } from "./constants";

const state = vi.hoisted(() => ({
  rows: new Map<string, Array<Record<string, unknown>>>(),
  conditions: new Map<string, unknown>(),
  joinConditions: new Map<string, unknown>(),
}));

vi.mock("@/db", async () => {
  const { getTableName } = await import("drizzle-orm");
  return { db: {
    select: () => ({
      from: (table: Parameters<typeof getTableName>[0]) => {
        const name = getTableName(table);
        const query = {
          innerJoin: (joined: Parameters<typeof getTableName>[0], condition: unknown) => {
            state.joinConditions.set(getTableName(joined), condition);
            return query;
          },
          where: (condition: unknown) => {
            state.conditions.set(name, condition);
            return { limit: async () => state.rows.get(name) ?? [] };
          },
        };
        return query;
      },
    }),
  } };
});
vi.mock("@/lib/cli/org-context", () => ({
  CliBootstrapError: class CliBootstrapError extends Error {},
  resolveCliAdminIdentity: vi.fn(async () => ({ userId: "admin-1", organizationId: "org-1" })),
  runWithCliOrgContext: vi.fn(async (_identity: unknown, fn: () => Promise<void>) => fn()),
}));
vi.mock("./registry", () => ({ registryEnvironment: vi.fn() }));
vi.mock("./infrastructure", () => ({ seedInfrastructure: vi.fn() }));
vi.mock("./production", () => ({ seedProduction: vi.fn(async () => ({ batchId: "batch-1" })) }));
vi.mock("./distribution", () => ({ seedDistribution: vi.fn(async () => ({ id: "delivery-1" })) }));
vi.mock("./applications", () => ({ seedApplications: vi.fn() }));
vi.mock("./evidence", () => ({ seedEvidence: vi.fn() }));
vi.mock("./certification", () => ({ seedCertification: vi.fn() }));
vi.mock("@/fn/facilities", () => ({ updateFacilityFn: vi.fn(async () => ({ success: true, data: {} })) }));

import { updateFacilityFn } from "@/fn/facilities";
import { seedApplications } from "./applications";
import { seedCertification } from "./certification";
import { seedDistribution } from "./distribution";
import { seedEvidence } from "./evidence";
import { seedInfrastructure } from "./infrastructure";
import { seedMafinga } from "./run";

/** Column names referenced by a drizzle condition, for lookup assertions. */
function columnNames(node: unknown, found: string[] = []): string[] {
  if (!node || typeof node !== "object") return found;
  const chunks = (node as { queryChunks?: unknown[] }).queryChunks;
  if (Array.isArray(chunks)) {
    for (const chunk of chunks) columnNames(chunk, found);
    return found;
  }
  const column = node as { name?: unknown; columnType?: unknown };
  if (typeof column.name === "string" && typeof column.columnType === "string") {
    found.push(column.name);
  }
  return found;
}

describe("Mafinga seed idempotency", () => {
  const FACILITY_ID = "2be309a0-5725-4ae0-b4a2-91945e3d0c53";
  const infrastructure = {
    facility: { id: FACILITY_ID, version: 1 }, operator: { id: "operator-1" },
    registryStatus: "stubbed", certificationSkipReason: "no registry credentials",
  } as Awaited<ReturnType<typeof seedInfrastructure>>;

  beforeEach(() => {
    state.rows.clear();
    state.conditions.clear();
    state.joinConditions.clear();
    vi.clearAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(seedInfrastructure).mockResolvedValue(infrastructure);
  });

  it("refuses a facility found by name without the completion code", async () => {
    state.rows.set("facilities", [{ id: FACILITY_ID, code: "auto-code" }]);
    await expect(seedMafinga()).rejects.toThrow("Run pnpm db:reset before reseeding");
    expect(columnNames(state.conditions.get("facilities"))).toEqual(
      expect.arrayContaining(["organization_id", "code", "name"]),
    );
    expect(state.conditions.has("applications")).toBe(false);
    expect(seedInfrastructure).not.toHaveBeenCalled();
  });

  it("skips a facility with the completion code and an Application even after edits", async () => {
    state.rows.set("facilities", [{ id: FACILITY_ID, code: MAFINGA_CODE }]);
    state.rows.set("applications", [{
      id: "application-1", applicationDate: new Date("2026-09-25"), fieldIdentifier: "Edited field",
    }]);
    await seedMafinga();
    expect(seedInfrastructure).not.toHaveBeenCalled();
    expect(console.log).toHaveBeenCalledWith(`Mafinga seed already present (${MAFINGA_CODE}); skipping.`);
    expect(columnNames(state.conditions.get("applications"))).toEqual(["organization_id", "facility_id"]);
    expect(columnNames(state.joinConditions.get("delivery_lines"))).toEqual(["id", "delivery_line_id", "organization_id"]);
    expect(columnNames(state.joinConditions.get("deliveries"))).toEqual(["id", "delivery_id", "organization_id"]);
  });

  it("refuses a delivery-only seed even when it has the old facility code", async () => {
    state.rows.set("facilities", [{ id: FACILITY_ID, code: MAFINGA_CODE }]);
    state.rows.set("deliveries", [{ id: "delivery-1" }]);
    await expect(seedMafinga()).rejects.toThrow("Run pnpm db:reset before reseeding");
    expect(seedInfrastructure).not.toHaveBeenCalled();
  });

  it("still skips when the facility is mapped after seeding without certification", async () => {
    state.rows.set("facilities", [{ id: FACILITY_ID, code: MAFINGA_CODE }]);
    state.rows.set("applications", [{ id: "application-1" }]);
    state.rows.set("certifier_projects", [{ id: "mapping-1" }]);
    await seedMafinga();
    expect(seedInfrastructure).not.toHaveBeenCalled();
    expect(seedCertification).not.toHaveBeenCalled();
    expect([...state.conditions.keys()]).toEqual(["facilities", "applications"]);
  });

  it("refuses a run interrupted after creating a draft but before completing the seed", async () => {
    state.rows.set("facilities", [{ id: FACILITY_ID, code: "auto-code" }]);
    state.rows.set("applications", [{ id: "application-1" }]);
    state.rows.set("certifier_projects", [{ id: "mapping-1" }]);
    state.rows.set("credit_batch_applications", [{ removalId: "removal-1" }]);
    await expect(seedMafinga()).rejects.toThrow("partial Mafinga seed");
    expect(seedInfrastructure).not.toHaveBeenCalled();
  });

  it("runs the operating chain and logs the skip reason without calling certification", async () => {
    await seedMafinga();
    expect(seedApplications).toHaveBeenCalledWith(FACILITY_ID, "delivery-1", expect.anything());
    expect(seedDistribution).toHaveBeenCalledBefore(vi.mocked(seedApplications));
    expect(seedApplications).toHaveBeenCalledBefore(vi.mocked(seedEvidence));
    expect(seedCertification).not.toHaveBeenCalled();
    expect(seedEvidence).toHaveBeenCalledBefore(vi.mocked(updateFacilityFn));
    expect(console.log).toHaveBeenLastCalledWith("Mafinga seed completed through applications (certification skipped: no registry credentials).");
  });

  it("stamps completion only after certification succeeds", async () => {
    vi.mocked(seedInfrastructure).mockResolvedValue({ ...infrastructure, certificationSkipReason: null });
    await seedMafinga();
    expect(seedEvidence).toHaveBeenCalledBefore(vi.mocked(seedCertification));
    expect(seedCertification).toHaveBeenCalledBefore(vi.mocked(updateFacilityFn));
    expect(updateFacilityFn).toHaveBeenCalledWith({ facilityId: FACILITY_ID, expectedVersion: 1, code: MAFINGA_CODE });
    expect(console.log).toHaveBeenLastCalledWith("Mafinga seed completed through draft Removal.");
  });

  it("leaves the completion code unset when certification fails", async () => {
    vi.mocked(seedInfrastructure).mockResolvedValue({ ...infrastructure, certificationSkipReason: null });
    vi.mocked(seedCertification).mockRejectedValueOnce(new Error("emissions evidence missing"));
    await expect(seedMafinga()).rejects.toThrow("emissions evidence missing");
    expect(updateFacilityFn).not.toHaveBeenCalled();
  });
});
