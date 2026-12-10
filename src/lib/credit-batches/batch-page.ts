/**
 * Pure state behind the credit batch page (`/credit-batches/[id]`): its tabs,
 * the per-tab to-do badges, the four progress milestones and the one state-driven
 * header action. Components render these; nothing here fetches.
 */
import type { CreditBatchPageModel } from "@/data-access/credit-batch-page-model";
import { GRAMS_PER_KG, massGrams } from "@/lib/calculations/gram-allocation";
import { kgToTonnes } from "@/lib/calculations/unit-conversions";
import { findInterruptedRemoval, hasSubmittedRemoval, type DerivedStatusKind } from "@/lib/certification/status";
import { formatFacilityDay, formatTonnes } from "@/lib/format-utils";
import type { RecordLockView } from "@/lib/record-lock-view";
import { CREDIT_BATCH_DETAILS_ROW, type CreditBatchOpenItem } from "./open-items";

export const CREDIT_BATCH_PAGE_TABS = ["overview", "production", "samples", "emissions", "removals", "activities"] as const;
export type CreditBatchPageTab = (typeof CREDIT_BATCH_PAGE_TABS)[number];

export const CREDIT_BATCH_PAGE_TAB_LABELS: Record<CreditBatchPageTab, string> = {
  overview: "Overview",
  production: "Production",
  samples: "Samples",
  emissions: "Emissions",
  removals: "Removals",
  activities: "Activities",
};

/** Applied biochar reads dry everywhere the batch shows it (epic #1136 build check). */
export const APPLIED_DRY_LABEL = "Applied biochar (dry)";

export interface CreditBatchOpenItemGroups {
  blocking: readonly CreditBatchOpenItem[];
  check: readonly CreditBatchOpenItem[];
  waiting: readonly CreditBatchOpenItem[];
}

/**
 * On a read-only batch a to-do is a plain fact: the batch-details row (opens
 * Edit), the repair links and the Emissions tab (where records are made) lose
 * their target. Repair instructions are dropped, and so is a detail that may
 * hold one. Items with read-only wording (a missing run drops "yet") use it.
 * Other tabs stay reachable.
 */
export function readOnlyOpenItems(items: CreditBatchOpenItemGroups): CreditBatchOpenItemGroups {
  const plain = (item: CreditBatchOpenItem): CreditBatchOpenItem => {
    const writes = item.target && ("href" in item.target || item.target.rowId === CREDIT_BATCH_DETAILS_ROW || item.target.tab === "emissions");
    return {
      ...item,
      ...(item.readOnlyDetail ? { detail: item.readOnlyDetail } : item.detailMayInstruct ? { detail: undefined } : {}),
      title: item.readOnlyTitle ?? item.title,
      titleAfterCode: item.readOnlyTitleAfterCode ?? item.titleAfterCode,
      ...(writes ? { target: null } : {}), instruction: undefined,
    };
  };
  return { blocking: items.blocking.map(plain), check: items.check.map(plain), waiting: items.waiting.map(plain) };
}

/** The Overview total: Blocking and Check items, used by the Overview tab badge (via `tabBadge`) and the header progress step. Waiting items never count (Kenji, 2026-10-18). */
export function overviewBadgeCount(items: CreditBatchOpenItemGroups): number {
  return items.blocking.length + items.check.length;
}

/** What the first progress step and the list status call an Open batch with work left. */
export const OPEN_TODOS_LABEL = "Open to-dos";

export interface CreditBatchTabBadge {
  count: number;
  /** True when the tab holds at least one Blocking item; otherwise it is the Check style. */
  blocking: boolean;
}

/**
 * The to-do badge on one tab, or null when it has none. Overview carries the total
 * (`overviewBadgeCount`). Production, Samples, Emissions and Removals count the Blocking and
 * Check items whose `target.tab` is that tab; Waiting never counts. Items that target an
 * `href` or Overview count only in the Overview total. Activities has no to-dos.
 */
export function tabBadge(tab: CreditBatchPageTab, items: CreditBatchOpenItemGroups): CreditBatchTabBadge | null {
  if (tab === "activities") return null;
  if (tab === "overview") {
    const total = overviewBadgeCount(items);
    return total > 0 ? { count: total, blocking: items.blocking.length > 0 } : null;
  }
  const onTab = (item: CreditBatchOpenItem) => item.target !== null && "tab" in item.target && item.target.tab === tab;
  const blocking = items.blocking.filter(onTab).length;
  const count = blocking + items.check.filter(onTab).length;
  return count > 0 ? { count, blocking: blocking > 0 } : null;
}

/** The accessible name of an open to-dos count: a tab badge and the first progress step. */
export function todosLabel(count: number): string {
  return `${count} open ${count === 1 ? "to-do" : "to-dos"}`;
}

export type CreditBatchMilestoneKey = "data" | "removal" | "verified" | "issued";
export type CreditBatchMilestoneState = "done" | "current" | "todo" | "failed";

export interface CreditBatchMilestone {
  key: CreditBatchMilestoneKey;
  label: string;
  state: CreditBatchMilestoneState;
  /** A record, a share or a date; null when the step has nothing to add. */
  caption: string | null;
  /** Open items (the Overview badge count) while the data step is held, shown as a red count. */
  count?: number;
}

const VERIFIED_KINDS: readonly DerivedStatusKind[] = ["verified", "issued"];

/** Statement states the Verified step names, in the statement's own canonical label. */
const STATEMENT_STEP_CAPTION_KINDS: readonly DerivedStatusKind[] = ["in-verification", "pending-changes", "verification-failed"];

/** Under one gram of difference is the same mass at the page's precision. */
const SAME_MASS_TOLERANCE_KG = 0.001;

export interface CreditBatchMilestoneInput {
  timeZone: string;
  /** Blocking open items; null while the batch health is loading or failed. */
  blockingCount: number | null;
  /** The Overview badge count (Blocking + Check), the number the first step shows. */
  openCount: number;
  pageModel: CreditBatchPageModel | undefined;
}

/** An interrupted holder leads; a submitted Removal keeps its code and date after it. */
function removalCaption(model: CreditBatchPageModel, timeZone: string): string | null {
  const interrupted = findInterruptedRemoval(model.removals);
  const sent = sentRemovalCaption(model, timeZone);
  if (interrupted) {
    const lead = `${interrupted.code}: ${interrupted.status.label}`;
    return model.milestones.firstRemovalSubmittedAt && sent ? `${lead} · ${sent}` : lead;
  }
  return sent;
}

function sentRemovalCaption(model: CreditBatchPageModel, timeZone: string): string | null {
  const { firstRemovalSubmittedAt, firstRemovalSubmittedCode } = model.milestones;
  if (!firstRemovalSubmittedAt) {
    const draft = model.removals.find((removal) => removal.phase === "draft");
    return draft ? `${draft.code} in draft` : null;
  }
  const submitted = model.removals.filter((removal) => removal.phase === "submitted");
  const name = submitted.length > 1 ? `${submitted.length} Removals` : firstRemovalSubmittedCode;
  const { inSubmittedDryKg, appliedDryKg } = model.mass;
  // A partly sent batch says how much of its applied biochar the submitted Removals hold.
  if (appliedDryKg - inSubmittedDryKg > SAME_MASS_TOLERANCE_KG) {
    return `${name}, ${formatTonnes(kgToTonnes(inSubmittedDryKg))} of ${formatTonnes(kgToTonnes(appliedDryKg))}`;
  }
  return `${name}, ${formatFacilityDay(firstRemovalSubmittedAt, timeZone)}`;
}

function statementShareCaption(dryKg: number, appliedDryKg: number): string | null {
  return massGrams(appliedDryKg) - massGrams(dryKg) > SAME_MASS_TOLERANCE_KG * GRAMS_PER_KG
    ? `${formatTonnes(kgToTonnes(dryKg))} of ${formatTonnes(kgToTonnes(appliedDryKg))}`
    : null;
}

/**
 * The four milestones, each named for what has happened. The first reads
 * "Open to-dos" with the Overview badge count until no blocking item remains,
 * then "Ready for submission"; it reads "Batch data" while the batch health is loading or failed.
 * "Ready for submission" and "Verified" carry no date: none is stored.
 */
export function creditBatchMilestones({ blockingCount, openCount, pageModel, timeZone }: CreditBatchMilestoneInput): CreditBatchMilestone[] {
  const statements = pageModel?.milestones.ghgStatements ?? [];
  const failedStatement = statements.find(statement => statement.status.kind === "verification-failed");
  const verified = statements.filter(statement => VERIFIED_KINDS.includes(statement.status.kind));
  const issued = statements.filter(statement => statement.status.kind === "issued");
  const verifiedDone = !failedStatement && verified.length > 0;
  const decidingStatement = failedStatement ?? statements.find(statement => STATEMENT_STEP_CAPTION_KINDS.includes(statement.status.kind));
  const appliedDryKg = pageModel?.mass.appliedDryKg ?? 0;
  const verifiedShare = statementShareCaption(verified.reduce((sum, statement) => sum + statement.dryKg, 0), appliedDryKg);
  const issuedShare = statementShareCaption(issued.reduce((sum, statement) => sum + statement.dryKg, 0), appliedDryKg);
  const latestIssuedAt = issued.flatMap(statement => statement.creditsIssuedAt ? [statement.creditsIssuedAt] : [])
    .sort((a, b) => new Date(b).getTime() - new Date(a).getTime()).at(0);
  const missing = blockingCount != null && blockingCount > 0;
  const interruptedHolder = findInterruptedRemoval(pageModel?.removals);
  const steps: { key: CreditBatchMilestoneKey; label: string; done: boolean; failed?: boolean; caption: string | null; count?: number; keepCaption?: boolean }[] = [
    {
      key: "data",
      // Until the health answers, the step names itself without a verdict.
      label: missing ? OPEN_TODOS_LABEL : blockingCount === 0 ? "Ready for submission" : "Batch data",
      done: blockingCount === 0,
      caption: null,
      count: missing ? openCount : undefined,
    },
    {
      key: "removal",
      label: "Removal submitted",
      // An interrupted holder fails the step in red, even beside a submitted one or while data still blocks (#1528).
      done: !interruptedHolder && !!pageModel?.milestones.firstRemovalSubmittedAt,
      failed: !!interruptedHolder,
      caption: pageModel ? removalCaption(pageModel, timeZone) : null,
      keepCaption: !!interruptedHolder,
    },
    {
      key: "verified",
      label: "Verified",
      done: verifiedDone,
      failed: !!failedStatement,
      caption: verifiedDone ? verifiedShare : decidingStatement?.status.label ?? null,
      keepCaption: !!failedStatement,
    },
    {
      key: "issued",
      label: "Credits issued",
      done: issued.length > 0,
      caption: issued.length > 0 ? issuedShare ?? (latestIssuedAt ? formatFacilityDay(latestIssuedAt, timeZone) : null) : null,
    },
  ];
  const currentIndex = steps.findIndex((step) => !step.done);
  return steps.map((step, index) => ({
    key: step.key,
    label: step.label,
    state: step.done ? "done" : step.failed ? "failed" : index === currentIndex ? "current" : "todo",
    // Later steps say nothing until the batch reaches them.
    caption: step.done || index === currentIndex || step.keepCaption ? step.caption : null,
    ...(step.count != null ? { count: step.count } : {}),
  }));
}

export type CreditBatchPrimaryAction =
  | { kind: "draft"; label: string; removalId: string }
  | { kind: "start"; label: string };

export const START_REMOVAL_LABEL = "Start Removal";

export interface CreditBatchPrimaryActionInput {
  /** Blocking open items; undefined while the batch health is loading. */
  blocking: readonly CreditBatchOpenItem[] | undefined;
  pageModel: CreditBatchPageModel | undefined;
  lock: RecordLockView | undefined;
}

/**
 * A batch is sent once the record lock says so or a Removal holding it is
 * submitted. The primary action and the header's Edit button both stop here.
 */
export function isCreditBatchSent({ pageModel, lock }: { pageModel: CreditBatchPageModel | undefined; lock: RecordLockView | undefined }): boolean {
  return lock?.level === "sent" || hasSubmittedRemoval(pageModel?.removals);
}

/**
 * The header's one state-driven button: Open the draft Removal, then Start
 * Removal. None while a blocking item exists (the Overview already shows what
 * is open), none once a Removal or the batch is submitted (Kenji), none while
 * the inputs load, none when nothing is applied.
 */
export function creditBatchPrimaryAction({ blocking, pageModel, lock }: CreditBatchPrimaryActionInput): CreditBatchPrimaryAction | null {
  if (!blocking || !pageModel) return null;
  // A marked batch is in no Removal by design, whether or not its lock has answered.
  if (pageModel.certifiedAt) return null;
  if (isCreditBatchSent({ pageModel, lock })) return null;
  if (blocking.length > 0) return null;
  const draft = pageModel.removals.find((removal) => removal.phase === "draft");
  if (draft) return { kind: "draft", label: `Open ${draft.code}`, removalId: draft.id };
  if (pageModel.mass.notInRemovalDryKg > 0) return { kind: "start", label: START_REMOVAL_LABEL };
  return null;
}
