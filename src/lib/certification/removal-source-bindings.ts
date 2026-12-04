import { acceptsDeliveryVehicle, disjointDeliveryOwners } from "./delivery-vehicle-types";
import type { LineFileEvidence } from "./emission-line-file-evidence";
import { automaticSourceAvailable, catalogSourceForRole } from "@/lib/isometric/template-observations/catalog-sources";
import { carriedEntrySourceDescription, type CarriedEntryNote } from "./emission-entry-carry-copy";
import { isInFrozenEntrySet } from "./removal-entry-snapshot";
import { EmissionEntryEvidenceError } from "./emission-entry-evidence-error";
import { EMISSION_LINE_FILE_CHANGED, EMISSION_ENTRY_FILE_MISMATCH } from "./emission-entry-messages";
import type { RemovalEntryContributions } from "./removal-emission-contributions";
import { effectiveContract, type LineContract, type LineSources } from "@/lib/isometric/template-observations/line-sources";
import { payloadHash } from "@/lib/isometric/utils/payload-hash";
import type { IsometricGhgEntryTemplate } from "@/lib/isometric";
import { SafeError } from "@/lib/errors";
import {
  normalizeComponentDisplayName,
  type NomaEvidenceRole,
  type ComponentEvidenceRole,
} from "@/lib/isometric/semantic-binding-catalog";
import {
  projectDurabilityLedgerInputKeys,
  projectEvidenceTargets,
  type EvidenceIntendedTarget,
} from "@/lib/isometric/semantic-binding-projections";
import {
  isSequestrationBlueprintFamily,
  isStorageBlueprintKey,
} from "@/lib/isometric/storage-blueprints";
import {
  APPLICATION_BOUNDARY_LOGBOOK_UNCONDITIONAL_DOCUMENT_TYPES,
  isApplicationBoundaryLogbookEvidenceType,
} from "@/lib/certification/application-evidence";
import { TRANSPORT_EVIDENCE_LEDGER_KIND } from "./evidence-ledger/types";
import { DURABILITY_EVIDENCE_LEDGER_KIND } from "./evidence-ledger/durability-types";

export type { NomaEvidenceRole };

export interface RemovalSourceLineage {
  entityType: string;
  entityId: string;
  entityLabel: string;
}

/** A Source's intended registry input, projected from the catalog's evidence targets. */
export type RemovalSourceIntendedTarget = EvidenceIntendedTarget | {
  kind: "explicit";
  componentId: string;
  inputKey: string;
};

export interface ClassifiedRemovalSource {
  transportComponentId?: string;
  lineFile?: { creditBatchId: string; anchorVersion: number };
  carriedEntry?: Pick<CarriedEntryNote, "creditBatchCode" | "occurredOn">;
  nomaRole: NomaEvidenceRole;
  nomaRoleLabel: string;
  lineage: RemovalSourceLineage;
  intendedTarget: RemovalSourceIntendedTarget;
  /** One generated PDF can evidence several exact registry inputs. */
  additionalIntendedTargets?: RemovalSourceIntendedTarget[];
  mappingRevision: string;
}

interface CandidateDocumentFacts {
  documentType: string;
  metadata: unknown;
  lineage: RemovalSourceLineage;
  removalId?: string;
}

interface SourceBindingRule {
  nomaRole: NomaEvidenceRole;
  nomaRoleLabel: string;
  intendedTarget: EvidenceIntendedTarget;
  additionalIntendedTargets?: EvidenceIntendedTarget[];
}

export interface RemovalEvidenceTargetLookup {
  groupKey: string;
  componentBlueprintKey: string;
  componentDisplayName?: string;
  lineContract?: LineContract;
  inputKey: string;
}

export interface OptionalRemovalEvidenceTarget
  extends RemovalEvidenceTargetLookup {
  nomaRoleLabel: string;
}

const EVIDENCE_TARGETS = projectEvidenceTargets();

function sourceBindingRule(
  nomaRole: Exclude<NomaEvidenceRole, "durability_evidence_ledger" | ComponentEvidenceRole>,
  nomaRoleLabel: string,
): SourceBindingRule {
  const [intendedTarget, ...additionalIntendedTargets] =
    EVIDENCE_TARGETS[nomaRole] ?? [];
  if (!intendedTarget) {
    throw new Error(`Noma evidence role "${nomaRole}" targets no catalog input`);
  }
  return additionalIntendedTargets.length > 0
    ? { nomaRole, nomaRoleLabel, intendedTarget, additionalIntendedTargets }
    : { nomaRole, nomaRoleLabel, intendedTarget };
}

// The targets come from the semantic binding catalog's evidence declarations;
// this table only names each role.
const SOURCE_BINDING_RULES = {
  labReport: sourceBindingRule("lab_report", "Sample lab report"),
  inventory: sourceBindingRule("inventory", "Inventory"),
  feedstockBillOfLading: sourceBindingRule(
    "feedstock_bill_of_lading",
    "Feedstock bill of lading",
  ),
  deliveryBillOfLading: sourceBindingRule(
    "delivery_bill_of_lading",
    "Delivery bill of lading",
  ),
  transportEvidenceLedger: sourceBindingRule(
    "transport_evidence_ledger",
    "Transport evidence ledger",
  ),
} as const satisfies Record<string, SourceBindingRule>;

// Historical deprecated 1,000-year removals target `carbon_contents`; it stays
// listed so old remote records remain classifiable without making the
// deprecated component eligible for a newly configured template.
const DURABILITY_LEDGER_TARGETS = projectDurabilityLedgerInputKeys();

/**
 * Every key a persisted Source target may carry. Snapshot readers validate
 * stored candidates against this vocabulary.
 */
export const REMOVAL_SOURCE_TARGET_VOCABULARY = (() => {
  const targets = [
    ...Object.values(SOURCE_BINDING_RULES).flatMap(
      (rule: SourceBindingRule) => [
        rule.intendedTarget,
        ...(rule.additionalIntendedTargets ?? []),
      ],
    ),
  ];
  const unique = (values: string[]) => [...new Set(values)];
  const ordinary = targets.filter((target) => target.kind === "ordinary");
  return {
    sequestrationInputKeys: unique([
      ...targets
        .filter((target) => target.kind === "sequestration")
        .map((target) => target.inputKey),
      ...Object.values(DURABILITY_LEDGER_TARGETS).flat(),
    ]),
    ordinaryGroupKeys: unique(ordinary.map((target) => target.groupKey)),
    ordinaryBlueprintKeys: unique(ordinary.map((target) => target.componentBlueprintKey)),
    ordinaryInputKeys: unique(ordinary.map((target) => target.inputKey)),
  };
})();

// Bump whenever the immutable plan is materialized differently on registry
// Datapoints. This makes the semantic submission hash supersede an already
// submitted Removal whose target list is unchanged but whose wire attachment
// behavior was corrected.
const SOURCE_BINDING_MATERIALIZATION_REVISION = 6;

export const SOURCE_BINDING_MAPPING_REVISION = payloadHash({
  rules: SOURCE_BINDING_RULES,
  durabilityLedgerTargets: DURABILITY_LEDGER_TARGETS,
  materializationRevision: SOURCE_BINDING_MATERIALIZATION_REVISION,
  explicitLineRole: { role: "emission_line_file", targetKeys: ["componentId", "inputKey"] },
  explicitEntryRole: { role: "emission_entry", targetKeys: ["componentId", "inputKey"] },
});

function durabilityLedgerBinding(
  lineage: RemovalSourceLineage,
  durabilityOption: unknown,
): ClassifiedRemovalSource | null {
  if (durabilityOption !== "1000_year" && durabilityOption !== "200_year") {
    return null;
  }
  const targets = DURABILITY_LEDGER_TARGETS[durabilityOption].map(
    (inputKey): RemovalSourceIntendedTarget => ({
      kind: "sequestration",
      groupKey: "co2-stored",
      inputKey,
      optionalInTemplate: true,
    }),
  );
  const [intendedTarget, ...additionalIntendedTargets] = targets;
  if (!intendedTarget) return null;
  return {
    nomaRole: "durability_evidence_ledger",
    nomaRoleLabel: "Durability evidence ledger",
    lineage,
    intendedTarget,
    additionalIntendedTargets,
    mappingRevision: SOURCE_BINDING_MAPPING_REVISION,
  };
}

function metadataRecord(value: unknown): Record<string, unknown> {
  return value !== null && !Array.isArray(value) && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * Classifies the three operator evidence mappings plus noma's generated
 * transport and durability ledgers. The operational document type remains a
 * separate fact. Every application-boundary logbook evidence subtype maps to
 * the Inventory Noma role because that role identifies the registry
 * product-mass target, not the operator's evidence subtype.
 */
export function classifyRemovalSourceCandidate(
  facts: CandidateDocumentFacts,
): ClassifiedRemovalSource | null {
  const { lineage } = facts;
  // A GIS boundary supports the Application's storage-area evidence. The
  // Classifying this file here would falsely attach it to product mass. Keep
  // it out of registry Source candidates until the Application model can
  // identify the one active boundary document and exclude replaced uploads.
  //
  // This is a FORWARD guard: it preserves today's behaviour rather than
  // changing it, because `src/schemas/documents.ts` currently refuses the
  // metadata that would let a `gis_boundary` reach the logbook branch below.
  // It exists so the exclusion survives if that schema later widens.
  if (
    lineage.entityType === "application" &&
    facts.documentType === "gis_boundary"
  ) {
    return null;
  }

  let rule: SourceBindingRule | null = null;
  const metadata = metadataRecord(facts.metadata);
  const logbookEvidenceType = metadata.logbookEvidenceType;
  const isCurrentRemovalLedger =
    lineage.entityType === "credit_batch" &&
    facts.documentType === "pdf" &&
    typeof facts.removalId === "string" &&
    metadata.removalId === facts.removalId;
  const isApplicationBoundaryLogbook =
    lineage.entityType === "application" &&
    (isApplicationBoundaryLogbookEvidenceType(logbookEvidenceType) ||
      APPLICATION_BOUNDARY_LOGBOOK_UNCONDITIONAL_DOCUMENT_TYPES.some(
        (documentType) => documentType === facts.documentType,
      ));

  if (isApplicationBoundaryLogbook) {
    rule = SOURCE_BINDING_RULES.inventory;
  } else if (
    lineage.entityType === "sample" &&
    facts.documentType === "lab_report"
  ) {
    rule = SOURCE_BINDING_RULES.labReport;
  } else if (
    lineage.entityType === "feedstock" &&
    facts.documentType === "bill_of_lading"
  ) {
    rule = SOURCE_BINDING_RULES.feedstockBillOfLading;
  } else if (
    lineage.entityType === "delivery" &&
    facts.documentType === "bill_of_lading"
  ) {
    rule = SOURCE_BINDING_RULES.deliveryBillOfLading;
  } else if (
    isCurrentRemovalLedger &&
    metadata.kind === TRANSPORT_EVIDENCE_LEDGER_KIND
  ) {
    rule = SOURCE_BINDING_RULES.transportEvidenceLedger;
    if (metadata.componentId !== undefined || metadata.groupKey !== undefined) {
      if (typeof metadata.componentId !== "string" || !metadata.componentId) return null;
      const intendedTarget = EVIDENCE_TARGETS.transport_evidence_ledger?.find(target => target.groupKey === metadata.groupKey);
      if (!intendedTarget) return null;
      return { nomaRole: rule.nomaRole, nomaRoleLabel: rule.nomaRoleLabel, lineage, intendedTarget,
        transportComponentId: metadata.componentId, mappingRevision: SOURCE_BINDING_MAPPING_REVISION };
    }
    // A frozen pre-component candidate retains its historical targets until regeneration.
  } else if (
    isCurrentRemovalLedger &&
    metadata.kind === DURABILITY_EVIDENCE_LEDGER_KIND
  ) {
    return durabilityLedgerBinding(lineage, metadata.durabilityOption);
  }

  return rule
    ? {
        ...rule,
        lineage,
        mappingRevision: SOURCE_BINDING_MAPPING_REVISION,
      }
    : null;
}

export function buildRemovalSourceDescription(
  binding: ClassifiedRemovalSource,
): string;
export function buildRemovalSourceDescription(
  binding: null,
  lineageEntityLabel: string,
): string;
export function buildRemovalSourceDescription(
  binding: ClassifiedRemovalSource | null,
  lineageEntityLabel: string,
): string;
export function buildRemovalSourceDescription(
  binding: ClassifiedRemovalSource | null,
  lineageEntityLabel?: string,
): string {
  return binding
    ? `Noma role: ${binding.nomaRoleLabel}. Lineage: ${binding.lineage.entityLabel}${binding.carriedEntry ? `, ${carriedEntrySourceDescription(binding.carriedEntry)}` : ""}.`
    : `Supporting evidence for ${lineageEntityLabel}.`;
}

export interface SourceBindingCandidate {
  documentId: string;
  sourceId: string;
  binding: ClassifiedRemovalSource;
}

export interface RemovalSourceBindingPlanEntry {
  lineFile?: { creditBatchId: string; anchorVersion: number };
  documentId: string;
  sourceId: string;
  nomaRole: NomaEvidenceRole;
  lineage: RemovalSourceLineage;
  intendedTarget: {
    kind: EvidenceIntendedTarget["kind"];
    groupKey: string;
    componentId: string;
    componentBlueprintKey: string;
    inputKey: string;
    /** Credit batches whose measurement-sample datapoints this Source targets. */
    creditBatchIds: string[];
  };
  mappingRevision: string;
}

// Lookup only: projected targets are hashed and persisted unchanged.
function targetAutomaticSource(target: EvidenceIntendedTarget) {
  if (target.kind !== "ordinary") return undefined;
  return catalogSourceForRole(target.componentBlueprintKey, target.inputKey, target.groupKey, target.componentDisplayName);
}

function targetSourceAvailable(target: EvidenceIntendedTarget): boolean {
  const source = targetAutomaticSource(target);
  return !source || automaticSourceAvailable(source);
}

function matchesIntendedComponent(
  blueprintKey: string,
  contract: LineContract | undefined,
  target: EvidenceIntendedTarget,
): boolean {
  if (!targetSourceAvailable(target)) return false;
  const source = targetAutomaticSource(target);
  return target.kind === "sequestration"
    ? isStorageBlueprintKey(blueprintKey)
    : blueprintKey === target.componentBlueprintKey &&
        (target.componentDisplayName === undefined ||
          (source !== undefined && contract !== undefined && effectiveContract(contract).scope === "operating" && effectiveContract(contract).automaticSource === source));
}

/**
 * Read-only description of the evidence roles that can land on one template
 * input. The submission planner and the template diagnostic both walk the
 * same SOURCE_BINDING_RULES table through this function, so adding a new
 * evidence binding cannot leave the diagnostic with a second shadow map.
 */
export function removalEvidenceRoleLabelsForTarget(
  target: RemovalEvidenceTargetLookup,
): string[] {
  const labels = new Set<string>();
  const rules: readonly SourceBindingRule[] = Object.values(
    SOURCE_BINDING_RULES,
  );
  for (const rule of rules) {
    const intendedTargets = [
      rule.intendedTarget,
      ...(rule.additionalIntendedTargets ?? []),
    ];
    if (
      intendedTargets.some(
        (intendedTarget) =>
          intendedTarget.groupKey === target.groupKey &&
          intendedTarget.inputKey === target.inputKey &&
          matchesIntendedComponent(
            target.componentBlueprintKey,
            target.lineContract,
            intendedTarget,
          ),
      )
    ) {
      labels.add(rule.nomaRoleLabel);
    }
  }

  if (
    target.groupKey === "co2-stored" &&
    isSequestrationBlueprintFamily(target.componentBlueprintKey) &&
    Object.values(DURABILITY_LEDGER_TARGETS).some((inputKeys) =>
      (inputKeys as readonly string[]).includes(target.inputKey),
    )
  ) {
    labels.add("Durability evidence ledger");
  }

  return [...labels].sort();
}

/** Optional evidence targets declared by the production binding plan. */
export function listOptionalRemovalEvidenceTargets(): OptionalRemovalEvidenceTarget[] {
  const targets = new Map<
    string,
    OptionalRemovalEvidenceTarget & { requiredElsewhere: boolean }
  >();
  const rules: readonly SourceBindingRule[] = Object.values(
    SOURCE_BINDING_RULES,
  );
  for (const rule of rules) {
    for (const target of [
      rule.intendedTarget,
      ...(rule.additionalIntendedTargets ?? []),
    ]) {
      if (target.kind !== "ordinary" || !targetSourceAvailable(target)) continue;
      const key = [
        target.groupKey,
        target.componentBlueprintKey,
        normalizeComponentDisplayName(target.componentDisplayName),
        target.inputKey,
      ].join("::");
      const existing = targets.get(key);
      targets.set(key, {
        groupKey: target.groupKey,
        componentBlueprintKey: target.componentBlueprintKey,
        componentDisplayName: target.componentDisplayName,
        inputKey: target.inputKey,
        nomaRoleLabel: existing
          ? `${existing.nomaRoleLabel}, ${rule.nomaRoleLabel}`
          : rule.nomaRoleLabel,
        requiredElsewhere:
          existing?.requiredElsewhere === true || !target.optionalInTemplate,
      });
    }
  }
  return [...targets.values()]
    .filter((target) => !target.requiredElsewhere)
    .map((target) => ({
      groupKey: target.groupKey,
      componentBlueprintKey: target.componentBlueprintKey,
      componentDisplayName: target.componentDisplayName,
      inputKey: target.inputKey,
      nomaRoleLabel: target.nomaRoleLabel,
    }));
}

/**
 * Resolves semantic targets onto the exact template component IDs that will
 * consume their Datapoints. Ambiguous or missing targets fail closed.
 */
export function buildRemovalSourceBindingPlan(args: {
  candidates: SourceBindingCandidate[];
  removalId?: string;
  entryContributions?: Pick<RemovalEntryContributions, "manifest" | "entrySet">;
  lineFileEvidence?: readonly LineFileEvidence[];
  lineSources?: LineSources;
  template: IsometricGhgEntryTemplate;
  applicationIdsByCreditBatchId: Map<string, string[]>;
  sampleIdsByCreditBatchId?: Map<string, string[]>;
  /** Delivery transport evidence uses this map to resolve its batch scope. */
  countedDeliveryComponents?: ReadonlyMap<string, string>;
  deliveryVehicleTypes?: ReadonlyMap<string, string | null>;
  deliveryIdsByCreditBatchId?: Map<string, string[]>;
}): RemovalSourceBindingPlanEntry[] {
  const countedOwners = new Set(args.countedDeliveryComponents?.values());
  return args.candidates
    .flatMap(({ documentId, sourceId, binding }) => {
      const targets = [
        binding.intendedTarget,
        ...(binding.additionalIntendedTargets ?? []),
      ];
      return targets.flatMap((target): RemovalSourceBindingPlanEntry[] => {
        if (target.kind === "explicit") {
          const matches = args.template.groups.flatMap((group) =>
            group.components.filter((component) => component.id === target.componentId &&
              component.inputs.some((input) => input.input_key === target.inputKey && input.type === "monitored"))
              .map((component) => ({ group, component })),
          );
          if (binding.nomaRole === "emission_line_file") {
            const files = args.lineFileEvidence?.filter(file => file.anchorId === binding.lineage.entityId &&
              file.documentId === documentId && file.componentId === target.componentId && file.inputKey === target.inputKey &&
              file.creditBatchId === binding.lineFile?.creditBatchId && file.anchorVersion === binding.lineFile?.anchorVersion) ?? [];
            if (binding.lineage.entityType !== "emission_line" || matches.length !== 1 || files.length !== 1) {
              throw new SafeError(EMISSION_LINE_FILE_CHANGED);
            }
            const { group, component } = matches[0];
            return [{ documentId, sourceId, nomaRole: binding.nomaRole, lineage: binding.lineage, lineFile: binding.lineFile,
              intendedTarget: { kind: "ordinary", groupKey: group.key, componentId: component.id,
                componentBlueprintKey: component.blueprint_key, inputKey: target.inputKey, creditBatchIds: [] },
              mappingRevision: binding.mappingRevision }];
          }
          const contribution = args.entryContributions?.manifest.find((input) =>
            input.componentId === target.componentId && input.inputKey === target.inputKey);
          const entries = contribution?.entries.filter((entry) =>
            entry.entryId === binding.lineage.entityId && entry.kind === "value" &&
            entry.evidenceDocumentIds.includes(documentId) &&
            isInFrozenEntrySet(entry, args.entryContributions?.entrySet)) ?? [];
          if (binding.nomaRole !== "emission_entry" || binding.lineage.entityType !== "emission_entry" ||
            matches.length !== 1 || entries.length !== 1) {
            throw new EmissionEntryEvidenceError(EMISSION_ENTRY_FILE_MISMATCH, {
              componentId: target.componentId, inputKey: target.inputKey,
              entryId: binding.lineage.entityId, documentId,
            });
          }
          const { group, component } = matches[0];
          return [{ documentId, sourceId, nomaRole: binding.nomaRole, lineage: binding.lineage,
            intendedTarget: { kind: "ordinary" as const, groupKey: group.key, componentId: component.id,
              componentBlueprintKey: component.blueprint_key, inputKey: target.inputKey, creditBatchIds: [] },
            mappingRevision: binding.mappingRevision }];
        }
        if (binding.nomaRole === "emission_line_file") throw new SafeError("A component file must target its exact input.");
        if (binding.nomaRole === "emission_entry") {
          throw new EmissionEntryEvidenceError(EMISSION_ENTRY_FILE_MISMATCH, {
            inputKey: target.inputKey, entryId: binding.lineage.entityId, documentId,
          });
        }
        const source = targetAutomaticSource(target);
        // Only trips counted in this Removal contribute delivery bills.
        if (source === "delivery-transport" && binding.lineage.entityType === "delivery" &&
            args.deliveryVehicleTypes && !args.deliveryVehicleTypes.has(binding.lineage.entityId)) return [];
        const includesFrozenOwners = source === "delivery-transport" && countedOwners.size > 0;
        const frozenTarget = source === "delivery-transport" && binding.lineage.entityType === "delivery"
          ? args.countedDeliveryComponents?.get(binding.lineage.entityId) : undefined;
        let matchingComponents = args.template.groups
          .filter((group) => group.key === target.groupKey)
          .flatMap((group) => group.components)
          .filter(
            (component) =>
              matchesIntendedComponent(
                component.blueprint_key,
                args.lineSources?.[component.id],
                target,
              ) &&
              component.inputs.some(
                (input) => input.input_key === target.inputKey,
              ),
          );
        if (binding.nomaRole === "transport_evidence_ledger" && binding.transportComponentId) {
          matchingComponents = matchingComponents.filter(component => component.id === binding.transportComponentId);
        }
        if (matchingComponents.length > 1 && source) {
          matchingComponents = matchingComponents.filter((component) => {
            const contract = args.lineSources?.[component.id];
            return (includesFrozenOwners && countedOwners.has(component.id)) || (contract && effectiveContract(contract).automaticSource === source);
          });
        }
        const splitDelivery = source === "delivery-transport" && matchingComponents.length > 0 &&
          matchingComponents.every(component => args.lineSources?.[component.id]?.vehicleTypes) &&
          disjointDeliveryOwners(matchingComponents.map(component => args.lineSources![component.id]));
        if (frozenTarget) {
          matchingComponents = matchingComponents.filter(component => component.id === frozenTarget);
        } else if ((splitDelivery || includesFrozenOwners) && binding.lineage.entityType === "delivery") {
          const vehicleType = args.deliveryVehicleTypes?.get(binding.lineage.entityId) ?? null;
          matchingComponents = matchingComponents.filter(component =>
            args.lineSources?.[component.id]?.automaticSource === "delivery-transport" && acceptsDeliveryVehicle(args.lineSources[component.id].vehicleTypes, vehicleType));
        }
        const sharedDeliveryLedger = (splitDelivery || includesFrozenOwners) && binding.nomaRole === "transport_evidence_ledger";
        if (matchingComponents.length === 0 && target.optionalInTemplate) {
          return [];
        }
        if (!sharedDeliveryLedger && matchingComponents.length !== 1) {
          throw new SafeError(
            `Noma evidence role "${binding.nomaRole}" resolved ${matchingComponents.length} template targets for ` +
              `"${target.groupKey}/${target.inputKey}"; expected exactly one.`,
          );
        }
        const creditBatchIds =
          target.kind === "sequestration"
            ? binding.lineage.entityType === "credit_batch"
              ? [binding.lineage.entityId]
              : binding.lineage.entityType === "sample"
                ? Array.from(args.sampleIdsByCreditBatchId?.entries() ?? [])
                    .filter(([, sampleIds]) =>
                      sampleIds.includes(binding.lineage.entityId),
                    )
                    .map(([creditBatchId]) => creditBatchId)
                    .sort()
              : binding.lineage.entityType === "delivery"
                ? Array.from(args.deliveryIdsByCreditBatchId?.entries() ?? [])
                    .filter(([, deliveryIds]) =>
                      deliveryIds.includes(binding.lineage.entityId),
                    )
                    .map(([creditBatchId]) => creditBatchId)
                    .sort()
              : Array.from(args.applicationIdsByCreditBatchId.entries())
                  .filter(([, applicationIds]) =>
                    applicationIds.includes(binding.lineage.entityId),
                  )
                  .map(([creditBatchId]) => creditBatchId)
                  .sort()
            : [];
        if (target.kind === "sequestration" && creditBatchIds.length === 0) {
          throw new SafeError(
            `Source "${sourceId}" does not resolve to a Removal credit batch; its durability target is ambiguous.`,
          );
        }
        return matchingComponents.map(component => ({
            documentId,
            sourceId,
            nomaRole: binding.nomaRole,
            lineage: binding.lineage,
            intendedTarget: {
              kind: target.kind,
              groupKey: target.groupKey,
              componentId: component.id,
              componentBlueprintKey: component.blueprint_key,
              inputKey: target.inputKey,
              creditBatchIds,
            },
            mappingRevision: binding.mappingRevision,
        }));
      });
    })
    .sort((left, right) =>
      `${left.documentId}::${left.sourceId}::${left.intendedTarget.componentId}::${left.intendedTarget.inputKey}`.localeCompare(
        `${right.documentId}::${right.sourceId}::${right.intendedTarget.componentId}::${right.intendedTarget.inputKey}`,
      ),
    );
}

export function sourceIdsForDatapointTarget(
  plan: RemovalSourceBindingPlanEntry[],
  target: { componentId: string; inputKey: string },
): string[] {
  return Array.from(
    new Set(
      plan
        .filter(
          (entry) =>
            entry.intendedTarget.componentId === target.componentId &&
            entry.intendedTarget.inputKey === target.inputKey,
        )
        .map((entry) => entry.sourceId),
    ),
  ).sort();
}
