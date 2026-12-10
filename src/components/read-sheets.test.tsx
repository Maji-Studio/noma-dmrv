// @vitest-environment jsdom
vi.mock("@/hooks/use-emission-entries", () => ({ useBatchEmissionLines: () => ({ data: [], isLoading: false, error: null }) }));
import { TEST_SITE_POSITION } from "../../tests/helpers/test-org";
/**
 * Every read sheet: each read-section builder renders through the shared
 * side-sheet spine, and the section order and key fields of the families that
 * were reworked stay put. Section content that only fetches and lists
 * (documents, evidence panels, transport legs, sampling) is stubbed.
 *
 * A builder is a file ending `-read-sections.tsx` or a function returning
 * `DetailPanelSection[]`; adding one without a case here fails the coverage check.
 */
import type { ReactNode } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { stub } = vi.hoisted(() => ({ stub: (name: string) => () => name }));
vi.mock("next/link", () => ({ default: ({ children, href }: { children: ReactNode; href: string }) => <a href={href}>{children}</a> }));
vi.mock("@/hooks/use-facility-context", () => ({
  useFacilityContext: () => ({ facilities: [{ id: "facility", timezone: "UTC" }] }),
  useFacilityClock: () => ({ timeZone: "UTC", hint: "Facility time: UTC" }),
}));
vi.mock("@/hooks/use-output-stock", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/hooks/use-output-stock")>(),
  useLinkedOutputBinInventory: () => ({ data: undefined, isLoading: false, error: null }),
  useMatchingOutputBins: () => ({ data: [{ id: "bin", code: "PB-001", name: "Product bin", dryMassKg: 1500, estimatedWetMassKg: 1800 }], isLoading: false, error: null }),
  useOutputStockBalance: () => ({ data: { binName: "Mix bin", beforeDryKg: 1440, beforeEstimatedWetKg: 1800, moistureEstimate: { moisturePercent: 20 } }, isLoading: false, error: null }),
  useOutputSubBins: () => ({ data: { stockMode: "mix", subBins: [{ code: "B-001", dryMassKg: 800, solidsKg: 800, ingredients: [] }, { code: "B-002", dryMassKg: 640, solidsKg: 640, ingredients: [] }] }, isLoading: false, error: null }),
  useOutputStockHistory: () => ({ dataUpdatedAt: Date.parse("2026-09-22T12:00:00.000Z"), data: [{ id: "entry", deliveryId: "delivery", kind: "delivery", occurredAt: "2026-09-22T12:00:00.000Z", recordedAt: "2026-09-22", actorName: null, reason: "Recorded", correctsMovementId: null, wetMassKg: 100, moisturePercent: 20, dryMassKg: 80, beforeDryKg: 200, afterDryKg: 120, allocations: [{ layerId: "batch", code: "B-001", wetMassKg: null, dryMassKg: 80, runs: [{ productionRunId: "run", code: "PR-001", dryMassKg: 80 }] }] }], isLoading: false, error: null }),
}));
vi.mock("@/components/storage-locations/output-stock-history", () => ({ OutputStockHistory: ({ triggerLabel }: { triggerLabel?: string }) => <button type="button">{triggerLabel ?? "History"}</button> }));
vi.mock("@/components/storage-locations/feedstock-bin-balance", () => ({ FeedstockBinBalance: () => <button type="button">History</button> }));
// This render-only check inspects tooltip triggers; interaction has its own DOM test.
vi.mock("@/components/storage-locations/sub-bin-card", async (importOriginal) => ({ ...await importOriginal<typeof import("@/components/storage-locations/sub-bin-card")>(), DetailsTooltip: ({ trigger }: { trigger: ReactNode }) => trigger }));
vi.mock("@/components/transport-legs", () => ({ TransportLegsSummary: stub("Transport legs"), TransportRoutePreview: stub("Transport route"), TransportEvidencePanel: stub("Transport evidence") }));
vi.mock("@/components/transport-legs/transport-distance-drift", () => ({ TransportDistanceDriftNotice: stub("Distance drift") }));
vi.mock("@/components/ui/entity-detail-value", () => ({ EntityDetailValue: stub("Manure store") }));
vi.mock("@/components/feedstock-types/feedstock-type-sampling", () => ({ FeedstockTypeSampling: stub("Feedstock sampling") }));
vi.mock("@/components/production-runs/production-incident-table", () => ({ ProductionIncidentTable: stub("Incidents") }));
vi.mock("@/components/production-runs/production-sample-table", () => ({ ProductionSampleTable: stub("Samples") }));
vi.mock("@/components/production-runs/production-readings-documents", () => ({ ProductionReadingsDocuments: stub("Readings file"), isUploadedReadingsDocument: () => false }));
vi.mock("@/components/applications/application-evidence-panel", () => ({ ApplicationEvidencePanel: stub("Evidence panel") }));
vi.mock("@/components/applications/application-storage-location-sync", () => ({ ApplicationStorageLocationSync: stub("Application site") }));
vi.mock("@/components/applications/application-supporting-evidence-panel", () => ({ ApplicationSupportingEvidencePanel: stub("Supporting evidence") }));
vi.mock("@/components/samples/sample-documents-panel", () => ({ SampleDocumentsPanel: stub("Sample documents") }));
vi.mock("@/components/orders/order-location-read", () => ({ OrderLocationRead: stub("Delivery location") }));
vi.mock("@/components/credit-batches/credit-batch-removal-template", () => ({ CreditBatchRemovalTemplate: stub("Removal template") }));
vi.mock("@/components/certification/facility-certifier-summary", () => ({ FacilityCertifierSummary: stub("Registry connection") }));

import { sourceFiles } from "../../tests/helpers/source-files";
import { EntitySideSheetSections } from "@/components/ui/entity-side-sheet";
import type { DetailPanelSection } from "@/components/ui/detail-panel";
import { orderSheetSections } from "@/components/orders/order-read-sections";
import { creditBatchSheetSections } from "@/components/credit-batches/credit-batch-view";
import { productSheetSections } from "@/components/biochar-products/product-read-details";
import { applicationSheetSections } from "@/components/applications/application-read-sections";
import { customerSheetSections } from "@/components/customers/customer-read-sections";
import { deliverySheetSections } from "@/components/deliveries/delivery-read-sections";
import { facilitySheetSections } from "@/components/facilities/facility-read-sections";
import type { FacilityOutputStockGroup } from "@/data-access/facility-output-stock";
import { LOAD_FAILED } from "@/lib/copy-utils";
import { feedstockTypeSheetSections } from "@/components/feedstock-types/feedstock-type-read-sections";
import { fleetSheetSections } from "@/components/vehicles-and-crew/fleet-kinds";
import { feedstockSheetSections } from "@/components/feedstocks/feedstock-read-sections";
import { formulationSheetSections } from "@/components/formulations/formulation-read-sections";
import { productionRunSheetSections } from "@/components/production-runs/production-run-read-sections";
import { reactorSheetSections } from "@/components/reactors/reactor-read-sections";
import { sampleSheetSections } from "@/components/samples/sample-read-sections";
import { storageLocationSheetSections } from "@/components/storage-locations/storage-location-read-sections";
import { supplierSheetSections } from "@/components/suppliers/supplier-read-sections";

const FACILITIES = [{ id: "facility", timezone: "UTC" }];
const noop = () => undefined;
/** Fixtures carry only the fields each builder reads. */
const as = <T,>(value: object) => value as unknown as T;
type Arg<F extends (...args: never[]) => unknown, I extends number = 0> = Parameters<F>[I];

const location = { name: "North field", ...TEST_SITE_POSITION, country: "TZ", stateRegion: "Iringa", city: "Mafinga", address: "Plot 4", facilityDistances: [{ facilityId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", facilityName: "Test facility", distanceKm: 12, distanceSource: "manual" as const }], isDefault: true, defaultSoilTemperatureC: 22 };

const storageBin = (type: string, stockMode: string) => as<Arg<typeof storageLocationSheetSections>>({
  id: `${type}-bin`, facilityId: "facility", type, stockMode, drawOrder: "newest_first", name: `${type} bin`, capacityKg: 5000, storageMethod: "Covered heap", storageDescription: null,
  feedstockTypeName: "Maize cobs", formulationName: "Mix",
  feedstockInventory: { currentWetMassKg: 900, pendingWetMassKg: 100, pendingBatchCount: 1, estimatedDryMassKg: 700, estimatedMoisturePercent: 22, feedstockTypes: ["Maize cobs"] },
  biocharInventory: { allocatedToProductsKg: 400, productionRunCount: 3, downstreamFormulations: ["Mix"] },
  productInventory: { batchCount: 2, biocharEquivalentKg: 1440, formulationNames: ["Mix"], appliedApplicationCount: 1, appliedDryMassKg: 200, lastAppliedAt: new Date("2026-09-01") },
});

/** Every read-section builder, rendered through the shared side-sheet spine. */
const READ_SECTION_CASES: { file: string; name: string; sections: DetailPanelSection[] }[] = [
  { file: "components/orders/order-read-sections.tsx", name: "order", sections: orderSheetSections(as({
    id: "order", facilityId: "facility", formulationId: "formulation", formulationName: "Mix", customerId: "customer", customerLocationId: "location", customerName: "Customer", customerLocationName: "North field",
    orderDate: new Date("2026-09-21"), quantityKg: 2000, packaging: "loose", fulfillmentStatus: "partial", deliveryCount: 1, deliveredWetMassKg: 1200,
  })) },
  { file: "components/biochar-products/product-read-details.tsx", name: "biochar product", sections: productSheetSections(as({
    id: "product", facilityId: "facility", placedAt: "2026-09-21T12:00:00.000Z", massKg: 350, waterAddedKg: 50, moistureContentPercent: 5, sourceAllocatedDryMassKg: 200, densityKgM3: 300,
    formulation: { id: "formulation", name: "Biochar with manure" }, storageLocation: { id: "destination", name: "Product store" }, sourceBiocharStorageLocation: { id: "source", name: "Biochar store" },
    composition: { ingredients: [{ formulationIngredientId: "ingredient", feedstockTypeId: "feedstock", feedstockTypeName: "Chicken manure", feedstockTypeCategory: "manure", massKg: 100, massDryKg: 80, moistureContentPercent: 50 }] },
  }), "UTC") },
  { file: "components/credit-batches/credit-batch-view.tsx", name: "credit batch", sections: creditBatchSheetSections({
    creditBatch: as({
      id: "batch", code: "CB-26-001", facilityId: "facility", feedstockTypeName: "Maize cobs", durabilityOption: "200_year", startDate: "2026-01-01", endDate: "2026-03-31", appliedWeightTons: 12, productionRunCount: 1,
      co2eStoredPreview: { co2eStoredTonnes: 3.2, componentKey: "biochar_storage", formulaVersion: "v1", missingInputs: [], warnings: [], applicationResults: [{ fDurable: 0.85, rawFDurable: 0.9, durabilityCapped: true }] },
    }),
    productionRuns: as([{ id: "run", date: "2026-02-01", status: "completed", biocharStorageName: "Biochar store", biocharOutputKg: 1000, biocharDryMassKg: 800 }]),
    isLoadingRuns: false, runsError: null, isRetryingRuns: false, onRetryRuns: noop, isHealthLoading: false,
    failedContributorRuns: { runs: [], isLoading: false, error: null },
  }) },
  { file: "components/applications/application-read-sections.tsx", name: "application", sections: applicationSheetSections(as({
    id: "application", applicationDate: new Date("2026-09-02"), biocharAppliedTons: 5, biocharAppliedDryTons: 4, heldOutOfCredits: true,
    allocationShares: [{ applicationId: "application", deliveryId: "delivery", biocharProductId: "product", productCode: "BP-26-001", productionRunId: "run", productionRunCode: "PR-26-001", dryMassKg: 600, wetMassKg: 1200 }],
    fieldSizeHa: 1.5, fieldIdentifier: "Plot 4", cropType: "Maize", applicationMethodType: null, gpsLatitude: -8.3, gpsLongitude: 35.3,
    evidenceMethod: "location", gisBoundary: null, durabilityOption: "200_year", soilTemperatureSource: null, soilTemperatureC: 21,
  }), { delivery: { productBinName: "Product bin", formulationName: "Mix", deliveryDate: new Date("2026-09-01"), deliveryDay: "2026-09-01" }, lock: as({ data: false, isPending: false, error: null, isFetching: false, refetch: noop }), durabilityOption: "200_year" }) },
  { file: "components/customers/customer-read-sections.tsx", name: "customer", sections: customerSheetSections(as({ name: "Customer", contactEmail: null, contactPhone: "+255", cropType: "Maize", address: null }), as({ data: [location], isPending: false, isError: false, isFetching: false, refetch: noop })) },
  { file: "components/deliveries/delivery-read-sections.tsx", name: "delivery", sections: deliverySheetSections(as({
    id: "delivery", facilityId: "facility", deliveryDate: new Date("2026-09-01T10:00:00Z"), status: "delivered", orderCode: "OR-001", lines: [{ id: "line", orderId: "order", deliveredWetMassKg: 100, moistureContentPercent: 20, storageLocationId: "bin", massDryKg: 80 }], effectiveDistanceKm: 12, distanceKmOverride: 14, distanceNote: "Detour", effectiveDistanceSource: "manual",
  }), FACILITIES) },
  { file: "components/facilities/facility-read-sections.tsx", name: "facility", sections: facilitySheetSections(as({
    id: "facility", name: "Mafinga", ...TEST_SITE_POSITION, country: "TZ", timezone: "Africa/Dar_es_Salaam", location: "Mafinga", address: null,
    contactEmail: null, contactPhone: null, durabilityOption: "200_year", reactorCount: 2,
    storageSummary: { feedstockBinCount: 2, biocharBinCount: 1, productBinCount: 3 }, inventorySummary: { feedstockWetKg: 1200 },
  })) },
  { file: "components/vehicles-and-crew/fleet-kinds.tsx", name: "vehicle", sections: fleetSheetSections("vehicle", as({
    id: "vehicle", code: "VEH-26-001", name: "Feedstock truck", identifier: "T 123", vehicleType: "truck", fuelType: "Diesel", fuelConsumptionLPerKm: 0.3, modelYear: 2019,
  })) },
  { file: "components/vehicles-and-crew/fleet-kinds.tsx", name: "driver", sections: fleetSheetSections("driver", as({ id: "driver", code: "DRV-26-001", name: "Amina", licenseNumber: "L-1", contactPhone: "+255" })) },
  { file: "components/vehicles-and-crew/fleet-kinds.tsx", name: "operator", sections: fleetSheetSections("operator", as({ id: "operator", name: "Joseph", credentials: "Kiln lead", contactPhone: "+255" })) },
  { file: "components/feedstock-types/feedstock-type-read-sections.tsx", name: "feedstock type", sections: feedstockTypeSheetSections(as({
    id: "type", name: "Maize cobs", code: "FT-001", category: "agricultural", usage: "pyrolysis", archivedAt: null, isometricFeedstockTypeId: null, registryUrl: null, description: null,
  }), { facilityId: "facility", canManage: true }, true) },
  { file: "components/feedstocks/feedstock-read-sections.tsx", name: "feedstock delivery", sections: feedstockSheetSections(as({
    id: "feedstock", deliveryDate: new Date("2026-08-01"), supplierName: "Supplier", vehiclePlateNumber: "T 123", transportDistanceKm: 20, transportDistanceSource: "supplier_default",
    feedstockTypeName: "Maize cobs", massWetKg: 1000, moistureContentPercent: 20, massDryKg: 800, storageLocationCode: "FB-01", storageLocationName: "Feedstock bin", overrideJustification: null, notes: null,
  })) },
  { file: "components/formulations/formulation-read-sections.tsx", name: "formulation", sections: formulationSheetSections(as({
    id: "formulation", name: "Mix", description: null, biocharRatio: 0.6, ingredients: [{ feedstockTypeId: "manure", ratio: 0.4, feedstockType: { name: "Manure" } }],
  })) },
  { file: "components/production-runs/production-run-read-sections.tsx", name: "production run", sections: productionRunSheetSections(as({
    id: "run", facilityId: "facility", startTime: new Date("2026-09-01T08:00:00Z"), endTime: new Date("2026-09-01T16:00:00Z"), status: "complete", cancellationReason: null,
    reactorIdentifier: "R-1", operatorName: "Operator", feedstocks: [], feedstockDraws: [{ storageLocationName: "Feedstock bin", wetMassKg: 1000 }],
    totalFeedstockWetMassKg: 1000, feedstockMoisturePercent: 20, feedstockMassDryKg: 800, feedingRateKgHr: 120, residenceTimeMinutes: 30,
    biocharStorageLocationName: "Biochar bin", biocharOutputKg: 300, biocharMoisturePercent: 10, biocharDryMassKg: 270,
    dieselOperationLiters: 5, dieselGensetLiters: null, preprocessingFuelLiters: null, electricityKwh: 40,
  }), FACILITIES) },
  { file: "components/reactors/reactor-read-sections.tsx", name: "reactor", sections: reactorSheetSections(as({ identifier: "R-1", reactorType: "batch", nominalThroughputTph: 0.5 })) },
  { file: "components/samples/sample-read-sections.tsx", name: "sample (1000-year)", sections: sampleSheetSections(as({
    id: "sample", creditBatchCode: "CB-26-001", samplingTime: new Date("2026-09-01T09:00:00Z"), analysisDate: new Date("2026-09-10"), labName: "Lab", labAccreditation: null, volumeMl: 100, weightGrams: 50,
    totalCarbonPercent: 80, organicCarbonPercent: 75, inorganicCarbonPercent: 5, totalHydrogenPercent: 2, totalNitrogenPercent: 1, totalOxygenPercent: 10, totalSulfurPercent: 0.1,
    ashContentPercent: 8, moistureContentPercent: 5, bulkDensityKgPerM3: 300, ph: 9, saltContentGPerKg: 1, durabilityOption: "1000_year", hToCOrgRatio: 0.3, oToCOrgRatio: 0.1,
    randomReflectanceR0Percent: 2.5, sReflectanceFraction: 0.9, r0MeasurementCount: 500, r0AnalysisDate: new Date("2026-09-11"), reactiveCarbonPercent: 10, residualCarbonPercent: 70, tgaAnalysisDate: new Date("2026-09-12"),
    nutrientClaimEnabled: true, phosphorusPercent: 1, potassiumPercent: 1, magnesiumPercent: 1, calciumPercent: 1, ironPercent: 1,
  })) },
  { file: "components/storage-locations/storage-location-read-sections.tsx", name: "storage bin (feedstock)", sections: storageLocationSheetSections(storageBin("feedstock_bin", "fifo"), noop) },
  { file: "components/storage-locations/storage-location-read-sections.tsx", name: "storage bin (mix product)", sections: storageLocationSheetSections(storageBin("product_bin", "mix"), noop) },
  { file: "components/suppliers/supplier-read-sections.tsx", name: "supplier", sections: supplierSheetSections(
    as({ name: "Supplier", contactName: null, contactEmail: null, contactPhone: null, location: "Mafinga", sourceRegion: "Iringa", address: null }),
    as({ data: [location], isPending: false, isError: false, isFetching: false, refetch: noop }),
  ) },
];

afterEach(cleanup);

describe("read sheets", () => {
  const facilityWithStock = (stock?: Parameters<typeof facilitySheetSections>[1]) => facilitySheetSections(as({
    id: "facility", timezone: "UTC", durabilityOption: "200_year", reactorCount: 0,
    storageSummary: { feedstockBinCount: 0, biocharBinCount: 0, productBinCount: 0 },
    inventorySummary: { feedstockWetKg: 1200 },
  }), stock).find(section => section.title === "Inventory snapshot")!;
  const settled = (biochar: FacilityOutputStockGroup | null, product: FacilityOutputStockGroup | null) => ({ data: { biochar, product, uncarbonized: { wetKg: 0, dryBiocharKg: 0 } }, isPending: false, isError: false });

  const wetHint = (scope: string) => `Estimated wet mass at each batch's moisture. Sum of this facility's ${scope}, archived bins included.`;
  const dryHint = (scope: string) => `A bin here has no wet estimate, so this is the dry biochar sum of this facility's ${scope}, archived bins included.`;
  const emptyHint = undefined;
  it.each([
    { name: "wet mass with a dry line", biochar: { wetKg: 800, dryBiocharKg: 640 }, product: { wetKg: 400, dryBiocharKg: 200 }, figures: ["800 kg wet mass", "400 kg wet mass"], dry: ["640 kg", "200 kg"], hints: [wetHint("biochar bins without the Uncarbonized tag"), wetHint("product bins")] },
    { name: "known dry biochar as the headline", biochar: { wetKg: null, dryBiocharKg: 640 }, product: { wetKg: null, dryBiocharKg: 200 }, figures: ["640 kg dry biochar", "200 kg dry biochar"], dry: [undefined, undefined], hints: [dryHint("biochar bins without the Uncarbonized tag"), dryHint("product bins")] },
    { name: "large masses, still in kg", biochar: { wetKg: 2500, dryBiocharKg: 2000 }, product: { wetKg: null, dryBiocharKg: 1200 }, figures: ["2,500 kg wet mass", "1,200 kg dry biochar"], dry: ["2,000 kg", undefined], hints: [wetHint("biochar bins without the Uncarbonized tag"), dryHint("product bins")] },
    { name: "empty groups", biochar: { wetKg: 0, dryBiocharKg: 0 }, product: { wetKg: 0, dryBiocharKg: 0 }, figures: ["Empty", "Empty"], dry: [undefined, undefined], hints: [emptyHint, emptyHint] },
    { name: "a wet estimate that rounds to zero", biochar: { wetKg: 800, dryBiocharKg: 640 }, product: { wetKg: 0.4, dryBiocharKg: 0.2 }, figures: ["800 kg wet mass", "Empty"], dry: ["640 kg", undefined], hints: [wetHint("biochar bins without the Uncarbonized tag"), emptyHint] },
  ])("shows the facility inventory with $name", ({ biochar, product, figures, dry, hints }) => {
    const snapshot = facilityWithStock(settled(biochar, product));
    expect(snapshot.fields.map(field => [field.label, field.value])).toEqual([
      ["Feedstock in bins", "1,200 kg wet mass"], ["Biochar in bins", figures[0]], ["Products in bins", figures[1]],
    ]);
    expect(snapshot.fields.slice(1).map(field => field.secondary?.value)).toEqual(dry);
    expect(snapshot.fields.slice(1).map(field => field.hint)).toEqual(hints);
    const { container } = render(<EntitySideSheetSections sections={[snapshot]} />);
    expect(container.textContent).toContain(figures[0]);
    expect(container.textContent).not.toContain("Not recorded");
    expect(container.textContent).not.toMatch(/[\u2013\u2014]/);
  });

  it.each([
    { feedstockWetKg: 0, figure: "Empty" },
    { feedstockWetKg: 0.04, figure: "Empty" },
    { feedstockWetKg: 4, figure: "4 kg wet mass" },
  ])("reads the facility feedstock $feedstockWetKg kg as $figure", ({ feedstockWetKg, figure }) => {
    const sections = facilitySheetSections(as({ id: "facility", timezone: "UTC", durabilityOption: "200_year", reactorCount: 0,
      storageSummary: { feedstockBinCount: 0, biocharBinCount: 0, productBinCount: 0 }, inventorySummary: { feedstockWetKg } }), settled(null, null));
    expect(sections.find(section => section.title === "Inventory snapshot")!.fields[0]!.value).toBe(figure);
  });

  it("leaves out a settled group with no derivable figure and keeps the other", () => {
    const snapshot = facilityWithStock(settled(null, { wetKg: 400, dryBiocharKg: 200 }));
    expect(snapshot.fields.map(field => field.label)).toEqual(["Feedstock in bins", "Products in bins"]);
  });

  it("shows the skeleton while the first read is pending, not a token", () => {
    const snapshot = facilityWithStock({ isPending: true, isError: false });
    expect(snapshot.fields.slice(1)).toMatchObject([{ label: "Biochar in bins", value: null, pending: true }, { label: "Products in bins", value: null, pending: true }]);
    const { container } = render(<EntitySideSheetSections sections={[snapshot]} />);
    expect(container.textContent).not.toContain("Not recorded");
  });

  it("says the stock could not load when the first read fails", () => {
    const snapshot = facilityWithStock({ isPending: false, isError: true });
    expect(snapshot.fields.slice(1).map(field => field.value)).toEqual([LOAD_FAILED, LOAD_FAILED]);
    expect(snapshot.fields.slice(1).every(field => !field.pending)).toBe(true);
  });

  it("keeps the last figures when a refetch fails", () => {
    const snapshot = facilityWithStock({ ...settled({ wetKg: 800, dryBiocharKg: 640 }, { wetKg: 400, dryBiocharKg: 200 }), isError: true });
    expect(snapshot.fields[1].value).toBe("800 kg wet mass");
  });

  it.each([
    { name: "formulation", keys: ["name", "Blend composition by volume", "description"], first: "Formulation name", last: "Description" },
    { name: "reactor", keys: ["identifier", "Reactor configuration"], first: "Identifier", last: "Nominal throughput (tph)" },
    { name: "credit batch", keys: ["Certification progress", "Removal template", "Batch definition", "Production runs", "emissions", "notes"], first: "Feedstock type", last: "Notes" },
  ])("keeps $name read groups and field order without generic headings", ({ name, keys, first, last }) => {
    const { sections } = READ_SECTION_CASES.find(entry => entry.name === name)!;
    expect(sections.map(section => section.id ?? section.title)).toEqual(keys);
    const labels = sections.flatMap(section => section.fields.map(field => field.label));
    expect(labels[0]).toBe(first);
    expect(labels.at(-1)).toBe(last);
    expect(sections.some(section => section.title === undefined)).toBe(true);
    const { container } = render(<EntitySideSheetSections sections={sections} />);
    expect(container.textContent).not.toContain("Required information");
    expect(container.textContent).not.toContain("Additional information");
  });

  it("shows the saved default only on split output bin read views", () => {
    for (const [type, mode] of [["biochar_bin", "split"], ["product_bin", "split"], ["product_bin", "mix"], ["feedstock_bin", "split"]]) {
      const sections = storageLocationSheetSections(storageBin(type, mode), noop);
      const order = sections.flatMap(section => section.fields ?? []).find(field => field.label === "Default draw order");
      if (type !== "feedstock_bin" && mode === "split") expect(order?.value).toBe("Newest first");
      else expect(order).toBeUndefined();
    }
  });

  it("shows a feedstock bin's draw method and order in the operator's words", () => {
    const cases = [["mix", "oldest_first", "Mass weighted", undefined], ["split", "oldest_first", "In order", "Oldest first"], ["split", "newest_first", "In order", "Newest first"]] as const;
    for (const [mode, order, label, orderLabel] of cases) {
      const bin = { ...storageBin("feedstock_bin", mode), drawOrder: order };
      const fields = storageLocationSheetSections(bin, noop).flatMap(section => section.fields ?? []);
      expect(fields.find(field => field.label === "Draw method")?.value).toBe(label);
      expect(fields.find(field => field.label === "Draw order")?.value).toBe(orderLabel);
      expect(fields.find(field => field.label === "Stock mode")).toBeUndefined();
    }
  });

  it("covers every read-section builder", () => {
    const builders = sourceFiles()
      .filter(file => /\):\s*DetailPanelSection\[\]/.test(file.text) || file.path.endsWith("-read-sections.tsx"))
      .map(file => file.path);
    expect(builders.sort()).toEqual([...new Set(READ_SECTION_CASES.map(entry => entry.file))].sort());
  });

  it.each(READ_SECTION_CASES)("$name renders its sections and fields", ({ sections }) => {
    const { container } = render(<EntitySideSheetSections numbered sections={sections} />);
    expect(container.textContent).not.toBe("");
    for (const section of sections) {
      if (section.title) expect(container.textContent).toContain(section.title);
      for (const field of section.fields) expect(container.textContent).toContain(field.label);
    }
  });
});
