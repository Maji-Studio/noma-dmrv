import { VEHICLE_DECISION_ID } from "@/lib/certification/removal-template-setup-vehicles";
import { APPLICATION, CUSTOMER_LOCATION, RUN, RUN_DATES, SHIPMENT } from "./constants";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const calls = vi.hoisted(() => ({ inputs: new Map<string, unknown[]>(), sequence: [] as string[] }));

// Mock the action transport, retaining the exact production Zod boundaries.
// This verifies the dataset without connecting to a database or registry.
async function action<T>(name: string, input: unknown, schema: { parse(input: unknown): T }) {
  const data = schema.parse(input);
  calls.inputs.set(name, [...(calls.inputs.get(name) ?? []), data]);
  calls.sequence.push(name);
  return { success: true as const, data: { ...data, id: randomUUID(), version: 1 } };
}
vi.mock("@/fn/facilities", async () => {
  const s = await import("@/schemas/facilities");
  return { createFacilityFn: (x: unknown) => action("facility", x, s.createFacilitySchema), updateFacilityFn: (x: unknown) => action("facility-code", x, s.updateFacilitySchema) };
});
vi.mock("@/fn/reactors", async () => {
  const s = await import("@/schemas/reactors");
  return { createReactorFn: (x: unknown) => action("reactor", x, s.createReactorSchema) };
});
vi.mock("@/fn/suppliers", async () => {
  const s = await import("@/schemas/suppliers");
  return { createSupplierWithLocationsFn: (x: unknown) => action("supplier", x, s.createSupplierWithLocationsSchema) };
});
vi.mock("@/fn/customers", async () => {
  const s = await import("@/schemas/customers");
  return { createCustomerWithLocationsFn: async (x: unknown) => {
    const parsed = s.createCustomerWithLocationsSchema.parse(x);
    const customer = await action("customer", parsed.customer, s.createCustomerSchema);
    const location = await action("customer-location", { ...parsed.locations[0], customerId: customer.data.id }, s.createCustomerLocationSchema);
    return { success: true, data: { customer: customer.data, locations: [location.data] } };
  } };
});
vi.mock("@/fn/feedstock-types", async () => {
  const s = await import("@/schemas/feedstock-types");
  return { createFeedstockTypeFn: (x: unknown) => action("feedstock-type", x, s.createFeedstockTypeSchema), importIsometricFeedstockTypeFn: vi.fn() };
});
vi.mock("@/fn/formulations", async () => {
  const s = await import("@/schemas/formulations");
  return { createFormulationFn: async (x: unknown) => {
    const result = await action("formulation", x, s.createFormulationSchema);
    return { ...result, data: { ...result.data, ingredients: result.data.ingredients?.map(ingredient => ({ ...ingredient, id: randomUUID() })) } };
  } };
});
vi.mock("@/fn/storage-locations", async () => {
  const s = await import("@/schemas/storage-locations");
  return { createStorageLocationFn: (x: unknown) => action("bin", x, s.createStorageLocationSchema) };
});
vi.mock("@/fn/quick-add", async () => {
  const s = await import("@/schemas/quick-add");
  return { createDriverFn: (x: unknown) => action("driver", x, s.driverQuickAddSchema), createOperatorFn: (x: unknown) => action("operator", x, s.operatorQuickAddSchema), createVehicleFn: (x: unknown) => action("vehicle", x, s.vehicleQuickAddSchema) };
});
vi.mock("@/fn/feedstocks", async () => {
  const s = await import("@/schemas/feedstocks");
  return { createFeedstockFn: (x: unknown) => action("feedstock", x, s.createFeedstockSchema) };
});
vi.mock("@/fn/production-runs", async () => {
  const s = await import("@/schemas/production-runs");
  return { createProductionRunFn: (x: unknown) => action("run", x, s.createProductionRunSchema) };
});
vi.mock("@/fn/credit-batches", async () => {
  const s = await import("@/schemas/credit-batches");
  return { createCreditBatchFn: (x: unknown) => action("batch", x, s.createCreditBatchSchema) };
});
vi.mock("@/fn/samples", async () => {
  const s = await import("@/schemas/samples");
  return { createSampleFn: (x: unknown) => action("sample", x, s.createSampleSchema) };
});
vi.mock("@/fn/biochar-products", async () => {
  const s = await import("@/schemas/biochar-products");
  return { createBiocharProductFn: (x: unknown) => action("product", x, s.createBiocharProductSchema) };
});
vi.mock("@/fn/orders", async () => {
  const s = await import("@/schemas/orders");
  return { createOrderFn: (x: unknown) => action("order", x, s.createOrderSchema) };
});
vi.mock("@/fn/deliveries", async () => {
  const s = await import("@/schemas/deliveries");
  return { createDeliveryFn: (x: Record<string, unknown>) => action("delivery", { ...x, code: x.code || "DL-0001" }, s.createDeliverySchema) };
});
vi.mock("@/fn/applications", async () => {
  const { recordApplicationInput } = await import("@/schemas/application-input");
  return { createApplicationFn: (x: unknown) => action("application", x, recordApplicationInput), getApplicationDeliveryOptionsFn: vi.fn() };
});
vi.mock("@/fn/production-samples", async () => {
  const { createProductionSampleSchema } = await import("@/schemas/production-samples");
  return { createProductionSampleFn: (x: unknown) => action("production-sample", x, createProductionSampleSchema) };
});
vi.mock("@/fn/certification/removal-template-setup", async () => {
  const { applyRemovalTemplateSetupSchema } = await import("@/schemas/removal-template-setup");
  return { loadRemovalTemplateSetup: vi.fn(), applyRemovalTemplateSetup: (x: unknown) => action("apply-template", x, applyRemovalTemplateSetupSchema) };
});
vi.mock("@/fn/emission-entries", async () => {
  const { createEmissionEntrySchema } = await import("@/schemas/emission-entries");
  return { createEmissionEntryFn: (x: unknown) => action("emission-entry", x, createEmissionEntrySchema), getBatchEmissionLinesFn: vi.fn() };
});
vi.mock("@/fn/emission-line-files", async () => {
  const { attachEmissionLineFileSchema } = await import("@/schemas/emission-line-files");
  return { attachEmissionLineFileFn: async (x: unknown) => {
    await action("attach-component-file", x, attachEmissionLineFileSchema);
    return { success: true, data: { documentId: randomUUID(), storageKey: "org/test/component.pdf" } };
  } };
});
vi.mock("@/fn/certification/credit-batch-todos", () => ({ loadCreditBatchTodosFn: vi.fn() }));
vi.mock("@/fn/certification/create-removal-with-batches", async () => {
  const { createRemovalWithBatchesSchema } = await import("@/schemas/certification");
  return { createRemovalWithBatchesAction: async (x: unknown) => {
    const result = await action("draft-removal", x, createRemovalWithBatchesSchema);
    return { success: true, data: { removalId: result.data.id } };
  } };
});
vi.mock("@/fn/certification/emission-zeros", async () => {
  const { recordEmissionZerosSchema } = await import("@/schemas/emission-zeros");
  return { getRemovalEmptyLinesFn: vi.fn(), recordEmissionZerosFn: (x: unknown) => action("record-zeros", x, recordEmissionZerosSchema) };
});
vi.mock("@/fn/product-stock-preview", () => ({ previewProductStockFn: vi.fn(async (input: unknown) => {
  calls.inputs.set("product-preview", [...(calls.inputs.get("product-preview") ?? []), input]);
  return { success: true, data: [{ basisFingerprint: "live-product-basis" }] };
}) }));
vi.mock("@/fn/output-stock", () => ({ previewOutputStockFn: vi.fn(async () => ({ success: true, data: { basisFingerprint: "live-delivery-basis" } })) }));
vi.mock("@/fn/certifier-credentials", () => ({ setOrgCertifierCredentialsFn: vi.fn() }));
vi.mock("@/fn/certification/facility-mapping", () => ({ saveFacilityCertifierMapping: vi.fn(), loadFacilityCertifierMapping: vi.fn() }));
vi.mock("@/fn/certification/feedstock-types", () => ({ loadIsometricFeedstockTypes: vi.fn() }));
vi.mock("@/fn/documents", async () => {
  const s = await import("@/schemas/documents");
  return {
    requestUpload: async (input: unknown) => {
      await action("request-upload", input, s.requestUploadSchema);
      return { success: true, data: { documentId: randomUUID(), storageKey: "org/test/readings.csv" } };
    },
    confirmUpload: (input: unknown) => action("confirm-upload", input, s.confirmUploadSchema),
  };
});
vi.mock("@/lib/storage", () => ({ getStorageProvider: () => ({ name: "local-fs", putObject: vi.fn(async () => { calls.sequence.push("upload-bytes"); }) }) }));
vi.mock("@/fn/production-run-reading-imports", () => ({ importProductionRunReadingsFromDocumentFn: vi.fn(async () => {
  calls.sequence.push("import-readings");
  return { success: true, data: { insertedRows: 96 } };
}) }));

import { setOrgCertifierCredentialsFn } from "@/fn/certifier-credentials";
import { loadFacilityCertifierMapping, saveFacilityCertifierMapping } from "@/fn/certification/facility-mapping";
import { loadIsometricFeedstockTypes } from "@/fn/certification/feedstock-types";
import { importIsometricFeedstockTypeFn } from "@/fn/feedstock-types";
import { registryEnvironment, seedRegistryAndTypes } from "./registry";
import { saveMappingSchema } from "@/schemas/certification";
import { importProductionRunReadingsFromDocumentFn } from "@/fn/production-run-reading-imports";
import { seedReadings } from "./readings";
import { SeedCounts, describeSeedFailure, unwrap } from "./actions";
import { seedInfrastructure } from "./infrastructure";
import { seedProduction } from "./production";
import { seedDistribution } from "./distribution";
import { seedApplications } from "./applications";
import { seedCertification } from "./certification";
import { seedEmissions } from "./emissions";
import { seedEvidence } from "./evidence";
import { getApplicationDeliveryOptionsFn } from "@/fn/applications";
import { loadRemovalTemplateSetup } from "@/fn/certification/removal-template-setup";
import { loadCreditBatchTodosFn } from "@/fn/certification/credit-batch-todos";
import { getRemovalEmptyLinesFn } from "@/fn/certification/emission-zeros";
import { getBatchEmissionLinesFn } from "@/fn/emission-entries";
import { DATE_BEFORE_START_MESSAGE } from "@/schemas/emission-entry-form";
import { setupPlan } from "@/lib/certification/removal-template-setup-plan";
import { normalizeTemplateDefinition } from "@/lib/isometric/template-observations/normalize";
import sandboxTemplate from "../../../../tests/fixtures/isometric/sandbox-template.json";
import { buildReadingsCsv, READINGS_PER_RUN } from "./readings-csv";
import { parseReadingsCsv } from "@/lib/production-readings/readings-csv";

describe("Mafinga operator-action seed", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-09-30T20:00:00Z"));
    vi.stubEnv("ISOMETRIC_ACCESS_TOKEN", "");
    vi.stubEnv("ISOMETRIC_CLIENT_SECRET", "");
    calls.inputs.clear(); calls.sequence.length = 0;
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); vi.mocked(saveFacilityCertifierMapping).mockReset(); });

  it("validates the entire local chain and passes fresh basis fingerprints with UI mass semantics", async () => {
    const counts = new SeedCounts();
    const infra = await seedInfrastructure(counts);
    const production = await seedProduction(infra, counts);
    const delivery = await seedDistribution(infra, counts);
    const lineId = randomUUID();
    vi.mocked(getApplicationDeliveryOptionsFn).mockResolvedValueOnce({ success: true, data: [{
      facilityTimezone: null, id: lineId, deliveryId: delivery.id, status: "delivered", deliveredWetMassKg: SHIPMENT.wetMassKg, alreadyAppliedWetKg: 0,
      destinationGpsLatitude: CUSTOMER_LOCATION.gpsLatitude, destinationGpsLongitude: CUSTOMER_LOCATION.gpsLongitude,
      code: "DL-0001", deliveryDate: new Date("2026-09-22T06:00:00Z"), deliveryDay: SHIPMENT.date,
      orderCode: null, formulationName: null, productBinName: null, massDryKg: null, orderQuantityKg: SHIPMENT.wetMassKg,
      moistureContentPercent: SHIPMENT.moisturePercent, defaultSoilTemperatureC: null, facilityDefaultSoilTemperatureC: null, alreadyAppliedDryKg: 0,
    }] });
    await seedApplications(infra.facility.id, delivery.id, counts);
    await seedEvidence(production, delivery.id, infra.operator.id, counts);
    for (const [name, count] of Object.entries({ facility: 1, reactor: 1, supplier: 2, customer: 1, "customer-location": 1, "feedstock-type": 2, formulation: 1, bin: 4, feedstock: 3, run: 3, batch: 1, sample: 3, product: 2, order: 1, delivery: 1, application: 1, "production-sample": 3, "request-upload": 10, "confirm-upload": 10 })) {
      expect(calls.inputs.get(name), name).toHaveLength(count);
    }
    expect(calls.inputs.get("product-preview")?.[0]).toMatchObject({ massKg: 300 });
    expect(calls.inputs.get("product")?.[0]).toMatchObject({ massKg: 600, status: "testing", basisFingerprint: "live-product-basis", placedAt: "2026-09-15T07:00:00.000Z" });
    expect(calls.inputs.get("delivery")?.[0]).toMatchObject({ lines: [{ deliveredWetMassKg: 1000, basisFingerprint: "live-delivery-basis" }] });
    expect(calls.inputs.get("run")?.[0]).toMatchObject({ status: "complete", biocharStorageLocationId: infra.biocharBin.id, biocharMoisturePercent: RUN.biocharMoisturePercent, startTime: new Date("2026-09-08T05:00:00Z"), endTime: new Date("2026-09-08T13:00:00Z") });
    expect(calls.sequence.slice(0, calls.sequence.indexOf("delivery")).filter(name => ["request-upload", "upload-bytes", "confirm-upload", "import-readings"].includes(name))).toEqual(Array(3).fill(["request-upload", "upload-bytes", "confirm-upload", "import-readings"]).flat());
    expect(calls.sequence.filter((name) => name === "import-readings")).toHaveLength(3);
    expect(calls.sequence.slice(calls.sequence.indexOf("delivery"), calls.sequence.indexOf("production-sample") + 1)).toEqual(["delivery", "application", "production-sample"]);
    expect(getApplicationDeliveryOptionsFn).toHaveBeenCalledWith(infra.facility.id);
    expect(calls.inputs.get("application")?.[0]).toMatchObject({
      deliveryLineId: lineId, applicationDate: new Date(APPLICATION.date), appliedWetMassKg: SHIPMENT.wetMassKg,
      soilTemperatureC: APPLICATION.soilTemperatureC, gpsLatitude: CUSTOMER_LOCATION.gpsLatitude,
    });
    expect(calls.inputs.get("production-sample")?.[0]).toMatchObject({ productionRunId: production.runs[0].id, timestamp: new Date("2026-09-08T12:30:00Z") });
    expect(calls.inputs.get("request-upload")).toContainEqual(expect.objectContaining({ entityType: "delivery", entityId: delivery.id, documentType: "delivery_receipt" }));
    expect(infra.certificationSkipReason).toBe("no registry credentials");
  });

  const timeBasedEmissionLine = {
    componentId: "ch4", displayName: "Pyrolyzer CH₄ time emissions", state: "empty",
    groupKey: "direct-emissions", blueprintKey: "time_based_emissions", contract: { scope: "operating" },
    entryPolicy: "additive", filePolicy: "entryFiles", inputShape: [{ key: "time", quantityKind: "time", unit: "h" }],
  };

  function stubEmissionLines(facilityId: string, creditBatchId: string, lines: object[]) {
    vi.mocked(getBatchEmissionLinesFn).mockImplementationOnce(async (scope) => {
      expect(scope).toEqual({ facilityId, creditBatchId });
      calls.sequence.push("load-emissions");
      return { success: true, data: { status: "ready", lines } } as unknown as Awaited<ReturnType<typeof getBatchEmissionLinesFn>>;
    });
  }

  function stubCertification(facilityId: string, creditBatchId: string, zeroComponentNames = ["Sampling consumables"]) {
    const definition = normalizeTemplateDefinition(sandboxTemplate as Parameters<typeof normalizeTemplateDefinition>[0]);
    const delivery = definition.groups.find(group => group.key === "biochar-transport")!.components[0];
    const plan = setupPlan(definition, { [delivery.id]: {
      scope: "operating", entryPolicy: "additive", origin: "bootstrap", automaticSource: "delivery-transport", vehicleTypes: ["truck"],
    } }, [], ["truck"]);
    expect(plan.decisions.find(decision => decision.kind === "vehicles")?.vehicleRows)
      .toContainEqual(expect.objectContaining({ vehicleType: "truck", currentComponentId: delivery.id }));
    const template = { id: sandboxTemplate.id, name: sandboxTemplate.display_name, blockedReason: null,
      planFingerprint: "plan", semanticFingerprint: "semantic", fullFingerprint: "full", plan,
      batchesThatSwitch: [{ id: creditBatchId, code: "CB-0001" }], batchesKept: [], ready: false, toDecideCount: plan.decisions.length,
      componentCount: definition.groups.flatMap((group) => group.components).length,
    };
    vi.mocked(loadRemovalTemplateSetup).mockImplementationOnce(async () => {
      calls.sequence.push("load-template");
      return { success: true, data: {
        facility: { id: facilityId, name: "Mafinga Facility" }, tier: "1000_year", projectName: "Tanzania biochar",
        fitting: [template], notFitting: [], removalTemplateId: null, currentTemplateName: null, currentToDecideCount: 0,
        viewerCanManage: true, batchesThatSwitch: [], batchesKept: [],
        batchVersions: [{ id: creditBatchId, expectedVersion: 1, removalTemplateId: null }],
      } };
    });
    stubEmissionLines(facilityId, creditBatchId, [
      { componentId: "electricity", displayName: "Grid electricity", state: "missingEvidence", blocker: { code: "lineMissingEvidence" }, automaticFigure: { magnitude: "72", unit: "kWh" } },
      timeBasedEmissionLine,
      { ...timeBasedEmissionLine, componentId: "ch4-concentration", displayName: "Pyrolyzer CH₄ emissions", blueprintKey: "ghg_direct_emissions" },
      ...zeroComponentNames.map((displayName, index) => ({
        componentId: `extra-${index}`, displayName, state: "empty", groupKey: "pyrolysis",
        contract: { scope: "operating" }, entryPolicy: "additive",
      })),
    ]);
    return { batchId: creditBatchId, runs: RUN_DATES.map((date) => ({ id: randomUUID(), date })), samples: [] };
  }

  it("sets up the UI template, records emissions and evidence, then groups one draft and records its zeros", async () => {
    const facilityId = randomUUID();
    const batchId = randomUUID();
    const production = stubCertification(facilityId, batchId);
    vi.setSystemTime(new Date("2026-09-11T22:00:00Z")); // September 12 at Mafinga.
    vi.mocked(loadCreditBatchTodosFn).mockImplementationOnce(async () => {
      calls.sequence.push("check-todos");
      return { success: true, data: { state: "ready", blocking: [], check: [], linesToDecide: 0, removalInterrupted: false, hasSubmittedRemoval: false } };
    });
    vi.mocked(getRemovalEmptyLinesFn).mockImplementationOnce(async () => {
      calls.sequence.push("load-empty");
      return { success: true, data: { editable: true, removalVersion: 1000, batches: [{
        creditBatchId: batchId, code: "CB-0001", zeros: [], lines: [
          { componentId: "extra-0", displayName: "Sampling consumables", group: "Pyrolysis", description: null, position: 0 },
          { componentId: "ch4-concentration", displayName: "Pyrolyzer CH₄ emissions", group: "Direct emissions", description: null, position: 1 },
        ],
      }] } };
    });
    await seedCertification(facilityId, production, new SeedCounts());
    expect(calls.sequence).toEqual([
      "load-template", "apply-template", "load-emissions", "attach-component-file", "upload-bytes", "confirm-upload",
      "emission-entry", "request-upload", "upload-bytes", "confirm-upload", "check-todos", "draft-removal", "load-empty", "record-zeros",
    ]);
    expect(calls.inputs.get("apply-template")?.[0]).not.toHaveProperty(["answers", VEHICLE_DECISION_ID]);
    expect(calls.inputs.get("apply-template")?.[0]).toMatchObject({ overrides: {}, removalTemplateId: sandboxTemplate.id });
    expect(calls.inputs.get("emission-entry")?.[0]).toMatchObject({ componentId: "ch4", occurredOn: RUN_DATES.at(-1), values: [{ inputKey: "time", magnitude: "24", unit: "h" }] });
    expect(calls.inputs.get("draft-removal")).toEqual([{ facilityId, creditBatchIds: [batchId] }]);
    expect(calls.inputs.get("record-zeros")?.[0]).toMatchObject({ creditBatchId: batchId, expectedRemovalVersion: 1000, componentIds: ["extra-0", "ch4-concentration"] });
    expect(getRemovalEmptyLinesFn).toHaveBeenCalledWith({ removalId: expect.any(String) });
  });

  it("names all unknown empty manual components and stops before creating a draft or recording zeros", async () => {
    const facilityId = randomUUID();
    const production = stubCertification(facilityId, randomUUID(), ["Other reported fuel", "Unlisted travel"]);
    await expect(seedCertification(facilityId, production, new SeedCounts())).rejects.toThrow(
      "plan recorded emissions zeros: no demo zero defined for Other reported fuel, Unlisted travel.",
    );
    expect(calls.inputs.has("draft-removal")).toBe(false);
    expect(calls.inputs.has("record-zeros")).toBe(false);
  });

  it("passes no date to the action for a single entry", async () => {
    const facilityId = randomUUID();
    const batchId = randomUUID();
    stubEmissionLines(facilityId, batchId, [{ ...timeBasedEmissionLine, entryPolicy: "single" }]);
    await seedEmissions(facilityId, { batchId, runs: [{ id: randomUUID(), date: RUN_DATES[0] }], samples: [] }, new SeedCounts());
    expect(calls.inputs.get("emission-entry")?.[0]).toMatchObject({
      componentId: "ch4", occurredOn: undefined, values: [{ inputKey: "time", magnitude: "8", unit: "h" }],
    });
  });

  it("rejects an entry dated before the credit batch start through the drawer schema", async () => {
    const facilityId = randomUUID();
    const batchId = randomUUID();
    stubEmissionLines(facilityId, batchId, [timeBasedEmissionLine]);
    const production = { batchId, runs: [{ id: randomUUID(), date: "2026-08-31" }], samples: [] };
    await expect(seedEmissions(facilityId, production, new SeedCounts())).rejects.toThrow(DATE_BEFORE_START_MESSAGE);
    expect(calls.inputs.has("emission-entry")).toBe(false);
  });

  it("fails the draft step with open todo messages and no internal identifiers", async () => {
    const facilityId = randomUUID();
    const batchId = randomUUID();
    const production = stubCertification(facilityId, batchId);
    vi.mocked(loadCreditBatchTodosFn).mockResolvedValueOnce({ success: true, data: {
      state: "incomplete", blocking: [{ id: "internal-todo-key", title: "File missing", detail: "Upload the meter log", target: null }],
      check: [], linesToDecide: 0, removalInterrupted: false, hasSubmittedRemoval: false,
    } });
    await expect(seedCertification(facilityId, production, new SeedCounts())).rejects.toThrow(
      /^create draft Removal: the seeded credit batch is incomplete\.\n  - File missing\. Upload the meter log$/,
    );
    expect(calls.inputs.has("draft-removal")).toBe(false);
  });

  it("creates exactly 96 valid five-minute readings inside each eight-hour window", () => {
    const start = new Date("2026-09-08T05:00:00Z");
    const parsed = parseReadingsCsv({ csvText: buildReadingsCsv(start).toString(), runWindowStart: start, runWindowEnd: new Date("2026-09-08T13:00:00Z") });
    expect(parsed.inWindowRows).toBe(READINGS_PER_RUN);
    expect(parsed.invalidRequiredRows).toBe(0);
    expect(parsed.droppedRows).toBe(0);
    expect(parsed.readings.at(-1)?.timestamp).toEqual(new Date("2026-09-08T12:55:00Z"));
  });

  const PROJECTS = [{ id: "prj_demo", name: "Tanzania biochar" }];
  function stubCredentialedRegistry(projects = PROJECTS, isProduction = false) {
    vi.stubEnv("ISOMETRIC_ACCESS_TOKEN", "test-token");
    vi.stubEnv("ISOMETRIC_CLIENT_SECRET", "test-secret");
    vi.stubEnv("CREDENTIALS_ENCRYPTION_KEY", "test-key");
    vi.mocked(setOrgCertifierCredentialsFn).mockImplementationOnce(async () => {
      calls.sequence.push("credentials");
      return { success: true, data: { verification: { ok: true, message: "Connected" }, status: {} } } as Awaited<ReturnType<typeof setOrgCertifierCredentialsFn>>;
    });
    vi.mocked(loadFacilityCertifierMapping).mockResolvedValueOnce({ success: true, data: { availableProjects: projects, isProduction } } as Awaited<ReturnType<typeof loadFacilityCertifierMapping>>);
    vi.mocked(loadIsometricFeedstockTypes).mockResolvedValueOnce({ success: true, data: [{ id: "ftt_forest", name: "Forestry residues", supplier_reference_id: null }] });
    vi.mocked(importIsometricFeedstockTypeFn).mockImplementationOnce(async input => {
      expect(input).toEqual({ isometricFeedstockTypeId: "ftt_forest", category: "forestry" });
      calls.sequence.push("import-type");
      return { success: true, data: { id: randomUUID() } } as Awaited<ReturnType<typeof importIsometricFeedstockTypeFn>>;
    });
  }

  it("rejects a malformed registry facility ID before any write", () => {
    vi.stubEnv("ISOMETRIC_ACCESS_TOKEN", "test-token");
    vi.stubEnv("ISOMETRIC_CLIENT_SECRET", "test-secret");
    vi.stubEnv("CREDENTIALS_ENCRYPTION_KEY", "test-key");
    vi.stubEnv("ISOMETRIC_DEMO_FACILITY_ID", "prj_wrong");
    expect(() => registryEnvironment()).toThrow("fcl_");
  });

  it("stores credentials and skips the mapping when no registry facility ID is set", async () => {
    stubCredentialedRegistry();
    vi.stubEnv("ISOMETRIC_DEMO_FACILITY_ID", "");
    const result = await seedRegistryAndTypes(randomUUID(), new SeedCounts());
    expect(saveFacilityCertifierMapping).not.toHaveBeenCalled();
    expect(calls.sequence.slice(0, 2)).toEqual(["credentials", "import-type"]);
    expect(result.registryStatus).toContain("facility mapping skipped");
    expect(result.registryStatus).toContain("prj_demo");
    expect(result.certificationSkipReason).toBe("facility mapping skipped (missing ISOMETRIC_DEMO_FACILITY_ID)");
  });

  it("refuses to guess when the credentials see several projects", async () => {
    stubCredentialedRegistry([...PROJECTS, { id: "prj_other", name: "Other" }]);
    vi.stubEnv("ISOMETRIC_DEMO_PROJECT_ID", "");
    await expect(seedRegistryAndTypes(randomUUID(), new SeedCounts())).rejects.toThrow("ISOMETRIC_DEMO_PROJECT_ID");
  });

  it("saves credentials and maps the discovered project before importing the registry forestry type", async () => {
    stubCredentialedRegistry();
    vi.stubEnv("ISOMETRIC_DEMO_FACILITY_ID", "fcl_demo");
    vi.mocked(saveFacilityCertifierMapping).mockImplementationOnce(async (input) => {
      expect(saveMappingSchema.parse(input)).toMatchObject({ externalProjectId: "prj_demo", externalFacilityId: "fcl_demo" });
      calls.sequence.push("mapping");
      return { success: true, data: {} } as Awaited<ReturnType<typeof saveFacilityCertifierMapping>>;
    });
    const result = await seedRegistryAndTypes(randomUUID(), new SeedCounts());
    expect(calls.sequence.slice(0, 3)).toEqual(["credentials", "mapping", "import-type"]);
    expect(result.registryStatus).toBe("credentials stored + facility mapped to prj_demo");
    expect(result.certificationSkipReason).toBeNull();
  });

  it("refuses to map the demo facility against a production registry", async () => {
    stubCredentialedRegistry(PROJECTS, true);
    vi.stubEnv("ISOMETRIC_DEMO_FACILITY_ID", "fcl_demo");
    await expect(seedRegistryAndTypes(randomUUID(), new SeedCounts())).rejects.toThrow("production Isometric registry");
    expect(saveFacilityCertifierMapping).not.toHaveBeenCalled();
  });

  it("rejects incomplete readings imports instead of claiming success", async () => {
    vi.mocked(importProductionRunReadingsFromDocumentFn).mockResolvedValueOnce({ success: true, data: { insertedRows: 0 } } as Awaited<ReturnType<typeof importProductionRunReadingsFromDocumentFn>>);
    await expect(seedReadings(randomUUID(), new Date("2026-09-08T05:00:00Z"), new SeedCounts())).rejects.toThrow("expected 96 inserted rows, got 0");
  });

  it("summarizes an unexpected failure without leaking values or SQL", () => {
    let zodError: unknown;
    try {
      z.object({ NEXT_PUBLIC_APP_URL: z.string().url() }).parse({ NEXT_PUBLIC_APP_URL: "not-a-url" });
    } catch (error) {
      zodError = error;
    }
    const summary = describeSeedFailure(zodError);
    expect(summary).toContain("NEXT_PUBLIC_APP_URL");
    expect(summary).not.toContain("not-a-url");
    const databaseError = Object.assign(new Error("duplicate key value violates constraint"), { name: "DatabaseError", code: "23505" });
    expect(describeSeedFailure(databaseError)).toBe("DatabaseError. Check application diagnostics.");
    expect(describeSeedFailure(new Error("Registry unreachable"))).toBe("Error: Registry unreachable");
  });

  it("stops on action failure with the step and error", async () => {
    await expect(unwrap("create product", Promise.resolve({ success: false, error: "Insufficient stock" }))).rejects.toThrow("create product: Insufficient stock");
  });
});
