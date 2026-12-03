import type { BatchHealthFixTarget } from "./batch-health";
import { removalTemplateBlocker, removalTemplateBlockerDestination, type RemovalTemplateBlockerCode } from "./removal-template-blockers";

export type RemovalBlockerCode = RemovalTemplateBlockerCode | "sentEntryOutsideWindow" | "entryHasNoRemoval" | "singleLineMultipleEntries" | "lineNeedsReview" | "lineNeedsSetup" | "lineMissingEvidence" | "entryMissingEvidence" | "lineHasNoSource" | "feedstockTypeMapping" | "entityReadiness" | "reviewIncomplete" | "durabilityTier" | "durabilityUnresolved" | "durabilityConfiguration" | "buildRefused" | "legacy";
export interface RemovalBlocker {
  code: RemovalBlockerCode;
  creditBatchId?: string;
  message: string;
  fixTarget: BatchHealthFixTarget | null;
  fixHref?: string;
  fixLabel?: string;
  lineRef?: { componentId: string; displayName: string; inputKey?: string };
}
export interface RemovalAdvisory extends Omit<RemovalBlocker, "code"> {
  code: RemovalBlockerCode | "droppedRecordedFact";
}
export function legacyBlocker(message: string, fixTarget: BatchHealthFixTarget | null = null): RemovalBlocker {
  return { code: "legacy", message, fixTarget };
}
export function templateRemovalBlocker(code: RemovalTemplateBlockerCode): RemovalBlocker {
  return { ...removalTemplateBlocker(code), fixTarget: removalTemplateBlockerDestination(code) };
}

/** Name line-specific refusals; template-wide guidance remains unchanged. */
export function removalLineBlockerMessage(blocker: RemovalBlocker): string {
  const namesLine = blocker.code === "lineHasNoSource" || blocker.code === "lineNeedsSetup" || blocker.code === "forbiddenLine";
  return namesLine && blocker.lineRef ? `${blocker.lineRef.displayName}: ${blocker.message}` : blocker.message;
}
