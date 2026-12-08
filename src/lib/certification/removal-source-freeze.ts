import { isComponentEvidenceRole } from "@/lib/isometric/semantic-binding-catalog";
import { getMetadataValue, SUBMISSION_METADATA_KEYS } from "@/lib/certification/submission-metadata";
import type { CertificationSubmissionRow } from "@/data-access/certification";
import type { NomaEvidenceRole } from "@/lib/certification/removal-source-bindings";
import { draftTakesEvidenceRefresh, REMOVAL_SUBMISSION_CLAIM_POLICY } from "@/lib/isometric/utils/submission-claim";
import { readRemovalCandidateSources } from "./removal-snapshot-readers";
import type { CandidateSourceDocument } from "./source-candidates";

const FROZEN_SNAPSHOT_STATUSES = new Set(["draft", "submitted", "accepted"]);

const GENERATED_EVIDENCE_ROLES = new Set<NomaEvidenceRole>([
  "transport_evidence_ledger",
  "durability_evidence_ledger",
]);

function isGeneratedEvidence(candidate: CandidateSourceDocument): boolean {
  return (
    candidate.binding !== null &&
    GENERATED_EVIDENCE_ROLES.has(candidate.binding.nomaRole)
  );
}

function isComponentEvidence(candidate: CandidateSourceDocument): boolean {
  return isComponentEvidenceRole(candidate.binding?.nomaRole);
}

function followsCurrentManifest(candidate: CandidateSourceDocument): boolean {
  return isGeneratedEvidence(candidate) || isComponentEvidence(candidate);
}

/**
 * True when the latest submission is a draft that the claim resumes from its stored
 * snapshot, ledgers included. A draft that takes a reviewed evidence refresh uses
 * current ledgers instead.
 */
export function draftResendsStoredSnapshot(latestSubmission: Pick<CertificationSubmissionRow, "status" | "externalId" | "metadata"> | null): boolean {
  return latestSubmission?.status === "draft" &&
    !draftTakesEvidenceRefresh(latestSubmission, REMOVAL_SUBMISSION_CLAIM_POLICY);
}

/**
 * A blocking Removal submission freezes its operator evidence tuple, not just
 * document IDs. Draft retries preserve reviewed operator uploads and ledgers.
 * A terminal claim may use freshly generated ledgers. Entry and component files follow
 * their current evidence manifests, which apply production ownership and the frozen or live entry set
 * for the attempt. Superseded/rejected attempts rebuild live.
 */
export function filterCandidateSourcesForSubmissionLifecycle(
  candidates: CandidateSourceDocument[],
  latestSubmission: CertificationSubmissionRow | null,
  correctionWindowOpen = false,
): CandidateSourceDocument[] {
  if (
    correctionWindowOpen ||
    !latestSubmission ||
    !FROZEN_SNAPSHOT_STATUSES.has(latestSubmission.status)
  ) {
    return candidates;
  }

  const frozenCandidates = readRemovalCandidateSources(latestSubmission);
  if (latestSubmission.status === "draft") {
    if (draftResendsStoredSnapshot(latestSubmission)) return [
      ...frozenCandidates.filter((candidate) => !isComponentEvidence(candidate)),
      ...candidates.filter((candidate) => isComponentEvidence(candidate)),
    ];
    const refreshed = getMetadataValue(latestSubmission.metadata, SUBMISSION_METADATA_KEYS.evidenceRefreshCandidates);
    const reviewed = readRemovalCandidateSources({ ...latestSubmission, payloadSnapshot: { semantic: { candidateSources: refreshed } } });
    return [
      ...reviewed.filter((candidate) => !followsCurrentManifest(candidate)),
      ...candidates.filter((candidate) => followsCurrentManifest(candidate)),
    ];
  }

  const currentManifestCandidates = candidates.filter((candidate) => followsCurrentManifest(candidate));
  const frozenOperatorCandidates = frozenCandidates.filter(
    (candidate) => !followsCurrentManifest(candidate),
  );
  return Array.from(
    new Map(
      [...frozenOperatorCandidates, ...currentManifestCandidates].map(
        (candidate) => [candidate.documentId, candidate],
      ),
    ).values(),
  );
}
