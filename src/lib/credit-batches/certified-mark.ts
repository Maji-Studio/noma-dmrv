import { DomainError } from "@/lib/domain-errors";
import { certifiedBatchHolder, recordLocks, withRecordLockGuidance } from "@/lib/record-lock";

interface BatchMark {
  id: string;
  code: string;
  certifiedAt: Date | null;
}

export function assertBatchMarkAllowsMutation(batch: BatchMark) {
  const certifiedBatch = certifiedBatchHolder(batch);
  if (!certifiedBatch) return;
  const lock = recordLocks.creditBatch({ certifiedBatch, removals: [], dependents: [] });
  throw new DomainError("certification_locked", withRecordLockGuidance("This credit batch is marked as already certified.", lock));
}

export function assertBatchCanJoinRemoval(batch: BatchMark) {
  if (batch.certifiedAt) throw new DomainError("certification_locked",
    `${batch.code} is marked as already certified, so it cannot join a Removal. Untick Already certified on ${batch.code} to add it.`);
}
