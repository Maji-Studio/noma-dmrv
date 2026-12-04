import { describe, expect, it } from "vitest";
import {
  buildRemovalSourceDescription,
  buildRemovalSourceBindingPlan,
  classifyRemovalSourceCandidate,
  sourceIdsForDatapointTarget,
  removalEvidenceRoleLabelsForTarget,
  listOptionalRemovalEvidenceTargets,
  SOURCE_BINDING_MAPPING_REVISION,
} from "./removal-source-bindings";
import {
  APPLICATION_BOUNDARY_LOGBOOK_EVIDENCE_TYPES,
  APPLICATION_BOUNDARY_LOGBOOK_UNCONDITIONAL_DOCUMENT_TYPES,
} from "./application-evidence";

const application = {
  entityType: "application",
  entityId: "application-1",
  entityLabel: "Application APP-001",
} as const;

const delivery = {
  entityType: "delivery",
  entityId: "delivery-1",
  entityLabel: "Delivery DEL-001",
} as const;

describe("classifyRemovalSourceCandidate", () => {
  it.each(APPLICATION_BOUNDARY_LOGBOOK_EVIDENCE_TYPES)(
    "maps an application %s logbook subtype to sequestration product_mass",
    (logbookEvidenceType) => {
      expect(
        classifyRemovalSourceCandidate({
          documentType: "pdf",
          metadata: { logbookEvidenceType },
          lineage: application,
        }),
      ).toEqual({
        nomaRole: "inventory",
        nomaRoleLabel: "Inventory",
        lineage: application,
        intendedTarget: {
          kind: "sequestration",
          groupKey: "co2-stored",
          inputKey: "product_mass",
        },
        additionalIntendedTargets: [
          {
            kind: "ordinary",
            groupKey: "miscellaneous",
            componentBlueprintKey: "mass_based_ci_emissions",
            componentDisplayName: "Safety margin",
            inputKey: "mass",
            optionalInTemplate: true,
          },
        ],
        mappingRevision: SOURCE_BINDING_MAPPING_REVISION,
      });
    },
  );

  it.each(APPLICATION_BOUNDARY_LOGBOOK_UNCONDITIONAL_DOCUMENT_TYPES)(
    "maps an application %s document to sequestration product_mass",
    (documentType) => {
      expect(
        classifyRemovalSourceCandidate({
          documentType,
          metadata: {},
          lineage: application,
        }),
      ).toMatchObject({
        nomaRole: "inventory",
        intendedTarget: {
          kind: "sequestration",
          groupKey: "co2-stored",
          inputKey: "product_mass",
        },
      });
    },
  );

  it("does not map a generic application PDF without a logbook subtype", () => {
    expect(
      classifyRemovalSourceCandidate({
        documentType: "pdf",
        metadata: {},
        lineage: application,
      }),
    ).toBeNull();
  });

  it("keeps GIS boundary evidence separate from product-mass Sources", () => {
    expect(
      classifyRemovalSourceCandidate({
        documentType: "gis_boundary",
        metadata: { logbookEvidenceType: "inventory" },
        lineage: application,
      }),
    ).toBeNull();
  });

  it.each([
    {
      lineage: {
        entityType: "feedstock",
        entityId: "feedstock-1",
        entityLabel: "Feedstock FS-001",
      },
      expectedRole: "feedstock_bill_of_lading",
      expectedGroup: "biomass-feedstock-transport",
    },
    {
      lineage: {
        entityType: "delivery",
        entityId: "delivery-1",
        entityLabel: "Delivery DEL-001",
      },
      expectedRole: "delivery_bill_of_lading",
      expectedGroup: "biochar-transport",
    },
  ] as const)(
    "maps $expectedRole to its mass_distance target",
    ({ lineage, expectedRole, expectedGroup }) => {
      const binding = classifyRemovalSourceCandidate({
        documentType: "bill_of_lading",
        metadata: {},
        lineage,
      });

      expect(binding).toMatchObject({
        nomaRole: expectedRole,
        intendedTarget: {
          kind: "ordinary",
          groupKey: expectedGroup,
          componentBlueprintKey: "mass_distance_based_ci_emissions",
          inputKey: "mass_distance",
        },
      });
    },
  );

  it("does not bind a delivery receipt to a registry Source target", () => {
    expect(
      classifyRemovalSourceCandidate({
        documentType: "delivery_receipt",
        metadata: {},
        lineage: delivery,
      }),
    ).toBeNull();
  });

  it("does not bind a delivery photo to a registry Source target", () => {
    expect(
      classifyRemovalSourceCandidate({
        documentType: "photo",
        metadata: {},
        lineage: delivery,
      }),
    ).toBeNull();
  });

  it("does not bind a delivery receipt outside delivery lineage", () => {
    expect(
      classifyRemovalSourceCandidate({
        documentType: "delivery_receipt",
        metadata: {},
        lineage: application,
      }),
    ).toBeNull();
  });

  it("keeps the delivery bill of lading transport-only", () => {
    const binding = classifyRemovalSourceCandidate({
      documentType: "bill_of_lading",
      metadata: {},
      lineage: delivery,
    });
    expect(binding).toMatchObject({
      nomaRole: "delivery_bill_of_lading",
      intendedTarget: {
        kind: "ordinary",
        groupKey: "biochar-transport",
        inputKey: "mass_distance",
      },
    });
    expect(binding?.additionalIntendedTargets).toBeUndefined();
  });

  it("does not reinterpret a provider file type as the Inventory Noma role", () => {
    expect(
      classifyRemovalSourceCandidate({
        documentType: "bill_of_lading",
        metadata: {},
        lineage: application,
      }),
    ).toBeNull();
  });

  it("excludes production-run readings telemetry from Removal evidence", () => {
    expect(
      classifyRemovalSourceCandidate({
        documentType: "sensor_data",
        metadata: {},
        lineage: {
          entityType: "production_run",
          entityId: "run-1",
          entityLabel: "Production run PR-001",
        },
      }),
    ).toBeNull();
  });

  it("maps a Sample lab report to paired carbon inputs", () => {
    expect(
      classifyRemovalSourceCandidate({
        documentType: "lab_report",
        metadata: {},
        lineage: {
          entityType: "sample",
          entityId: "sample-1",
          entityLabel: "Sample SMP-001",
        },
      }),
    ).toMatchObject({
      nomaRole: "lab_report",
      intendedTarget: { inputKey: "total_carbon_contents" },
      additionalIntendedTargets: [
        expect.objectContaining({ inputKey: "inorganic_carbon_contents" }),
      ],
    });
  });
});

describe("buildRemovalSourceDescription", () => {
  it("includes the canonical Noma role and lineage", () => {
    const binding = classifyRemovalSourceCandidate({
      documentType: "pdf",
      metadata: { logbookEvidenceType: "inventory" },
      lineage: application,
    });

    expect(binding).not.toBeNull();
    expect(buildRemovalSourceDescription(binding!)).toBe(
      "Noma role: Inventory. Lineage: Application APP-001.",
    );
    expect(buildRemovalSourceDescription(null, "Application APP-001")).toBe(
      "Supporting evidence for Application APP-001.",
    );
  });
});

describe("buildRemovalSourceBindingPlan", () => {
  const template = {
    groups: [
      {
        key: "co2-stored",
        components: [
          {
            id: "component-sequestration",
            blueprint_key: "carbon_rich_substance_sequestration",
            inputs: [{ input_key: "product_mass" }],
          },
        ],
      },
      {
        key: "biomass-feedstock-transport",
        components: [
          {
            id: "component-feedstock-transport",
            blueprint_key: "mass_distance_based_ci_emissions",
            inputs: [{ input_key: "mass_distance" }],
          },
        ],
      },
      {
        key: "biochar-transport",
        components: [
          {
            id: "component-biochar-transport",
            blueprint_key: "mass_distance_based_ci_emissions",
            inputs: [{ input_key: "mass_distance" }],
          },
        ],
      },
      {
        key: "pyrolysis",
        components: [
          {
            id: "component-unrelated",
            blueprint_key: "grid_electricity_use",
            inputs: [{ input_key: "electricity_use" }],
          },
        ],
      },
    ],
  };

  const classified = [
    {
      documentId: "document-inventory",
      sourceId: "source-inventory",
      binding: classifyRemovalSourceCandidate({
        documentType: "pdf",
        metadata: { logbookEvidenceType: "inventory" },
        lineage: application,
      })!,
    },
    {
      documentId: "document-feedstock",
      sourceId: "source-feedstock",
      binding: classifyRemovalSourceCandidate({
        documentType: "bill_of_lading",
        metadata: {},
        lineage: {
          entityType: "feedstock",
          entityId: "feedstock-1",
          entityLabel: "Feedstock FS-001",
        },
      })!,
    },
    {
      documentId: "document-delivery",
      sourceId: "source-delivery",
      binding: classifyRemovalSourceCandidate({
        documentType: "bill_of_lading",
        metadata: {},
        lineage: {
          entityType: "delivery",
          entityId: "delivery-1",
          entityLabel: "Delivery DEL-001",
        },
      })!,
    },
  ];
  const applicationIdsByCreditBatchId = new Map([
    ["credit-batch-1", ["application-1"]],
  ]);
  const deliveryIdsByCreditBatchId = new Map([
    ["credit-batch-1", ["delivery-1"]],
  ]);

  it("keeps automatic-only plans byte-identical at a fixed mapping revision", () => {
    // Golden pre-entry plan. A vocabulary revision change is intentional and
    // independent of role classification, target resolution and ordering.
    const candidates = classified.map((candidate) => ({ ...candidate,
      binding: { ...candidate.binding, mappingRevision: "legacy-revision" } }));
    const plan = buildRemovalSourceBindingPlan({ candidates, template: template as never,
      applicationIdsByCreditBatchId, deliveryIdsByCreditBatchId });
    expect(JSON.stringify(plan)).toBe(JSON.stringify([
      { documentId: "document-delivery", sourceId: "source-delivery", nomaRole: "delivery_bill_of_lading",
        lineage: { entityType: "delivery", entityId: "delivery-1", entityLabel: "Delivery DEL-001" },
        intendedTarget: { kind: "ordinary", groupKey: "biochar-transport", componentId: "component-biochar-transport",
          componentBlueprintKey: "mass_distance_based_ci_emissions", inputKey: "mass_distance", creditBatchIds: [] }, mappingRevision: "legacy-revision" },
      { documentId: "document-feedstock", sourceId: "source-feedstock", nomaRole: "feedstock_bill_of_lading",
        lineage: { entityType: "feedstock", entityId: "feedstock-1", entityLabel: "Feedstock FS-001" },
        intendedTarget: { kind: "ordinary", groupKey: "biomass-feedstock-transport", componentId: "component-feedstock-transport",
          componentBlueprintKey: "mass_distance_based_ci_emissions", inputKey: "mass_distance", creditBatchIds: [] }, mappingRevision: "legacy-revision" },
      { documentId: "document-inventory", sourceId: "source-inventory", nomaRole: "inventory", lineage: application,
        intendedTarget: { kind: "sequestration", groupKey: "co2-stored", componentId: "component-sequestration",
          componentBlueprintKey: "carbon_rich_substance_sequestration", inputKey: "product_mass", creditBatchIds: ["credit-batch-1"] }, mappingRevision: "legacy-revision" },
    ]));
  });

  it("persists source identity, Noma role, lineage, target, and revision", () => {
    const plan = buildRemovalSourceBindingPlan({
      candidates: classified,
      template: template as never,
      applicationIdsByCreditBatchId,
      deliveryIdsByCreditBatchId,
    });

    expect(plan).toContainEqual({
      documentId: "document-inventory",
      sourceId: "source-inventory",
      nomaRole: "inventory",
      lineage: application,
      intendedTarget: {
        kind: "sequestration",
        groupKey: "co2-stored",
        componentId: "component-sequestration",
        componentBlueprintKey: "carbon_rich_substance_sequestration",
        inputKey: "product_mass",
        creditBatchIds: ["credit-batch-1"],
      },
      mappingRevision: SOURCE_BINDING_MAPPING_REVISION,
    });
  });

  it("binds the Inventory Source to the optional Safety margin mass input", () => {
    const templateWithSafetyMargin = {
      ...template,
      groups: [
        ...template.groups,
        {
          key: "miscellaneous",
          components: [
            {
              id: "component-safety-margin",
              blueprint_key: "mass_based_ci_emissions",
              display_name: "Renamed reserve mass",
              inputs: [{ input_key: "mass" }],
            },
          ],
        },
      ],
    };
    const plan = buildRemovalSourceBindingPlan({
      candidates: [classified[0]],
      template: templateWithSafetyMargin as never,
      lineSources: { "component-safety-margin": { scope: "operating", automaticSource: "safety-margin", entryPolicy: "none", origin: "reviewed" } },
      applicationIdsByCreditBatchId,
    });

    expect(plan).toContainEqual({
      documentId: "document-inventory",
      sourceId: "source-inventory",
      nomaRole: "inventory",
      lineage: application,
      intendedTarget: {
        kind: "ordinary",
        groupKey: "miscellaneous",
        componentId: "component-safety-margin",
        componentBlueprintKey: "mass_based_ci_emissions",
        inputKey: "mass",
        creditBatchIds: [],
      },
      mappingRevision: SOURCE_BINDING_MAPPING_REVISION,
    });
  });

  it("skips the optional Safety margin target when miscellaneous is empty", () => {
    const templateWithEmptyMiscellaneous = {
      ...template,
      groups: [
        ...template.groups,
        { key: "miscellaneous", components: [] },
      ],
    };

    expect(
      buildRemovalSourceBindingPlan({
        candidates: [classified[0]],
        template: templateWithEmptyMiscellaneous as never,
        applicationIdsByCreditBatchId,
      }),
    ).toHaveLength(1);
  });

  it("does not bind Inventory to a renamed singleton sandbox component", () => {
    const templateWithRenamedMargin = {
      ...template,
      groups: [
        ...template.groups,
        {
          key: "miscellaneous",
          components: [
            {
              id: "component-renamed-margin",
              blueprint_key: "mass_based_ci_emissions",
              display_name: "Renamed margin",
              inputs: [{ input_key: "mass" }],
            },
          ],
        },
      ],
    };

    const plan = buildRemovalSourceBindingPlan({
      candidates: [classified[0]],
      template: templateWithRenamedMargin as never,
      applicationIdsByCreditBatchId,
    });

    expect(plan).toHaveLength(1);
    expect(
      plan.some(
        (entry) =>
          entry.intendedTarget.componentId === "component-renamed-margin",
      ),
    ).toBe(false);
  });

  it("fails closed when more than one miscellaneous mass component matches", () => {
    const ambiguousTemplate = {
      ...template,
      groups: [
        ...template.groups,
        {
          key: "miscellaneous",
          components: [
            {
              id: "component-safety-margin-1",
              blueprint_key: "mass_based_ci_emissions",
              display_name: "Safety margin",
              inputs: [{ input_key: "mass" }],
            },
            {
              id: "component-safety-margin-2",
              blueprint_key: "mass_based_ci_emissions",
              display_name: " safety MARGIN ",
              inputs: [{ input_key: "mass" }],
            },
          ],
        },
      ],
    };

    expect(() =>
      buildRemovalSourceBindingPlan({
        candidates: [classified[0]],
        template: ambiguousTemplate as never,
        lineSources: {
          "component-safety-margin-1": { scope: "operating", automaticSource: "safety-margin", entryPolicy: "none", origin: "reviewed" },
          "component-safety-margin-2": { scope: "operating", automaticSource: "safety-margin", entryPolicy: "none", origin: "reviewed" },
        },
        applicationIdsByCreditBatchId,
      }),
    ).toThrow(/expected exactly one/i);
  });

  it("binds the delivery bill of lading to transport only", () => {
    const plan = buildRemovalSourceBindingPlan({
      candidates: [classified[2]],
      template: template as never,
      applicationIdsByCreditBatchId,
      deliveryIdsByCreditBatchId,
    });

    expect(plan.map((entry) => entry.intendedTarget)).toEqual([
      expect.objectContaining({
        groupKey: "biochar-transport",
        inputKey: "mass_distance",
        creditBatchIds: [],
      }),
    ]);
  });

  it("gives ordinary datapoints only their targeted Source IDs", () => {
    const plan = buildRemovalSourceBindingPlan({
      candidates: classified,
      template: template as never,
      applicationIdsByCreditBatchId,
      deliveryIdsByCreditBatchId,
    });

    expect(
      sourceIdsForDatapointTarget(plan, {
        componentId: "component-feedstock-transport",
        inputKey: "mass_distance",
      }),
    ).toEqual(["source-feedstock"]);
    expect(
      sourceIdsForDatapointTarget(plan, {
        componentId: "component-biochar-transport",
        inputKey: "mass_distance",
      }),
    ).toEqual(["source-delivery"]);
    expect(
      sourceIdsForDatapointTarget(plan, {
        componentId: "component-unrelated",
        inputKey: "electricity_use",
      }),
    ).toEqual([]);
  });

  it("fails closed when Inventory lineage does not resolve to a credit batch", () => {
    expect(() =>
      buildRemovalSourceBindingPlan({
        candidates: [classified[0]],
        template: template as never,
        applicationIdsByCreditBatchId: new Map([
          ["credit-batch-1", ["another-application"]],
        ]),
      }),
    ).toThrow(/does not resolve to a Removal credit batch/i);
  });

  it.each([1, 2])("skips retired sample shipping evidence with %i manual lines", (count) => {
    const binding = classifyRemovalSourceCandidate({
      documentType: "pdf", removalId: "removal-1",
      metadata: { kind: "transport_evidence_ledger", removalId: "removal-1" },
      lineage: { entityType: "credit_batch", entityId: "credit-batch-1", entityLabel: "Credit batch" },
    })!;
    const components = Array.from({ length: count }, (_, index) => ({
      id: `sample-${index}`, blueprint_key: "mass_distance_based_ci_emissions",
      inputs: [{ input_key: "mass_distance" }],
    }));
    const manual = { scope: "operating", entryPolicy: "additive", origin: "reviewed" } as const;
    const plan = buildRemovalSourceBindingPlan({
      candidates: [{ documentId: "ledger", sourceId: "ledger", binding }],
      template: { groups: [...template.groups, { key: "sampling-required-for-mrv", components }] } as never,
      lineSources: Object.fromEntries(components.map((component) => [component.id, manual])),
      applicationIdsByCreditBatchId,
    });
    expect(plan.map((entry) => entry.intendedTarget.groupKey)).toEqual([
      "biochar-transport", "biomass-feedstock-transport",
    ]);
    expect(removalEvidenceRoleLabelsForTarget({
      groupKey: "sampling-required-for-mrv", componentBlueprintKey: "mass_distance_based_ci_emissions",
      inputKey: "mass_distance", lineContract: manual,
    })).not.toContain("Transport evidence ledger");
    expect(listOptionalRemovalEvidenceTargets().some((target) => target.groupKey === "sampling-required-for-mrv")).toBe(false);
  });

  it.each([true, false])("resolves duplicate biomass lines only when one owns the source: %s", (ownsSource) => {
    const binding = classifyRemovalSourceCandidate({
      documentType: "bill_of_lading", metadata: {},
      lineage: { entityType: "feedstock", entityId: "feedstock-1", entityLabel: "Feedstock" },
    })!;
    const biomass = template.groups.find((group) => group.key === "biomass-feedstock-transport")!;
    const build = () => buildRemovalSourceBindingPlan({
      candidates: [{ documentId: "bill", sourceId: "bill", binding }],
      template: { groups: [{ ...biomass, components: [
        ...biomass.components, { ...biomass.components[0], id: "other-biomass" },
      ] }] } as never,
      lineSources: {
        "component-feedstock-transport": { scope: "operating", entryPolicy: "additive", origin: "reviewed" },
        "other-biomass": { scope: "operating", entryPolicy: "additive", origin: "reviewed",
          ...(ownsSource ? { automaticSource: "feedstock-transport" as const } : {}) },
      },
      applicationIdsByCreditBatchId,
    });
    if (ownsSource) expect(build().map((entry) => entry.intendedTarget.componentId)).toEqual(["other-biomass"]);
    else expect(build).toThrow(/expected exactly one/);
  });

  it("skips the optional transport ledger biomass target when neither duplicate line owns the source", () => {
    const binding = classifyRemovalSourceCandidate({
      documentType: "pdf", removalId: "removal-1",
      metadata: { kind: "transport_evidence_ledger", removalId: "removal-1" },
      lineage: { entityType: "credit_batch", entityId: "credit-batch-1", entityLabel: "Credit batch" },
    })!;
    const manual = { scope: "operating", entryPolicy: "additive", origin: "reviewed" } as const;
    const plan = buildRemovalSourceBindingPlan({
      candidates: [{ documentId: "ledger", sourceId: "ledger", binding }],
      template: { groups: template.groups.map((group) => group.key === "biomass-feedstock-transport"
        ? { ...group, components: [...group.components, { ...group.components[0], id: "other-biomass" }] }
        : group) } as never,
      lineSources: {
        "component-feedstock-transport": manual,
        "other-biomass": manual,
      },
      applicationIdsByCreditBatchId,
    });
    expect(plan.map((entry) => entry.intendedTarget.groupKey)).toEqual(["biochar-transport"]);
  });

  it("keeps a single live transport target even with a manual contract", () => {
    const binding = classifyRemovalSourceCandidate({ documentType: "bill_of_lading", metadata: {}, lineage: delivery })!;
    const plan = buildRemovalSourceBindingPlan({
      candidates: [{ documentId: "bill", sourceId: "bill", binding }], template: template as never,
      lineSources: { "component-biochar-transport": { scope: "operating", entryPolicy: "additive", origin: "reviewed" } },
      applicationIdsByCreditBatchId,
    });
    expect(plan.map((entry) => entry.intendedTarget.componentId)).toEqual(["component-biochar-transport"]);
  });

  it("keeps the first send and rebuild binding plans equal for one unfiltered owner", () => {
    const componentId = "component-biochar-transport";
    const candidates = [delivery.entityId, "foreign-delivery"].map(entityId => ({
      documentId: entityId, sourceId: entityId,
      binding: classifyRemovalSourceCandidate({
        documentType: "bill_of_lading", metadata: {}, lineage: { ...delivery, entityId },
      })!,
    }));
    const build = (countedDeliveryComponents: Map<string, string>) => buildRemovalSourceBindingPlan({
      template: template as never, candidates, applicationIdsByCreditBatchId,
      lineSources: { [componentId]: { scope: "operating", origin: "reviewed", entryPolicy: "additive", automaticSource: "delivery-transport" } },
      deliveryVehicleTypes: new Map([[delivery.entityId, "truck"]]), countedDeliveryComponents,
    });
    const first = build(new Map());
    expect(first.map(row => row.documentId)).toEqual([delivery.entityId]);
    expect(build(new Map([[delivery.entityId, componentId]]))).toEqual(first);
  });

  it("attaches the delivery bill to its vehicle component and the ledger to its own component", () => {
    const group = template.groups.find(group => group.key === "biochar-transport")!;
    const [component] = group.components;
    const bill = classifyRemovalSourceCandidate({ documentType: "bill_of_lading", metadata: {}, lineage: delivery })!;
    const ledger = classifyRemovalSourceCandidate({ documentType: "pdf", removalId: "removal",
      metadata: { kind: "transport_evidence_ledger", removalId: "removal", componentId: component.id, groupKey: group.key },
      lineage: { entityType: "credit_batch", entityId: "batch", entityLabel: "Credit batch" } })!;
    const owner = { scope: "operating", entryPolicy: "additive", automaticSource: "delivery-transport", origin: "reviewed" } as const;
    const plan = buildRemovalSourceBindingPlan({
      candidates: [{ documentId: "bill", sourceId: "bill", binding: bill }, { documentId: "ledger", sourceId: "ledger", binding: ledger }],
      template: { groups: [{ ...group, components: [component, { ...component, id: "truck" }] }] } as never,
      lineSources: { [component.id]: { ...owner, vehicleTypes: ["trike"] }, truck: { ...owner, vehicleTypes: ["truck"] } },
      deliveryVehicleTypes: new Map([[delivery.entityId, " TrUcK "]]), applicationIdsByCreditBatchId,
    });
    expect(plan.map(entry => [entry.documentId, entry.intendedTarget.componentId])).toEqual([
      ["bill", "truck"], ["ledger", component.id],
    ]);
  });

  it("keeps a counted bill on its former owner and attaches the ledger to that component", () => {
    const group = template.groups.find(group => group.key === "biochar-transport")!;
    const [component] = group.components;
    const bill = classifyRemovalSourceCandidate({ documentType: "bill_of_lading", metadata: {}, lineage: delivery })!;
    const ledger = classifyRemovalSourceCandidate({ documentType: "pdf", removalId: "removal",
      metadata: { kind: "transport_evidence_ledger", removalId: "removal", componentId: component.id, groupKey: group.key },
      lineage: { entityType: "credit_batch", entityId: "batch", entityLabel: "Credit batch" } })!;
    const owner = { scope: "operating", entryPolicy: "additive", automaticSource: "delivery-transport", origin: "reviewed" } as const;
    const plan = buildRemovalSourceBindingPlan({
      candidates: [{ documentId: "bill", sourceId: "bill", binding: bill }, { documentId: "ledger", sourceId: "ledger", binding: ledger }],
      template: { groups: [{ ...group, components: [component, { ...component, id: "truck" }] }] } as never,
      lineSources: { [component.id]: { ...owner, automaticSource: undefined, vehicleMappingEntry: true }, truck: { ...owner, vehicleTypes: ["truck"] } },
      countedDeliveryComponents: new Map([[delivery.entityId, component.id]]),
      deliveryVehicleTypes: new Map([[delivery.entityId, " TrUcK "]]), applicationIdsByCreditBatchId,
    });
    expect(plan.map(entry => [entry.documentId, entry.intendedTarget.componentId])).toEqual([
      ["bill", component.id], ["ledger", component.id],
    ]);
  });

  it("reads the historical targets of a legacy transport ledger", () => {
    const binding = classifyRemovalSourceCandidate({
      documentType: "pdf",
      metadata: {
        kind: "transport_evidence_ledger",
        removalId: "removal-1",
      },
      lineage: {
        entityType: "credit_batch",
        entityId: "credit-batch-1",
        entityLabel: "Credit batch CB-001",
      },
      removalId: "removal-1",
    });

    const plan = buildRemovalSourceBindingPlan({
      candidates: [
        {
          documentId: "document-transport-ledger",
          sourceId: "source-transport-ledger",
          binding: binding!,
        },
      ],
      template: template as never,
      applicationIdsByCreditBatchId,
    });

    expect(
      plan.map((entry) => entry.intendedTarget.groupKey),
    ).toEqual([
      "biochar-transport",
      "biomass-feedstock-transport",
    ]);
    expect(
      sourceIdsForDatapointTarget(plan, {
        componentId: "component-unrelated",
        inputKey: "electricity_use",
      }),
    ).toEqual([]);
  });

  it("binds a 1000-year durability ledger to the member credit batch inputs", () => {
    const binding = classifyRemovalSourceCandidate({
      documentType: "pdf",
      metadata: {
        kind: "durability_evidence_ledger",
        removalId: "removal-1",
        durabilityOption: "1000_year",
      },
      lineage: {
        entityType: "credit_batch",
        entityId: "credit-batch-1",
        entityLabel: "Credit batch CB-001",
      },
      removalId: "removal-1",
    });
    const durabilityTemplate = {
      groups: [
        {
          key: "co2-stored",
          components: [
            {
              id: "component-sequestration",
              blueprint_key: "biochar_sequestration_1000_year_f_durable_max",
              inputs: [
                { input_key: "total_carbon_contents" },
                { input_key: "inorganic_carbon_contents" },
                { input_key: "product_mass" },
                { input_key: "s_fraction" },
              ],
            },
          ],
        },
      ],
    };

    const plan = buildRemovalSourceBindingPlan({
      candidates: [
        {
          documentId: "document-durability-ledger",
          sourceId: "source-durability-ledger",
          binding: binding!,
        },
      ],
      template: durabilityTemplate as never,
      applicationIdsByCreditBatchId,
    });

    expect(plan.map((entry) => entry.intendedTarget.inputKey)).toEqual([
      "inorganic_carbon_contents",
      "product_mass",
      "s_fraction",
      "total_carbon_contents",
    ]);
    expect(
      plan.every((entry) =>
        entry.intendedTarget.creditBatchIds.includes("credit-batch-1"),
      ),
    ).toBe(true);
  });
});
