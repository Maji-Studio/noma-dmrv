import { beforeEach, describe, expect, it, vi } from "vitest";
import { MAFINGA_CODE } from "./constants";

const state = vi.hoisted(() => ({
  rows: new Map<string, Array<Record<string, unknown>>>(),
  conditions: new Map<string, unknown>(),
}));

vi.mock("@/db", async () => {
  const { getTableName } = await import("drizzle-orm");
  return { db: {
    select: () => ({
      from: (table: Parameters<typeof getTableName>[0]) => {
        const name = getTableName(table);
        const query = {
          innerJoin: () => query,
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
    vi.clearAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(seedInfrastructure).mockResolvedValue(infrastructure);
  });

  it("matches the seeded facility by code or by name", async () => {
    state.rows.set("facilities", [{ id: FACILITY_ID }]);
    await expect(seedMafinga()).rejects.toThrow("partial Mafinga seed");
    expect(columnNames(state.conditions.get("facilities"))).toEqual(
      expect.arrayContaining(["organization_id", "code", "name"]),
    );
  });

  it("skips an applications-only completion when the facility was never mapped", async () => {
    state.rows.set("facilities", [{ id: FACILITY_ID, code: MAFINGA_CODE }]);
    state.rows.set("applications", [{ id: "application-1" }]);
    await seedMafinga();
    expect(seedInfrastructure).not.toHaveBeenCalled();
    expect(columnNames(state.conditions.get("applications"))).toEqual(
      expect.arrayContaining(["organization_id", "facility_id", "application_date", "field_identifier"]),
    );
  });

  it("refuses a delivery-only seed even when it has the old facility code", async () => {
    state.rows.set("facilities", [{ id: FACILITY_ID, code: MAFINGA_CODE }]);
    state.rows.set("deliveries", [{ id: "delivery-1" }]);
    await expect(seedMafinga()).rejects.toThrow("partial Mafinga seed");
    expect(seedInfrastructure).not.toHaveBeenCalled();
  });

  it("requires the application to belong to a Removal when certification was enabled", async () => {
    state.rows.set("facilities", [{ id: FACILITY_ID, code: MAFINGA_CODE }]);
    state.rows.set("applications", [{ id: "application-1" }]);
    state.rows.set("certifier_projects", [{ id: "mapping-1" }]);
    await expect(seedMafinga()).rejects.toThrow("partial Mafinga seed");

    state.rows.set("credit_batch_applications", [{ removalId: "removal-1" }]);
    await seedMafinga();
    expect(seedInfrastructure).not.toHaveBeenCalled();
    expect(columnNames(state.conditions.get("credit_batch_applications"))).toEqual(
      expect.arrayContaining(["organization_id", "application_id", "removal_id"]),
    );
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
