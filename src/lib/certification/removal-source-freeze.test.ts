import { describe, expect, it } from "vitest";
import type { CertificationSubmissionRow } from "@/data-access/certification";
import { SafeError } from "@/lib/errors";
import type { CandidateSourceDocument } from "./source-candidates";
import { filterCandidateSourcesForSubmissionLifecycle } from "./removal-source-freeze";

const frozenOperatorCandidate: CandidateSourceDocument = {
  documentId: "frozen-document",
  binding: null,
  biocharApplicationId: "frozen-biochar-application",
};
const currentTransportLedgerCandidate: CandidateSourceDocument = {
  documentId: "current-transport-ledger",
  binding: {
    nomaRole: "transport_evidence_ledger",
    nomaRoleLabel: "Transport evidence ledger",
    lineage: {
      entityType: "credit_batch",
      entityId: "batch-1",
      entityLabel: "Credit batch CB-1",
    },
    intendedTarget: {
      kind: "ordinary",
      groupKey: "biochar-transport",
      componentBlueprintKey: "mass_distance_based_ci_emissions",
      inputKey: "mass_distance",
      optionalInTemplate: true,
    },
    mappingRevision: "source-bindings-v1",
  },
  biocharApplicationId: null,
};
const currentCandidates: CandidateSourceDocument[] = [
  {
    documentId: "frozen-document",
    binding: null,
    biocharApplicationId: "reclassified-biochar-application",
  },
  {
    documentId: "new-application-photo",
    binding: null,
    biocharApplicationId: "new-biochar-application",
  },
  currentTransportLedgerCandidate,
];

function submission(
  overrides: Partial<CertificationSubmissionRow> = {},
): CertificationSubmissionRow {
  return {
    status: "submitted",
    metadata: {},
    payloadSnapshot: {
      semantic: { candidateSources: [frozenOperatorCandidate] },
    },
    ...overrides,
  } as CertificationSubmissionRow;
}

describe("Removal Source freeze", () => {
  it.each([null, "rejected", "superseded"] as const)(
    "keeps the live candidate set when latest status is %s",
    (status) => {
      expect(
        filterCandidateSourcesForSubmissionLifecycle(
          currentCandidates,
          status === null ? null : submission({ status }),
        ),
      ).toEqual(currentCandidates);
    },
  );

  it.each([
    { lockedAt: null },
    { lockedAt: new Date() },
  ])("reuses the exact frozen tuple for every draft retry", (draftState) => {
    expect(
      filterCandidateSourcesForSubmissionLifecycle(
        currentCandidates,
        submission({ status: "draft", ...draftState }),
      ),
    ).toEqual([frozenOperatorCandidate]);
  });

  it.each(["submitted", "accepted"] as const)(
    "freezes operator evidence but admits the current generated ledger for %s",
    (status) => {
      expect(
        filterCandidateSourcesForSubmissionLifecycle(
          currentCandidates,
          submission({ status }),
        ),
      ).toEqual([frozenOperatorCandidate, currentTransportLedgerCandidate]);
    },
  );

  it("retains frozen operator evidence when live discovery no longer returns it", () => {
    expect(
      filterCandidateSourcesForSubmissionLifecycle(
        currentCandidates.slice(1),
        submission(),
      ),
    ).toEqual([frozenOperatorCandidate, currentTransportLedgerCandidate]);
  });

  it("fails closed when a frozen snapshot has no candidate evidence set", () => {
    expect(() =>
      filterCandidateSourcesForSubmissionLifecycle(
        currentCandidates,
        submission({ payloadSnapshot: {} }),
      ),
    ).toThrow(SafeError);
  });
});

describe("reviewed evidence versions", () => {
it("selects explicitly reviewed additions for a new version without changing old evidence", () => {
  const row = submission({status: "draft", metadata: { externalMutation: "none", evidenceRefreshCandidates: [frozenOperatorCandidate, currentCandidates[1]] }});
  const before = JSON.stringify(row.payloadSnapshot);
  expect(filterCandidateSourcesForSubmissionLifecycle(currentCandidates, row)).toEqual([frozenOperatorCandidate, currentCandidates[1], currentTransportLedgerCandidate]);
  expect(JSON.stringify(row.payloadSnapshot)).toBe(before);
});

  it("replaces both superseded generated ledger roles in a reviewed version", () => {
    const durability: CandidateSourceDocument = { ...currentTransportLedgerCandidate, documentId: "current-durability-ledger", binding: { ...currentTransportLedgerCandidate.binding!, nomaRole: "durability_evidence_ledger" } };
    const previousLedger = { ...currentTransportLedgerCandidate, documentId: "superseded-ledger" };
    const row = submission({ status: "draft", metadata: { externalMutation: "none", evidenceRefreshCandidates: [frozenOperatorCandidate, previousLedger] } });
    expect(filterCandidateSourcesForSubmissionLifecycle([...currentCandidates, durability], row)).toEqual([frozenOperatorCandidate, currentTransportLedgerCandidate, durability]);
  });
});

const entryCandidate = (documentId: string): CandidateSourceDocument => ({
  documentId,
  binding: {
    nomaRole: "emission_entry", nomaRoleLabel: "Emissions entry",
    lineage: { entityType: "emission_entry", entityId: "entry", entityLabel: "Emissions entry" },
    intendedTarget: { kind: "explicit", componentId: "component", inputKey: "energy" },
    mappingRevision: "source-bindings-v1",
  },
});

it.each([
  { status: "draft" as const, refreshed: false },
  { status: "draft" as const, refreshed: true },
  { status: "submitted" as const, refreshed: false },
  { status: "accepted" as const, refreshed: false },
])("takes entry files from the manifest in force for $status (reviewed: $refreshed)", ({ status, refreshed }) => {
  const staleEntry = entryCandidate("stale-entry-file");
  const currentEntry = entryCandidate("current-entry-file");
  const frozen = [frozenOperatorCandidate, staleEntry];
  const row = submission({ status, payloadSnapshot: { semantic: { candidateSources: frozen } },
    metadata: refreshed ? { externalMutation: "none", evidenceRefreshCandidates: frozen } : {} });
  expect(filterCandidateSourcesForSubmissionLifecycle([currentEntry], row)).toEqual([frozenOperatorCandidate, currentEntry]);
  // Deletion, a date outside the window, or ownership by another draft all remove the candidate.
  expect(filterCandidateSourcesForSubmissionLifecycle([], row)).toEqual([frozenOperatorCandidate]);
});

it.each(["submitted", "accepted"] as const)("uses all current operator evidence in an open correction window for %s", status => {
  const row = submission({ status });
  const before = JSON.stringify(row.payloadSnapshot);
  expect(filterCandidateSourcesForSubmissionLifecycle(currentCandidates, row, true)).toEqual(currentCandidates);
  expect(filterCandidateSourcesForSubmissionLifecycle(currentCandidates, row, false))
    .toEqual([frozenOperatorCandidate, currentTransportLedgerCandidate]);
  expect(JSON.stringify(row.payloadSnapshot)).toBe(before);
});

it("keeps a sent document on correction resubmit while it is still attached", () => {
  const attached = [frozenOperatorCandidate, ...currentCandidates.slice(1)];
  expect(filterCandidateSourcesForSubmissionLifecycle(attached, submission(), true)).toEqual(attached);
});

it("reads and refreshes versioned component files without retaining the replaced Source", () => {
  const candidate = (documentId: string, anchorVersion: number): CandidateSourceDocument => ({ documentId, binding: {
    nomaRole: "emission_line_file", nomaRoleLabel: "Component file", lineage: { entityType: "emission_line", entityId: "anchor", entityLabel: "Component file" },
    lineFile: { creditBatchId: "batch", anchorVersion }, intendedTarget: { kind: "explicit", componentId: "component", inputKey: "electricity_use" }, mappingRevision: "revision",
  } });
  const old = candidate("old", 1);
  const current = candidate("new", 2);
  const row = submission({ payloadSnapshot: { semantic: { candidateSources: [frozenOperatorCandidate, old] } } });
  expect(filterCandidateSourcesForSubmissionLifecycle([current], row, true)).toEqual([current]);
  expect(filterCandidateSourcesForSubmissionLifecycle([current], row)).toEqual([frozenOperatorCandidate, current]);
});
