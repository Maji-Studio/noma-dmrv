import { ISOMETRIC_PROVIDER, REMOVAL_ENTITY_TYPE, REMOVAL_SUBMISSION_TYPE } from "@/lib/isometric/utils/constants";
import { LOCK_TTL_MS } from "@/lib/isometric/utils/lock";
import { isRegistryMissingSubmission } from "./registry-missing-submission";
import { getMetadataValue, SUBMISSION_EXTERNAL_MUTATIONS, SUBMISSION_METADATA_KEYS } from "./submission-metadata";

export interface ProductionReservation {
  provider: string;
  submissionType: string;
  localEntityType: string;
  localEntityId: string;
  status: string;
  lockedAt: Date | null;
  metadata: unknown;
}

/**
 * Keep allocation previews aligned with the Removal send path. Once the registry
 * confirms a superseded Removal is missing, decideSubmissionClaim starts a fresh
 * registry Removal even though the prior attempt's reservations stay protected.
 */
export function canRemovalSendProduction(
  latest: { status: string; externalId: string | null; metadata: unknown } | undefined,
): boolean {
  if (!latest || latest.status === "draft") return true;
  if (latest.status === "rejected") return !latest.externalId;
  return latest.status === "superseded" && (!latest.externalId || isRegistryMissingSubmission(latest));
}

/** A possible or confirmed registry write protects the submission's reservations. */
export function hasPossibleExternalMutation(row: Pick<ProductionReservation, "metadata">): boolean {
  const mutation = getMetadataValue(row.metadata, SUBMISSION_METADATA_KEYS.externalMutation);
  return mutation === SUBMISSION_EXTERNAL_MUTATIONS.possible || mutation === SUBMISSION_EXTERNAL_MUTATIONS.confirmed;
}

export function isIsometricRemovalSubmission(
  row: Pick<ProductionReservation, "provider" | "submissionType" | "localEntityType">,
): boolean {
  return row.provider === ISOMETRIC_PROVIDER && row.submissionType === REMOVAL_SUBMISSION_TYPE && row.localEntityType === REMOVAL_ENTITY_TYPE;
}

/** Shared by the reservation writer and allocation reads; unknown reservations stay protected. */
export function canTransferProductionReservation(
  row: ProductionReservation | undefined,
  nowMs: number,
): boolean {
  if (!row) return false;
  if (!isIsometricRemovalSubmission(row)) return false;
  if (hasPossibleExternalMutation(row)) return false;
  if (row.status === "rejected" || row.status === "superseded") return true;
  if (row.status !== "draft") return false;
  const lockedAtMs = row.lockedAt?.getTime() ?? 0;
  return nowMs - lockedAtMs >= LOCK_TTL_MS;
}

