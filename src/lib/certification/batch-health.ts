/**
 * Per-credit-batch health classifier — the pure decision behind "is this batch
 * complete enough to group into a removal, and if not, what's missing?" It is
 * the batch-grain sibling of `deriveRemovalReadiness` (./readiness): that module
 * judges a whole removal's facility-level + aggregate preconditions; this one
 * judges a SINGLE batch's own data completeness, so the New-Removal wizard only
 * offers batches whose data is ready and the batch detail page can show exactly
 * what is still outstanding.
 *
 * Strictly client-safe: depends only on the `TransportCategory` type from
 * `./readiness` and plain primitives. A server loader gathers the facts (from
 * raw durability gates + its single-batch certify context) and feeds
 * them in; this module only makes the verdict. The split mirrors
 * readiness.ts / readiness-facts.ts so the wizard, the detail page, and any
 * overview hint can never disagree on whether a batch is "ready".
 */

import { RETURNED_BY_ISOMETRIC_LABEL } from "@/lib/certification/emission-entry-messages";
import type { RemovalCorrection } from "./removal-entry-correction";
import { templateLineFixTarget } from "./template-fix-targets";
import { EMISSION_LINE_STATE_LABELS, type BatchEmissionLine } from "./emission-lines";
import type { SampleDocumentWarningKey } from "./sample-document-warnings";
import {
  isCountedSubmissionBlocker,
  submissionBlockerGroupFact,
  type SubmissionLineageBlocker,
} from "./submission-readiness";
import { blockerMessage } from "./blocker-message";
import type { TransportCategory } from "./readiness";
import {
  defaultProductionReadinessGap,
  type ProductionReadinessGap,
} from "./production-readiness";
import { CERT_REQUIREMENT_META, entityFieldUnmetLabel, NO_REMOVAL_TEMPLATE_LABEL, templateLinesUnmetLabel } from "./requirement-labels";
import {
  removalTemplateBlockerDestination,
  type RemovalTemplateBlocker,
  type BlockerCopy,
} from "./removal-template-blockers";
import {
  describeFeedstockTypeMappingGap,
  feedstockTypeMappingGapCopy,
  type FeedstockTypeMappingGap,
} from "./feedstock-type-mapping";

export type BatchHealthState =
  | "ready" // every applicable batch-level check is met — selectable
  | "incomplete"; // one or more checks unmet (see `checks`)

export type BatchHealthCheckKey =
  | "emissions"
  | "templateSet"
  | "templateLines"
  | "carbon" // carbon & durability lab inputs resolved
  | "facilityEmissions" // facility emission-estimate inputs resolved
  | "feedstockTypeMapping" // declared pyrolysis feedstock type linked to Isometric
  | "production" // lineage resolves >= 1 production run
  | "transport" // transport legs present for the template's required categories
  | "entityReadiness"; // certifier-required entity fields on the batch's own lineage

export type BatchHealthFixTarget =
  | "emissions"
  | "certificationTemplates"
  | "templateSetup"
  | "templateLineReview"
  | "templateLines"
  | "templateReplacement"
  | "batchDetails"
  | "orders"
  | "deliveries"
  | "deliveryEvidence"
  | "deliveryDistances"
  | "feedstocks"
  | "feedstockTypes"
  | "productionRuns"
  | "biocharProducts"
  | "labSamples"
  | "certificationEmissions"
  | "applications"
  | "sourceData";

export type BatchHealthCheckStatus =
  | "met" // satisfied
  | "unmet" // failed — see `detail`
  | "skipped"; // not yet evaluable (facility setup incomplete) — does not block

export interface BatchHealthCheck {
  key: BatchHealthCheckKey;
  /** Affirmative label — what's true when the check is met. */
  label: string;
  /**
   * Plain-language requirement, identical across every readiness surface
   * (Phase 0). Rendered instead of `label` so a batch's gaps read the same on
   * the batch page and in the removal wizard. Attached uniformly in
   * `deriveBatchHealth` from `CERT_REQUIREMENT_META`.
   */
  requirementLabel: string;
  /** The problem, named; rendered instead of `requirementLabel` while unmet (`certCheckLabel`). */
  unmetLabel: string;
  /** Template components without a saved decision; set on the templateLines check only, and only when above zero. */
  linesToDecide?: number;
  /** Protocol/lab context for the ⓘ "Why?" affordance (Phase 1). */
  whyDetail?: string;
  status: BatchHealthCheckStatus;
  /** Missing items when unmet, or context when skipped/met. */
  detail?: string;
  /** The facts alone, for read-only surfaces, when detail mixes facts with repair steps. */
  readOnlyDetail?: string;
  /** Fact/instruction split; detail above preserves the full copy for existing consumers. */
  copy?: BlockerCopy;
  /** UI hint for the most specific workflow that resolves an unmet check. */
  fixTarget?: BatchHealthFixTarget;
  /** Stable discriminator when one requirement expands into workflow issues. */
  issueKey?: string;
  /** Records that must be fixed in this check's single destination. */
  affectedRecords?: BatchHealthAffectedRecord[];
}

export interface BatchHealthAffectedRecord {
  href?: string;
  id: string;
  code: string;
  missing: string[];
}

export interface BatchEntityReadinessIssue {
  key: string;
  label: string;
  fixTarget: BatchHealthFixTarget;
  affectedRecords: BatchHealthAffectedRecord[];
}

/**
 * The per-check builders below construct everything except the shared
 * requirement metadata, which `deriveBatchHealth` attaches uniformly from
 * `CERT_REQUIREMENT_META` so it can never drift per check.
 */
type BatchHealthCheckBase = Omit<
  BatchHealthCheck,
  "requirementLabel" | "unmetLabel" | "whyDetail"
> & {
  requirementLabel?: string;
  unmetLabel?: string;
};

export interface BatchTransportFact {
  category: TransportCategory;
  /** Required category coverage, including every lineage feedstock. */
  present: boolean;
}

export interface BatchHealthFacts {
  entryCorrections?: import("./removal-entry-correction").EntryCorrectionState[];
  emissionLines?: BatchEmissionLine[] | null;
  warnings?: string[];
  /** The same Sample document warnings as typed keys, for surfaces with their own wording. */
  documentWarnings?: SampleDocumentWarningKey[];
  /**
   * Raw carbon and durability lab-input blockers (sample carbon content,
   * H/C_org, O/C_org, total carbon, s_fraction, and replicate coverage).
   * No local CO₂e preview is involved; empty means the raw gates are complete.
   */
  carbonMissingInputs: string[];
  carbonBlockerFacts?: string[];
  /**
   * Facility-level emission-estimate blockers that apply to this batch's
   * durability tier, such as a missing reference soil temperature.
   */
  facilityEmissionsBlockers: string[];
  /** Declared pyrolysis feedstock types missing their Isometric registry id. */
  feedstockTypeMappingGaps: FeedstockTypeMappingGap[];
  /**
   * Per-entity certifier-readiness gaps from THIS batch's own lineage (its
   * production runs, samples, and transport legs resolve 1:1 for an ungrouped
   * batch). A batch whose underlying entities are missing certifier-required
   * fields genuinely can't be certified, so these gaps block selection — the
   * operator resolves them from the batch's cards before grouping.
   */
  entityReadinessGaps: string[];
  submissionLineageBlockers?: SubmissionLineageBlocker[];
  durabilityConfigurationBlockers?: string[];
  durabilityConfigurationFacts?: string[];
  /** The same gaps grouped by the one workflow where each issue is resolved. */
  entityReadinessIssues?: BatchEntityReadinessIssue[];
  /** The batch's application lineage resolves at least one production run. */
  hasSubmittableRuns: boolean;
  /** Specific reason production lineage is not submittable, when known. */
  productionReadinessGap?: ProductionReadinessGap | null;
  /**
   * The facility is set up on Isometric (project mapping + a cleanly-resolving
   * default template). Transport requirements come from the template, so
   * transport coverage is only evaluable once this is true.
   */
  facilitySetupComplete: boolean;
  templateBlockers?: RemovalTemplateBlocker[];
  /** Current template components without a saved, unambiguous decision. */
  undecidedLineIds?: readonly string[];
  /**
   * Transport coverage for the categories the facility's default template
   * requires. Empty when the template requires none — or when facility setup is
   * incomplete (transport then reports `skipped`).
   */
  requiredTransport: BatchTransportFact[];
}

export interface BatchHealth {
  /** Advisory actions belong to the returned Removal and never affect batch eligibility. */
  advisories?: { message: string; fixTarget: "removal"; removalId: string; removalCode?: string }[];
  removalCorrections?: RemovalCorrection[];
  warnings?: string[];
  /** Non-blocking Sample document gaps behind `warnings`, as typed keys. */
  documentWarnings?: SampleDocumentWarningKey[];
  state: BatchHealthState;
  /** Count of `unmet` checks; `skipped` checks do not count. */
  issueCount: number;
  checks: BatchHealthCheck[];
}

const CARBON_LABEL = "Carbon & durability inputs complete";
const FACILITY_EMISSIONS_LABEL = "Facility emission estimates complete";
const FEEDSTOCK_TYPE_MAPPING_LABEL = "Feedstock type linked to Isometric";
const PRODUCTION_LABEL = "Production data linked";
const TRANSPORT_LABEL = "Transport legs present";
const ENTITY_READINESS_LABEL = "Entity certifier fields complete";
const ENTITY_READINESS_PREVIEW_LIMIT = 3;
const MERGED_CHECK_SEPARATOR = " · ";
const LINK_PRODUCTION_INSTRUCTION = "Link production data before reviewing transport coverage";
const COMPLETE_FACILITY_INSTRUCTION = "Complete facility setup to evaluate transport coverage";
/** One open item for lineage and configuration blockers found by the submit-time build. */
const SUBMISSION_BLOCKERS_LABEL = "Submission blockers";

/** Each producer fact once, joined like merged check text. */
function uniqueFacts(facts: readonly string[] | undefined): string | undefined {
  return [...new Set(facts?.filter(Boolean))].join(MERGED_CHECK_SEPARATOR) || undefined;
}

/** The fact a check states on a read-only batch; undefined when its detail may hold a repair step. */
function batchHealthReadOnlyFact(check: Pick<BatchHealthCheck, "readOnlyDetail" | "copy">): string | undefined {
  return check.readOnlyDetail ?? check.copy?.readOnlyDetail ?? check.copy?.detail;
}

function emissionCheckDetail(line: BatchEmissionLine): { message: string; copy?: BlockerCopy } {
  if (line.blocker?.code === "lineMissingEvidence") return { message: line.blocker.message, copy: line.blocker.copy };
  if (line.blocker?.code === "entryHasNoRemoval") return line.blocker;
  const instruction = line.blocker?.code === "entryMissingEvidence"
    ? `Add a file for ${line.displayName}.`
    : `Check the manual entry on ${line.displayName}.`;
  return { message: instruction, copy: { instruction } };
}

function carbonCheck(facts: BatchHealthFacts): BatchHealthCheckBase {
  const missingInputs = Array.from(
    new Set(facts.carbonMissingInputs.filter(Boolean)),
  );
  if (missingInputs.length === 0) {
    return { key: "carbon", label: CARBON_LABEL, status: "met" };
  }
  return {
    key: "carbon",
    label: CARBON_LABEL,
    status: "unmet",
    detail: `Missing: ${missingInputs.join(", ")}`,
    readOnlyDetail: uniqueFacts(facts.carbonBlockerFacts),
    fixTarget: "labSamples",
  };
}

function facilityEmissionsChecks(
  facts: BatchHealthFacts,
): BatchHealthCheckBase[] {
  const blockers = Array.from(
    new Set(facts.facilityEmissionsBlockers.filter(Boolean)),
  );
  if (blockers.length === 0) return [];
  return [{
    key: "facilityEmissions",
    label: FACILITY_EMISSIONS_LABEL,
    status: "unmet",
    detail: blockers.join(" · "),
    fixTarget: "certificationEmissions",
  }];
}

function productionCheck(facts: BatchHealthFacts): BatchHealthCheckBase {
  if (facts.hasSubmittableRuns) {
    return { key: "production", label: PRODUCTION_LABEL, status: "met" };
  }
  const gap = facts.productionReadinessGap ?? defaultProductionReadinessGap();
  return {
    key: "production",
    label: PRODUCTION_LABEL,
    status: "unmet",
    detail: gap.detail,
    copy: gap.copy,
    fixTarget: gap.fixTarget,
  };
}

function feedstockTypeMappingCheck(
  facts: BatchHealthFacts,
): BatchHealthCheckBase {
  if (!facts.facilitySetupComplete) {
    return {
      key: "feedstockTypeMapping",
      label: FEEDSTOCK_TYPE_MAPPING_LABEL,
      status: "skipped",
    };
  }
  if (facts.feedstockTypeMappingGaps.length === 0) {
    return {
      key: "feedstockTypeMapping",
      label: FEEDSTOCK_TYPE_MAPPING_LABEL,
      status: "met",
    };
  }
  return {
    key: "feedstockTypeMapping",
    label: FEEDSTOCK_TYPE_MAPPING_LABEL,
    status: "unmet",
    detail: facts.feedstockTypeMappingGaps
      .map(describeFeedstockTypeMappingGap)
      .join(MERGED_CHECK_SEPARATOR),
    copy: {
      detail: facts.feedstockTypeMappingGaps.map((gap) => feedstockTypeMappingGapCopy(gap).detail).join(MERGED_CHECK_SEPARATOR),
      instruction: facts.feedstockTypeMappingGaps.map((gap) => feedstockTypeMappingGapCopy(gap).instruction).join(MERGED_CHECK_SEPARATOR),
    },
    fixTarget: "feedstockTypes",
    affectedRecords: facts.feedstockTypeMappingGaps.map((gap) => ({
      id: gap.feedstockTypeId,
      code: gap.feedstockTypeName,
      missing: ["Isometric feedstock type"],
    })),
  };
}

function transportCheck(facts: BatchHealthFacts): BatchHealthCheckBase[] {
  // Transport coverage is derived from application → delivery → product → run
  // lineage. Until that lineage exists, an empty transport result is only a
  // downstream symptom of the production gap and has no honest destination.
  if (!facts.hasSubmittableRuns) {
    return [{
      key: "transport",
      label: TRANSPORT_LABEL,
      status: "skipped",
      detail: LINK_PRODUCTION_INSTRUCTION,
      copy: { instruction: LINK_PRODUCTION_INSTRUCTION },
    }];
  }
  // Required categories come from the facility's default template; without a
  // resolved facility setup we cannot know them, so the check is not yet
  // evaluable. The wizard surfaces the facility-setup gap separately, so a
  // `skipped` transport check must NOT block batch readiness.
  if (!facts.facilitySetupComplete) {
    return [{
      key: "transport",
      label: TRANSPORT_LABEL,
      status: "skipped",
      detail: COMPLETE_FACILITY_INSTRUCTION,
      copy: { instruction: COMPLETE_FACILITY_INSTRUCTION },
    }];
  }
  if (facts.requiredTransport.length === 0) {
    return [{
      key: "transport",
      label: TRANSPORT_LABEL,
      status: "met",
      detail: "This template requires no transport legs.",
    }];
  }
  const missing = facts.requiredTransport
    .filter((t) => !t.present)
    .map((t) => t.category);
  return missing.length === 0
    ? [{ key: "transport", label: TRANSPORT_LABEL, status: "met" }]
    : missing.map((category) => ({
        key: "transport",
        label: TRANSPORT_LABEL,
        status: "unmet",
        detail: `Missing ${category} transport legs`,
        readOnlyDetail: `Missing ${category} transport legs`,
        fixTarget: category === "feedstock" ? "feedstocks" : "deliveries",
      }));
}

/** Counted submission targets resolve to themselves: their filtered repair lists keep separate rows, regardless of the check key. */
function resolutionDestination(check: BatchHealthCheck): string {
  switch (check.fixTarget) {
    case "productionRuns":
    case "sourceData":
      return "productionRuns";
    default:
      return check.fixTarget ?? check.key;
  }
}

function mergeAffectedRecords(
  left: BatchHealthAffectedRecord[] | undefined,
  right: BatchHealthAffectedRecord[] | undefined,
): BatchHealthAffectedRecord[] | undefined {
  const records = new Map<string, BatchHealthAffectedRecord>();
  for (const record of [...(left ?? []), ...(right ?? [])]) {
    const current = records.get(record.id);
    records.set(record.id, {
      ...record,
      missing: Array.from(
        new Set([...(current?.missing ?? []), ...record.missing]),
      ),
    });
  }
  return records.size > 0 ? Array.from(records.values()) : undefined;
}

function mergeCheckText(
  left: string | undefined,
  right: string | undefined,
): string | undefined {
  const parts = [left, right]
    .flatMap((value) => value?.split(MERGED_CHECK_SEPARATOR) ?? [])
    .filter(Boolean);
  const unique = Array.from(new Set(parts));
  return unique.length > 0 ? unique.join(MERGED_CHECK_SEPARATOR) : undefined;
}

/** One open row and primary action per resolution destination. */
function mergeUnmetChecksByDestination(
  checks: BatchHealthCheck[],
): BatchHealthCheck[] {
  const merged: BatchHealthCheck[] = [];
  const indexByDestination = new Map<string, number>();

  for (const check of checks) {
    if (check.status !== "unmet") {
      merged.push(check);
      continue;
    }
    const destination = resolutionDestination(check);
    const existingIndex = indexByDestination.get(destination);
    if (existingIndex === undefined) {
      indexByDestination.set(destination, merged.length);
      merged.push(check);
      continue;
    }

    const existing = merged[existingIndex];
    merged[existingIndex] = {
      ...existing,
      label: mergeCheckText(existing.label, check.label) ?? existing.label,
      requirementLabel:
        mergeCheckText(existing.requirementLabel, check.requirementLabel) ??
        existing.requirementLabel,
      unmetLabel:
        mergeCheckText(existing.unmetLabel, check.unmetLabel) ??
        existing.unmetLabel,
      whyDetail: mergeCheckText(existing.whyDetail, check.whyDetail),
      issueKey: [existing.issueKey ?? existing.key, check.issueKey ?? check.key]
        .join("+"),
      detail: mergeCheckText(existing.detail, check.detail),
      // Read only, a merged item states every side's fact or none: a bare detail may hold a repair step.
      readOnlyDetail: (existing.readOnlyDetail || check.readOnlyDetail) && batchHealthReadOnlyFact(existing) && batchHealthReadOnlyFact(check)
        ? mergeCheckText(batchHealthReadOnlyFact(existing), batchHealthReadOnlyFact(check))
        : undefined,
      copy: existing.copy && check.copy ? {
        detail: mergeCheckText(existing.copy.detail, check.copy.detail),
        instruction: mergeCheckText(existing.copy.instruction, check.copy.instruction),
        // A side with only a repair step contributes its fact; one with a detail already is one.
        ...(existing.copy.readOnlyDetail || check.copy.readOnlyDetail ? { readOnlyDetail: mergeCheckText(
          existing.copy.readOnlyDetail ?? existing.copy.detail, check.copy.readOnlyDetail ?? check.copy.detail) } : {}),
      } : undefined,
      affectedRecords: mergeAffectedRecords(
        existing.affectedRecords,
        check.affectedRecords,
      ),
    };
  }
  return merged;
}

function entityReadinessChecks(facts: BatchHealthFacts): BatchHealthCheckBase[] {
  if (facts.entityReadinessGaps.length === 0) {
    return [{
      key: "entityReadiness",
      label: ENTITY_READINESS_LABEL,
      status: "met",
      detail: "No entity field gaps detected for submission.",
    }];
  }
  const issues = facts.entityReadinessIssues;
  if (issues && issues.length > 0) {
    return issues.map((issue) => {
      // A count of records, no repair step: read only states it too.
      const detail = `${issue.affectedRecords.length} ${issue.affectedRecords.length === 1 ? "record needs" : "records need"} attention`;
      return {
      key: "entityReadiness",
      issueKey: issue.key,
      label: ENTITY_READINESS_LABEL,
      requirementLabel: issue.label,
      unmetLabel: entityFieldUnmetLabel(issue.label),
      status: "unmet",
      detail,
      readOnlyDetail: detail,
      fixTarget: issue.fixTarget,
      affectedRecords: issue.affectedRecords,
    } satisfies BatchHealthCheckBase;
    });
  }
  const suffix =
    facts.entityReadinessGaps.length > ENTITY_READINESS_PREVIEW_LIMIT
      ? ", ..."
      : "";
  return [{
    key: "entityReadiness",
    label: ENTITY_READINESS_LABEL,
    status: "unmet",
    detail: `Missing: ${facts.entityReadinessGaps
      .slice(0, ENTITY_READINESS_PREVIEW_LIMIT)
      .join(", ")}${suffix}`,
  }];
}

/**
 * Lineage blockers with exact-list repair links become one check per kind:
 * the fact with a count (the coded fact for one record) and the repair step once.
 * Customer location blockers without an order retain their per-record checks.
 */
function submissionChecks(facts: BatchHealthFacts): BatchHealthCheckBase[] {
  const lineageChecks: BatchHealthCheckBase[] = [];
  const counted = new Map<SubmissionLineageBlocker["kind"], SubmissionLineageBlocker[]>();
  for (const blocker of facts.submissionLineageBlockers ?? []) {
    if (isCountedSubmissionBlocker(blocker)) {
      counted.set(blocker.kind, [...(counted.get(blocker.kind) ?? []), blocker]);
      continue;
    }
    lineageChecks.push({
      key: blocker.fixTarget === "feedstocks" ? "transport" : "entityReadiness",
      issueKey: `submission-${blocker.fixTarget}`,
      label: "Submission requirements complete",
      requirementLabel: SUBMISSION_BLOCKERS_LABEL,
      unmetLabel: SUBMISSION_BLOCKERS_LABEL,
      status: "unmet",
      detail: blocker.detail,
      readOnlyDetail: blocker.fact,
      fixTarget: blocker.fixTarget,
      affectedRecords: [{ ...blocker.record, missing: [blocker.detail] }],
    });
  }
  for (const group of counted.values()) {
    const [first] = group;
    const fact = submissionBlockerGroupFact(group);
    const differentRepairs = first.kind === "deliveryVehicle" && group.some(member => member.instruction !== first.instruction);
    const instruction = differentRepairs ? "Review the affected deliveries." : first.instruction;
    lineageChecks.push({
      key: first.fixTarget === "feedstocks" ? "transport" : "entityReadiness",
      issueKey: `submission-${first.fixTarget}`,
      label: "Submission requirements complete",
      requirementLabel: SUBMISSION_BLOCKERS_LABEL,
      unmetLabel: SUBMISSION_BLOCKERS_LABEL,
      status: "unmet",
      detail: blockerMessage(fact, instruction).message,
      copy: { detail: fact, instruction },
      readOnlyDetail: fact,
      fixTarget: first.fixTarget,
      affectedRecords: mergeAffectedRecords(undefined, group.map((member) => ({ ...member.record, missing: [differentRepairs ? member.detail : member.fact] }))),
    });
  }
  const blockers = facts.durabilityConfigurationBlockers ?? [];
  if (blockers.length > 0) lineageChecks.push({
    key: "entityReadiness",
    issueKey: "submission-batchDetails",
    label: "Submission requirements complete",
    requirementLabel: SUBMISSION_BLOCKERS_LABEL,
    unmetLabel: SUBMISSION_BLOCKERS_LABEL,
    status: "unmet",
    detail: [...new Set(blockers)].join(MERGED_CHECK_SEPARATOR),
    readOnlyDetail: uniqueFacts(facts.durabilityConfigurationFacts),
    fixTarget: "batchDetails",
  });
  return lineageChecks;
}

/**
 * Folds a batch's data-completeness facts into one verdict + an itemised
 * checklist. A batch is "ready" (selectable into a removal) when no `unmet`
 * check remains — carbon inputs, production lineage, transport-leg presence, and
 * the batch's own entity certifier fields all gate selection, so the wizard only
 * ever offers a batch that can actually be certified. Only `skipped` checks
 * (transport when facility setup isn't done — the wizard surfaces that gap
 * separately) are non-blocking. Facility-level concerns that aren't a single
 * batch's data (project mapping, template resolution, cross-batch transport
 * uniformity) live in `deriveRemovalReadiness`, not here.
 */
export function deriveBatchHealth(facts: BatchHealthFacts): BatchHealth {
  const advisories = facts.entryCorrections?.flatMap((state) => (state.message || state.correction?.windowOpen) && state.removalId
    ? [{ message: state.message ?? RETURNED_BY_ISOMETRIC_LABEL, fixTarget: "removal" as const, removalId: state.removalId, removalCode: state.removalCode }] : []) ?? [];
  const emissionIssues = new Map(facts.emissionLines
    ?.filter((line) => line.blocker?.fixTarget === "emissions")
    .map((line) => [line.componentId, line]));
  const emissionDetails = [...emissionIssues.values()].map(emissionCheckDetail);
  const emissionCopies = emissionDetails.map((detail) => detail.copy);
  const emissionCopy = emissionCopies.every((copy) => copy != null) ? {
    detail: emissionCopies.map((copy) => copy.detail).filter(Boolean).join(" ") || undefined,
    instruction: emissionCopies.map((copy) => copy.instruction).filter(Boolean).join(" ") || undefined,
  } : undefined;
  const linesToDecide = new Set(facts.undecidedLineIds).size;
  const pinBlockers = (facts.templateBlockers ?? []).filter(
    (blocker) => removalTemplateBlockerDestination(blocker.code) === "templateSetup",
  );
  const onlyUnpinned = pinBlockers.length > 0 &&
    pinBlockers.every((blocker) => blocker.code === "unpinnedTemplate");
  // Batch health keeps its blockers (template blockers only); the shared
  // undecided set only names the count, so batch selection is unchanged.
  const templateBlockers = facts.templateBlockers ?? [];
  const checks = mergeUnmetChecksByDestination(
    [
      // A pin problem is fixed on the batch; a line problem in the template review.
      ...templateBlockers.map((blocker): BatchHealthCheckBase => {
        const fixTarget = templateLineFixTarget(blocker);
        const key = fixTarget === "templateSetup" ? "templateSet" : "templateLines";
        return {
          key, label: CERT_REQUIREMENT_META[key].requirementLabel, status: "unmet",
          detail: blocker.message, fixTarget,
          // The title "No Removal template chosen" already states the unpinned fact.
          copy: blocker.code === "unpinnedTemplate" && onlyUnpinned && blocker.copy
            ? { instruction: blocker.copy.instruction } : blocker.copy,
          unmetLabel: key === "templateLines"
            ? templateLinesUnmetLabel(fixTarget === "templateLineReview" ? linesToDecide : 0, [blocker.code])
            : onlyUnpinned ? NO_REMOVAL_TEMPLATE_LABEL : CERT_REQUIREMENT_META.templateSet.unmetLabel,
          // Only the check whose label counts the lines carries the count.
          ...(fixTarget === "templateLineReview" && linesToDecide > 0 ? { linesToDecide } : {}),
        };
      }),
      ...(facts.emissionLines != null ? [{
        key: "emissions" as const, label: "Emissions", fixTarget: "emissions" as const,
        status: emissionIssues.size ? "unmet" as const : "met" as const,
        ...([...emissionIssues.values()].some(line => line.blocker?.code === "lineMissingEvidence") &&
          [...emissionIssues.values()].every(line => line.state === "missingEvidence")
          ? { unmetLabel: EMISSION_LINE_STATE_LABELS.missingEvidence } : {}),
        detail: emissionDetails.map((detail) => detail.message).join(" ") || undefined,
        ...(emissionIssues.size && emissionCopy ? { copy: emissionCopy } : {}),
      }] : []),
      // Template line blockers (no source, unassigned, not set up) are
      // facility-level and stay in Removal readiness, like the rest of coverage.
      carbonCheck(facts),
      ...facilityEmissionsChecks(facts),
      feedstockTypeMappingCheck(facts),
      productionCheck(facts),
      ...transportCheck(facts),
      ...entityReadinessChecks(facts),
      ...submissionChecks(facts),
    ].map(withRequirementMeta),
  );
  const issueCount = checks.filter((c) => c.status === "unmet").length;
  return {
    state: issueCount > 0 ? "incomplete" : "ready",
    issueCount,
    checks,
    advisories,
    removalCorrections: facts.entryCorrections?.flatMap((state) => state.correction ? [state.correction] : []) ?? [],
    warnings: facts.warnings ?? [],
    documentWarnings: facts.documentWarnings ?? [],
  };
}

/** The lines-to-decide count behind the batch's Components decided check, or 0. One source with the check's label. */
export function batchLinesToDecide(health: BatchHealth | undefined | null): number {
  return health?.checks.find((check) => check.status === "unmet" && check.linesToDecide)?.linesToDecide ?? 0;
}

// Attach the one plain-language requirement label (+ why) every readiness
// surface renders — the same string on the batch page and in the removal
// wizard, so a batch's gaps can never read one way in one place and another in
// the other.
function withRequirementMeta(check: BatchHealthCheckBase): BatchHealthCheck {
  const meta = CERT_REQUIREMENT_META[check.key];
  return {
    ...check,
    requirementLabel: check.requirementLabel ?? meta.requirementLabel,
    unmetLabel: check.unmetLabel ?? meta.unmetLabel,
    whyDetail: meta.whyDetail,
  };
}
