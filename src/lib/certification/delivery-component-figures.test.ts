import { submissionBlockerGroupFact } from "./submission-readiness";
import { vehicleRowId } from "@/lib/certification/removal-template-setup-vehicles";
import { batchHealthFixLinkFor } from "./batch-health-links";
import { storedEntryCount } from "./removal-template-setup-copy";
import { deriveBatchEmissionLines } from "./emission-lines";
import { buildCreateDatapointRequest } from "@/lib/isometric/transformers/datapoint";
import { expect, it } from "vitest";
import type { ChainOfCustodyData } from "@/data-access/chain-of-custody";
import type { TransportLegsByCategory } from "@/lib/isometric/utils/aggregation";
import { resolveLineSources, validateLineSources, type TemplateDefinition, type LineContract } from "@/lib/isometric/template-observations";
import { assignmentsFromPlan, setupPlan } from "./removal-template-setup-plan";
import { deliveryComponentFigures, deliveryComponentTrips, lookupDeliveryComponentFromFigures, lookupDeliveryComponentFromLegs } from "./delivery-component-figures";
import { deliveryRepairComponents, buildSubmissionLineageBlockers, displacedDeliveryComponent, repairComponentsFromDefinition } from "./certify-lineage-blockers";

const definition: TemplateDefinition = { groups: [{ id: "group", description: "", key: "biochar-transport", displayName: "Biochar transport", components: ["one", "two"].map(id => ({
  id, displayName: id, description: null, blueprintKey: "mass_distance_based_ci_emissions",
  inputs: [{ key: "mass_distance", type: "monitored", quantityKind: "mass_distance" }],
})) }] };
const owner: LineContract = { automaticSource: "delivery-transport", scope: "operating", origin: "reviewed", entryPolicy: "additive" };
const sources = { one: { ...owner, vehicleTypes: ["trike"] }, two: { ...owner, vehicleTypes: ["truck"] } };
const legs = [" TrIkE ", "truck", null, "van"].map((vehicleType, i) => ({
  id: String(i), vehicleType, loadMassKg: 1000, distanceKm: 2 + i,
})) as TransportLegsByCategory["biochar"];

const manual: LineContract = { ...owner, automaticSource: undefined, vehicleMappingEntry: true };
const previouslyCounted = { ...legs[1], countedComponentId: "one" };

it.each([
  { name: "unfiltered owner", stored: owner, inputLegs: [legs[0], legs[1]], tripIds: ["0", "1"], autoSource: "delivery-transport", figure: undefined },
  { name: "vehicle-filtered owner", stored: sources.one, inputLegs: legs, tripIds: ["0"], autoSource: "delivery-transport", figure: { count: 1, magnitude: "2" } },
  { name: "manual line without a previously counted trip", stored: manual, inputLegs: legs, tripIds: [], autoSource: undefined, figure: undefined },
  { name: "manual line with a previously counted trip", stored: manual, inputLegs: [legs[0], previouslyCounted], tripIds: ["1"], autoSource: "delivery-transport", figure: { count: 1, magnitude: "3" } },
  { name: "trip frozen to a component with a different vehicle filter", stored: sources.one, inputLegs: [previouslyCounted, { ...legs[0], countedComponentId: "two" }], tripIds: ["1"], autoSource: "delivery-transport", figure: { count: 1, magnitude: "3" } },
])("looks up delivery trips and figures for a $name", ({ stored, inputLegs, tripIds, autoSource, figure }) => {
  const delivery = lookupDeliveryComponentFromLegs("one", stored, inputLegs);
  expect(delivery.carriesDeliveryTrips).toBe(true);
  expect(delivery.trips.map(trip => trip.id)).toEqual(tripIds);
  expect(delivery.contract).toEqual({ ...stored, automaticSource: autoSource });
  expect(delivery.figure).toEqual(figure);

  const figures = deliveryComponentFigures({ one: stored }, inputLegs);
  const fromFigures = lookupDeliveryComponentFromFigures("one", stored, figures);
  expect(fromFigures.carriesDeliveryTrips).toBe(delivery.carriesDeliveryTrips);
  expect(fromFigures.figure).toEqual(figure);
  expect(fromFigures.contract).toEqual(delivery.contract);
});

it("reads a filtered owner's own figure before the figure its vehicle filter shares", () => {
  const own = { count: 1, magnitude: "7" };
  const shared = { count: 2, magnitude: "9" };
  const filterKey = JSON.stringify(["trike"]);
  expect(lookupDeliveryComponentFromFigures("one", sources.one, { one: own, [filterKey]: shared }).figure).toEqual(own);
  expect(lookupDeliveryComponentFromFigures("one", sources.one, { [filterKey]: shared }).figure).toEqual(shared);
  expect(lookupDeliveryComponentFromFigures("one", manual, { [filterKey]: shared }).figure).toBeUndefined();
});

it("accepts disjoint owners and legacy unfiltered ownership, and refuses overlap and stray filters", () => {
  expect(validateLineSources(definition, sources)).toEqual([]);
  expect(validateLineSources(definition, { one: owner, two: { ...owner, automaticSource: undefined } })).toEqual([]);
  for (const two of [owner, { ...owner, vehicleTypes: [" TRIKE "] }]) {
    expect(validateLineSources(definition, { ...sources, two }).map(p => p.code)).toEqual(["ambiguous", "ambiguous"]);
  }
  expect(validateLineSources(definition, { ...sources, one: { ...sources.one, automaticSource: undefined } })).toContainEqual({ code: "invalid-vehicle-filter", componentId: "one" });
});

it("offers normalized fleet rows, accepts only offered IDs and permits unassigned vehicles and components", () => {
  const proposals = resolveLineSources({ definition });
  const plan = setupPlan(definition, proposals, validateLineSources(definition, proposals), ["TRUCK", " truck ", "trike", "van"]);
  const [decision] = plan.decisions;
  expect(decision.kind).toBe("vehicles");
  expect(decision.vehicleRows?.map(row => row.vehicleType)).toEqual(["trike", "truck", "van"]);
  expect(assignmentsFromPlan(plan, { [vehicleRowId("trike")]: "one", [vehicleRowId("truck")]: "two" }, {})).toMatchObject({
    one: { vehicleTypes: ["trike"] }, two: { vehicleTypes: ["truck"] },
  });
  expect(assignmentsFromPlan(plan, { [vehicleRowId("van")]: "two" }, {}).one).toMatchObject({ entryPolicy: "additive", vehicleMappingEntry: true });
  expect(() => assignmentsFromPlan(plan, { [vehicleRowId("bus")]: "one" }, {})).toThrow();
  expect(() => assignmentsFromPlan(plan, { [vehicleRowId("truck")]: "unknown" }, {})).toThrow();
});

it("preserves reviewed and historic assignments on reapply and accepts an explicit unset", () => {
  const current = { ...sources, one: { ...sources.one, entryPolicy: "none" as const, vehicleTypes: ["cycle", "trike"] } };
  const plan = setupPlan(definition, current, [], ["trike", "truck"]);
  expect(assignmentsFromPlan(plan, {}, {})).toMatchObject({ one: { entryPolicy: "none", vehicleTypes: ["cycle", "trike"] }, two: { vehicleTypes: ["truck"] } });
  const row = plan.decisions[0].vehicleRows!.find(row => row.vehicleType === "trike")!;
  expect(assignmentsFromPlan(plan, { [row.id]: row.unsetOptionId! }, {}).one.vehicleTypes).toEqual(["cycle"]);
});

it("counts each owner's one-way trips and sends a real zero for an owner without trips", () => {
  expect(Object.values(deliveryComponentFigures(sources, legs))).toEqual([{ count: 1, magnitude: "2" }, { count: 1, magnitude: "3" }]);
  expect(Object.values(deliveryComponentFigures(sources, []))).toEqual([{ count: 0, magnitude: "0" }, { count: 0, magnitude: "0" }]);
});

it("keeps a sent trip on its recorded component after the fleet or mapping changes", () => {
  const [sent] = deliveryComponentTrips(sources, [legs[0]]);
  const retyped = { ...legs[0], vehicleType: "truck", countedComponentId: sent.componentId };
  expect(Object.values(deliveryComponentFigures(sources, [retyped]))).toEqual([{ count: 1, magnitude: "2" }, { count: 0, magnitude: "0" }]);
  const remapped = { ...sources, one: { ...owner, automaticSource: undefined, vehicleMappingEntry: true as const } };
  expect(deliveryComponentFigures(remapped, [retyped]).one).toEqual({ count: 1, magnitude: "2" });
});

it("keeps an eligible frozen owner and displaces missing or unowned components", () => {
  const components = repairComponentsFromDefinition(definition);
  expect(displacedDeliveryComponent("one", sources, components)).toBeNull();
  expect(displacedDeliveryComponent("one", sources, components.filter(component => component.id !== "one")))
    .toMatchObject({ present: false, eligible: false });
  expect(displacedDeliveryComponent("toString", {}, undefined)).toMatchObject({ present: false, eligible: false });
  const manual = { ...owner, automaticSource: undefined };
  expect(displacedDeliveryComponent("one", { one: manual }, components)).toMatchObject({ present: true, eligible: true });
  expect(displacedDeliveryComponent("one", { one: { ...manual, vehicleMappingEntry: true } }, components)).toBeNull();
});

it("links missing vehicles to the delivery and unmapped types to facility settings", () => {
  const lineages = legs.map(({ id }) => ({ delivery: { id, code: `DL-${id}`, customerLocationId: "site", proofOfDeliveryCount: 1 }, application: {} })) as ChainOfCustodyData[];
  const blocked = (mapping: typeof sources | { one: LineContract }) => buildSubmissionLineageBlockers(lineages, [], {}, [], undefined, { sources: mapping, legs, facilityId: "facility", templateId: "template" })
    .filter(blocker => blocker.kind === "deliveryVehicle");
  expect(blocked(sources).map(b => b.record.code)).toEqual(["DL-2", "DL-3"]);
  for (const blocker of blocked(sources)) {
    const link = batchHealthFixLinkFor({ key: "transport", fixTarget: blocker.fixTarget, affectedRecords: [{ ...blocker.record, missing: [blocker.detail] }] }, "facility");
    expect(link.href).toBe(blocker.record.href);
    if (blocker.fixTarget === "certificationTemplates") expect(link.label).toBe("Map vehicle types");
  }
  expect(blocked(sources)[0].record.href).toContain("mode=edit");
  expect(blocked({ one: owner }).map(b => b.record.code)).toEqual(["DL-2"]);
  expect(blocked(sources)[1]).toMatchObject({ fact: expect.stringContaining("Van"), record: { href: "/settings/removal-templates?facility=facility&setup=check&template=template" } });
  expect(blocked({ one: { ...owner, automaticSource: undefined, vehicleMappingEntry: true } })).toHaveLength(4);
});

it("checks eligible delivery legs even when compilation requires no delivery transport", () => {
  const legacy: TemplateDefinition = { groups: definition.groups.map(group => ({ ...group,
    components: group.components.map(component => ({ ...component, blueprintKey: "transport",
      inputs: [{ key: "mass", type: "monitored", quantityKind: "mass" }, { key: "distance", type: "monitored", quantityKind: "distance" }] })),
  })) };
  const manual = { scope: "operating", entryPolicy: "single", origin: "reviewed", vehicleMappingEntry: true } as const;
  const plan = setupPlan(legacy, { one: manual, two: manual }, [], ["truck"]);
  const truck = legs[1];
  const lineages = [{ delivery: { id: truck.id, code: "DL-TRUCK", customerLocationId: "site", proofOfDeliveryCount: 1 }, application: {} }] as ChainOfCustodyData[];
  const check = (answers: Record<string, string>) => {
    const assignments = assignmentsFromPlan(plan, answers, {});
    const sources = Object.fromEntries(Object.entries(assignments).map(([id, assignment]) => [id, { ...assignment, origin: "reviewed" as const }]));
    return buildSubmissionLineageBlockers(lineages, [], {}, [], new Set(), { facilityId: "f", sources, legs: [truck] });
  };
  expect(check({})).toMatchObject([{ kind: "deliveryVehicle", fact: expect.stringContaining("DL-TRUCK") }]);
  expect(check({ [vehicleRowId("truck")]: "two" })).toEqual([]);
});

it.each([
  { present: true, eligible: false, instruction: "Restore the delivery transport input on Truck transport in Isometric.", label: "Review Removal templates" },
  { present: true, eligible: true, instruction: "Map a vehicle type to Truck transport in the Removal template setup.", label: "Map vehicle types" },
  { present: false, eligible: false, instruction: "Add Truck transport back to the template in Isometric, or ask Isometric support.", label: "Review Removal templates" },
])("repairs the frozen component when present is $present", ({ present, eligible, instruction, label }) => {
  const [blocker] = buildSubmissionLineageBlockers([], [], {}, [], undefined, {
    facilityId: "f", sources: {}, legs: [{ id: "DL-1", countedComponentId: "old", vehicleType: "truck" }],
    components: present ? deliveryRepairComponents({ groups: [{ key: "biochar-transport", components: [{
      id: "old", display_name: "Truck transport", blueprint_key: "mass_distance_based_ci_emissions",
      inputs: [{ input_key: "mass_distance", quantity_kind: "mass_distance", type: eligible ? "monitored" : "fixed" }],
    }] }] } as never) : [],
    previousNames: new Map([["old", "Truck transport"]]),
  });
  expect(blocker.instruction).toBe(instruction);
  expect(blocker.fact).toBe(present ? "Delivery DL-1's trip was sent to Isometric on Truck transport."
    : "Delivery DL-1's trip was sent to Isometric on Truck transport, which the Removal template no longer has.");
  const href = eligible ? "/settings/removal-templates?facility=f&setup=check" : "/settings/removal-templates?facility=f";
  expect(blocker.record.href).toBe(href);
  expect(batchHealthFixLinkFor({ key: "transport", fixTarget: blocker.fixTarget,
    affectedRecords: [{ ...blocker.record, missing: [blocker.detail] }] }, "f")).toEqual({ label, href });
});

function componentQuantity(componentId: string, lineContract: LineContract, figures: ReturnType<typeof deliveryComponentFigures>) {
  return buildCreateDatapointRequest({
    groupKey: "biochar-transport", componentBlueprintKey: "mass_distance_based_ci_emissions",
    componentId, lineContract,
    rtcInput: { datapoint_id: null, display_name: "Distance", type: "monitored", input_key: "mass_distance", quantity_kind: "mass_distance" },
    blueprintInput: { description: "", data_shape: "SCALAR", input_key: "mass_distance", quantity_kind: "mass_distance", compatible_unit: "tonne * km" },
    agg: {
      heldSliceDryMassKg: 0, sourceProductionRunIds: [], biocharTransportMassDistanceTonneKm: 999, deliveryComponentFigures: figures,
      weightedOrganicCarbonPercent: null, weightedHToCorgRatio: null, weightedOToCorgRatio: null,
      totalBiocharDryMassKg: 0, totalFeedstockDryMassKg: 0, totalStartupDieselLitres: 0, totalGensetDieselLitres: 0,
      totalDieselLitres: 0, totalElectricityKwh: 0, feedstockTransportMassDistanceTonneKm: null, sampleTransportMassDistanceTonneKm: null,
      earliestStartTime: new Date(0), latestEndTime: new Date(0), warnings: [],
    }, projectId: "project", supplierRefId: "ref",
  }).quantity;
}

it("sums fractional contributions on a former owner in the datapoint and batch ledger", () => {
  const fractional = [50, 100].map((loadMassKg, i) => ({ ...legs[0], id: String(i), distanceKm: 1, loadMassKg, countedComponentId: "one" }));
  const current = { one: { ...owner, automaticSource: undefined, vehicleMappingEntry: true as const }, two: sources.two };
  const figures = deliveryComponentFigures(current, fractional);
  const lines = deriveBatchEmissionLines({ definition, lineSources: current, problems: [], enrichmentComplete: true,
    automaticFigures: { "delivery-transport": { magnitude: "999", unit: "km * tonne" } }, deliveryComponentFigures: figures, entries: [] });
  for (const [index, line] of lines.entries()) {
    const quantity = componentQuantity(line.componentId, [current.one, current.two][index], figures);
    expect(quantity.magnitude).toBe([0.15, 0][index]);
    expect(line.records?.figure?.magnitude).toBe(String(quantity.magnitude));
  }
});

it("keeps vehicle rows editable when only one filtered owner remains", () => {
  const group = definition.groups[0];
  const single = { groups: [{ ...group, components: [group.components[0]] }] };
  expect(setupPlan(single, { one: owner }, [], ["trike", "van"]).decisions).toEqual([]);
  const plan = setupPlan(single, { one: sources.one }, [], ["trike", "van"]);
  expect(plan.decisions[0]).toMatchObject({ kind: "vehicles", vehicleRows: [
    { vehicleType: "trike", currentComponentId: "one" }, { vehicleType: "van", currentComponentId: undefined },
  ] });
  expect(assignmentsFromPlan(plan, {}, {}).one.vehicleTypes).toEqual(["trike"]);
  expect(assignmentsFromPlan(plan, { [vehicleRowId("van")]: "one" }, {}).one.vehicleTypes).toEqual(["trike", "van"]);
});

it("counts stored decisions and manual entries while offering vehicle rows on reopen", () => {
  const manual = { ...owner, automaticSource: undefined, vehicleMappingEntry: true as const };
  const plan = setupPlan(definition, { one: sources.one, two: manual }, [], ["trike"]);
  expect(plan.decided).toHaveLength(2);
  expect(storedEntryCount(plan)).toBe(1);
});

it("reopens an unfiltered winner with all fleet rows assigned to it", () => {
  const plan = setupPlan(definition, { one: owner, two: { ...owner, automaticSource: undefined } }, [], ["truck", "trike"]);
  expect(plan.decisions[0].vehicleRows?.map(row => row.currentComponentId)).toEqual(["one", "one"]);
  expect(assignmentsFromPlan(plan, {}, {})).toMatchObject({ one: { vehicleTypes: ["trike", "truck"] }, two: { vehicleMappingEntry: true } });
});

it("shows each component's submitted tonne kilometres on its batch row", () => {
  const figures = deliveryComponentFigures(sources, legs);
  const lines = deriveBatchEmissionLines({ definition, lineSources: sources, problems: [], enrichmentComplete: true,
    automaticFigures: { "delivery-transport": { magnitude: "999", unit: "km * tonne" } }, deliveryComponentFigures: figures, entries: [] });
  for (const [index, line] of lines.entries()) {
    const quantity = componentQuantity(line.componentId, [sources.one, sources.two][index], figures);
    expect(quantity.magnitude).toBe([2, 3][index]);
    expect(line.records?.figure?.magnitude).toBe(String(quantity.magnitude));
  }
});

it("groups delivery blockers by the actual vehicle problem and counts distinct deliveries", () => {
  const legs = [null, "van", "truck"].flatMap((vehicleType, index) =>
    ["a", "b"].map(suffix => ({ id: String(index) + suffix, vehicleType, countedComponentId: vehicleType === "truck" ? "old" : undefined })));
  const blockers = buildSubmissionLineageBlockers([], [], {}, [], undefined, { facilityId: "f", sources, legs });
  for (const [cause, fact] of [
    ["missingVehicle", "2 deliveries have no vehicle."],
    ["unmappedType", "2 deliveries need a vehicle mapped to a component."],
    ["displacedTrip", "2 deliveries' trips were sent on a component the template no longer takes."],
  ]) {
    const group = blockers.filter(blocker => blocker.vehicleCause === cause);
    expect(submissionBlockerGroupFact([...group, ...group])).toBe(fact);
  }
  expect(submissionBlockerGroupFact(blockers)).toBe("6 deliveries have a delivery transport problem.");
});
