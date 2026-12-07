import { buildTransportCoverage } from "@/lib/certification/certify-transport-coverage";
import { buildRemovalSourceBindingPlan } from "@/lib/certification/removal-source-bindings";
import type { IsometricGhgEntryTemplate } from "@/lib/isometric";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeTestOrgContext } from "./helpers/test-org";

vi.mock("@/lib/auth/server", () => ({}));
vi.mock("@/db", () => ({ db: {} }));
vi.mock("@/data-access/documents");
vi.mock("@/data-access/certifier-document-uploads");
vi.mock("@/data-access/credit-batch-samples", () => ({
  getSamplesByCreditBatchIds: vi.fn(),
}));
vi.mock("@/data-access/transport-legs", () => ({
  getTransportLegsForEntities: vi.fn(),
}));

import * as documentsDA from "@/data-access/documents";
import {
  collectCandidateSourceDocumentsForRemoval,
  resolveSourceBindingCandidates,
} from "@/lib/certification/source-candidates";
import * as uploadsDA from "@/data-access/certifier-document-uploads";

const orgCtx = makeTestOrgContext("user-1");
const lineages = [
  {
    application: { id: "application-1", code: "APP-001" },
    delivery: { id: "delivery-1", code: "DEL-001" },
    order: null,
    biocharProduct: null,
    productionRun: { id: "run-1", code: "PR-001" },
    reactor: null,
    feedstocks: [{ id: "feedstock-1", code: "FS-001", ownsTransport: true }],
  },
];

describe("Removal source candidate discovery", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(documentsDA.listDocumentsForEntity).mockImplementation(
      async (_ctx, entityType) => {
        if (entityType === "application") {
          return [
            {
              id: "inventory-document",
              documentType: "pdf",
              uploadStatus: "uploaded",
              fileUrl: null,
              metadata: { logbookEvidenceType: "inventory" },
            },
            {
              id: "weighbridge-document",
              documentType: "pdf",
              uploadStatus: "uploaded",
              fileUrl: null,
              metadata: { logbookEvidenceType: "weighbridge" },
            },
            {
              id: "affidavit-document",
              documentType: "affidavit",
              uploadStatus: "uploaded",
              fileUrl: null,
              metadata: {},
            },
            {
              id: "application-photo",
              documentType: "photo",
              uploadStatus: "uploaded",
              fileUrl: null,
              metadata: { evidenceRole: "spreading" },
            },
            {
              id: "application-gis-boundary",
              documentType: "gis_boundary",
              uploadStatus: "uploaded",
              fileUrl: null,
              metadata: {},
            },
          ] as never;
        }
        if (entityType === "feedstock") {
          return [
            {
              id: "feedstock-bol",
              documentType: "bill_of_lading",
              uploadStatus: "uploaded",
              fileUrl: null,
              metadata: {},
            },
          ] as never;
        }
        if (entityType === "delivery") {
          return [
            {
              id: "delivery-bol",
              documentType: "bill_of_lading",
              uploadStatus: "uploaded",
              fileUrl: null,
              metadata: {},
            },
          ] as never;
        }
        if (entityType === "production_run") {
          return [
            {
              id: "readings-csv",
              documentType: "sensor_data",
              metadata: {},
            },
          ] as never;
        }
        return [] as never;
      },
    );
  });

  it("excludes owned-elsewhere feedstock bills while retaining delivery evidence", async () => {
    const candidates = await collectCandidateSourceDocumentsForRemoval(orgCtx, {
      lineages: lineages.map(lineage => ({ ...lineage, feedstocks: lineage.feedstocks.map(stock => ({ ...stock, ownsTransport: false })) })),
    });
    expect(candidates.map(candidate => candidate.documentId)).not.toContain("feedstock-bol");
    expect(candidates.map(candidate => candidate.documentId)).toContain("delivery-bol");
    expect(vi.mocked(documentsDA.listDocumentsForEntity).mock.calls.some(([, kind]) => kind === "feedstock")).toBe(false);
  });

  it("uses the production claim scope even when a lineage owns transport", async () => {
    const candidates = await collectCandidateSourceDocumentsForRemoval(orgCtx, { lineages, transportFeedstockIds: [] });
    expect(candidates.map(candidate => candidate.documentId)).not.toContain("feedstock-bol");
    expect(candidates.map(candidate => candidate.documentId)).toContain("delivery-bol");
  });

  it("carries a failed-only owned intake through coverage, candidate discovery and the transport binding", async () => {
    const coverage = buildTransportCoverage({ feedstock: [], biochar: [], sample: [] }, {
      feedstockIds: ["failed-intake"], biocharProductIds: [], sampleIds: [],
    });
    expect(coverage.feedstock.missingEntityIds).toEqual(["failed-intake"]);
    const candidates = await collectCandidateSourceDocumentsForRemoval(orgCtx, {
      lineages: [], transportFeedstockIds: coverage.feedstock.entityIds,
    });
    expect(documentsDA.listDocumentsForEntity).toHaveBeenCalledWith(orgCtx, "feedstock", "failed-intake");
    const template = { groups: [{ key: "feedstock-transport", components: [{
      id: "failed-transport", blueprint_key: "mass_distance_based_ci_emissions", inputs: [{ type: "monitored", input_key: "mass_distance" }],
    }] }] } as unknown as IsometricGhgEntryTemplate;
    const binding = candidates[0].binding!;
    // Use the catalog's actual role target rather than invent a second transport mapping.
    if (binding.intendedTarget.kind !== "ordinary") throw new Error("Expected ordinary feedstock transport target");
    template.groups[0].key = binding.intendedTarget.groupKey;
    template.groups[0].components[0].blueprint_key = binding.intendedTarget.componentBlueprintKey;
    template.groups[0].components[0].inputs[0].input_key = binding.intendedTarget.inputKey;
    const plan = buildRemovalSourceBindingPlan({ template, applicationIdsByCreditBatchId: new Map(),
      candidates: [{ documentId: candidates[0].documentId, sourceId: "failed-source", binding }] });
    expect(plan).toEqual([expect.objectContaining({ sourceId: "failed-source", nomaRole: "feedstock_bill_of_lading",
      lineage: expect.objectContaining({ entityId: "failed-intake" }), intendedTarget: expect.objectContaining({ componentId: "failed-transport" }) })]);
    const followup = await collectCandidateSourceDocumentsForRemoval(orgCtx, { lineages: [], transportFeedstockIds: [] });
    expect(followup).toEqual([]);
  });

  it("includes an owned feedstock from an unapplied run once", async () => {
    const candidates = await collectCandidateSourceDocumentsForRemoval(orgCtx, { lineages: [], transportFeedstockIds: ["feedstock-1", "feedstock-1"], feedstockCodes: { "feedstock-1": "FS-001" } });
    expect(candidates.map(candidate => candidate.documentId)).toEqual(["feedstock-bol"]);
    expect(candidates[0].binding?.lineage.entityLabel).toBe("Feedstock FS-001");
    expect(documentsDA.listDocumentsForEntity).toHaveBeenCalledExactlyOnceWith(orgCtx, "feedstock", "feedstock-1");
  });

  it("uses a generic feedstock label when an unapplied run has no known code", async () => {
    const candidates = await collectCandidateSourceDocumentsForRemoval(orgCtx, { lineages: [], transportFeedstockIds: ["feedstock-1"] });
    expect(candidates[0].binding?.lineage.entityLabel).toBe("Feedstock");
  });

  it("includes application evidence without inventing Datapoint targets", async () => {
    const candidates = await collectCandidateSourceDocumentsForRemoval(
      orgCtx,
      { lineages },
    );

    expect(candidates.map((candidate) => candidate.documentId)).toEqual([
      "affidavit-document",
      "application-photo",
      "delivery-bol",
      "feedstock-bol",
      "inventory-document",
      "weighbridge-document",
    ]);
    expect(candidates.flatMap((candidate) => candidate.binding?.nomaRole ?? []).sort()).toEqual([
      "delivery_bill_of_lading",
      "feedstock_bill_of_lading",
      "inventory",
      "inventory",
      "inventory",
    ]);
    expect(
      candidates
        .filter((candidate) => candidate.biocharApplicationId)
        .map((candidate) => candidate.documentId),
    ).toEqual([
      "affidavit-document",
      "application-photo",
      "inventory-document",
      "weighbridge-document",
    ]);
    expect(
      candidates.find(
        (candidate) => candidate.documentId === "application-photo",
      )?.binding,
    ).toBeNull();
    expect(documentsDA.listDocumentsForEntity).not.toHaveBeenCalledWith(
      orgCtx,
      "production_run",
      "run-1",
    );
  });

  it("excludes pending and failed uploads without losing legacy URL rows", async () => {
    vi.mocked(documentsDA.listDocumentsForEntity).mockImplementation(
      async (_ctx, entityType) => {
        if (entityType === "application") {
          return [
            {
              id: "pending-photo",
              documentType: "photo",
              uploadStatus: "pending",
              fileUrl: "https://example.test/pending-photo.jpg",
              metadata: {},
            },
            {
              id: "failed-photo",
              documentType: "photo",
              uploadStatus: "failed",
              fileUrl: "https://example.test/failed-photo.jpg",
              metadata: {},
            },
            {
              id: "legacy-photo",
              documentType: "photo",
              uploadStatus: null,
              fileUrl: "https://example.test/legacy-photo.jpg",
              metadata: {},
            },
          ] as never;
        }
        if (entityType === "delivery") {
          return [
            {
              id: "failed-delivery-bol",
              documentType: "bill_of_lading",
              uploadStatus: "failed",
              fileUrl: "https://example.test/failed-delivery-bol.pdf",
              metadata: {},
            },
          ] as never;
        }
        return [] as never;
      },
    );

    await expect(
      collectCandidateSourceDocumentsForRemoval(orgCtx, { lineages }),
    ).resolves.toEqual([
      expect.objectContaining({ documentId: "legacy-photo" }),
    ]);
  });

  it("resolves persisted Source IDs without losing their intended targets", async () => {
    vi.mocked(uploadsDA.listDocumentUploadsForDocuments).mockResolvedValue([
      {
        documentId: "inventory-document",
        externalDocumentId: "src-inventory",
      },
      {
        documentId: "feedstock-bol",
        externalDocumentId: "src-feedstock",
      },
    ] as never);
    const candidates = await collectCandidateSourceDocumentsForRemoval(
      orgCtx,
      { lineages },
    );

    await expect(
      resolveSourceBindingCandidates(orgCtx, { candidates }),
    ).resolves.toMatchObject([
      {
        documentId: "feedstock-bol",
        sourceId: "src-feedstock",
        binding: {
          intendedTarget: {
            groupKey: "biomass-feedstock-transport",
            inputKey: "mass_distance",
          },
        },
      },
      {
        documentId: "inventory-document",
        sourceId: "src-inventory",
        binding: {
          intendedTarget: {
            groupKey: "co2-stored",
            inputKey: "product_mass",
          },
        },
      },
    ]);
  });

  it("includes generated transport and durability ledgers attached to member credit batches", async () => {
    vi.mocked(documentsDA.listDocumentsForEntity).mockImplementation(
      async (_ctx, entityType) => {
        if (entityType !== "credit_batch") return [] as never;
        return [
          {
            id: "transport-ledger",
            documentType: "pdf",
            uploadStatus: "uploaded",
            fileUrl: null,
            metadata: {
              kind: "transport_evidence_ledger",
              removalId: "removal-1",
              componentId: "truck", groupKey: "biochar-transport",
              contentHash: "transport-hash",
            },
          },
          {
            id: "trike-ledger",
            documentType: "pdf",
            uploadStatus: "uploaded",
            fileUrl: null,
            metadata: {
              kind: "transport_evidence_ledger",
              removalId: "removal-1",
              componentId: "trike", groupKey: "biochar-transport",
              contentHash: "transport-hash",
            },
          },
          {
            id: "durability-ledger",
            documentType: "pdf",
            uploadStatus: "uploaded",
            fileUrl: null,
            metadata: {
              kind: "durability_evidence_ledger",
              removalId: "removal-1",
              contentHash: "durability-hash",
              durabilityOption: "1000_year",
            },
          },
          {
            id: "other-removal-ledger",
            documentType: "pdf",
            uploadStatus: "uploaded",
            fileUrl: null,
            metadata: {
              kind: "transport_evidence_ledger",
              removalId: "removal-2",
              contentHash: "other-hash",
            },
          },
        ] as never;
      },
    );

    const candidates = await collectCandidateSourceDocumentsForRemoval(
      orgCtx,
      {
        removalId: "removal-1",
        lineages,
        memberBatches: [{ id: "credit-batch-1", code: "CB-001" }],
      },
    );

    expect(candidates.map((candidate) => candidate.documentId)).toEqual([
      "durability-ledger",
      "transport-ledger",
      "trike-ledger",
    ]);
    expect(candidates.flatMap((candidate) => candidate.binding?.nomaRole ?? [])).toEqual([
      "durability_evidence_ledger",
      "transport_evidence_ledger",
      "transport_evidence_ledger",
    ]);
  });
});
