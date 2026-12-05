import { removalTemplatesSettingsHref, removalTemplateSetupHref } from "@/lib/certification/links";
import { displacedDeliveryComponent, displacedTripCopy, repairComponentsFromDefinition } from "@/lib/certification/certify-lineage-blockers";
import { listEmissionEntryDraftContenders } from "@/data-access/emission-entry-contenders";
import { batchComponentFileLocked } from "@/lib/certification/component-file-lock";
import { loadComponentFileReservations } from "@/data-access/component-file-reservations";
import { groupEmissionLineFiles } from "@/lib/certification/emission-line-file-facts";
import { listEmissionLineFilesForBatches } from "@/data-access/emission-line-files";
import { listDocumentUploadsForDocuments } from "@/data-access/certifier-document-uploads";
import { ISOMETRIC_PROVIDER } from "@/lib/isometric/utils/constants";
import { recordsNeedFile } from "@/lib/isometric/template-observations/file-policies";
import type { LateEntryFacts } from "@/lib/certification/late-entry-view";
import { mergeEntryCarryFacts } from "@/lib/certification/merge-entry-carry-facts";
import { loadBatchEmissionEntryCarry } from "@/data-access/emission-entry-carry";
import type { OrgContext } from "@/lib/auth/server";
import { listEmissionEntriesForBatches } from "@/data-access/emission-entries";
import { getLatestObservedComponentNames, getLatestTemplateObservations, getTemplateObservationsByIds } from "@/data-access/removal-template-observations";
import { loadBatchesEmissionAutomaticFacts } from "@/data-access/batch-emission-automatic-figures";
import { listEmissionLineCommentsForBatches } from "@/data-access/emission-line-comments";
import { deriveEmissionEntryFacts } from "@/lib/certification/emission-entry-facts";
import { deriveCo2eFactor } from "@/lib/isometric/template-observations/factor-emission";
import { catalogCandidates } from "@/lib/isometric/template-observations/catalog-sources";
import { canonicalDecimal, canonicalUnit } from "@/lib/isometric/template-observations/units";
import { deriveBatchEmissionLines } from "@/lib/certification/emission-lines";
import { withRemovedEntryComponents } from "@/lib/certification/emission-line-definition";
import { isEnrichmentComplete, validateLineSources } from "@/lib/isometric/template-observations";
import type { EntryObservation } from "@/lib/certification/emission-entry-rules";
import type { BatchEmissionAutomaticFacts, BatchEmissionLineFacts, CountedOnBatch, EntryOrigin } from "@/lib/certification/emission-lines";

export type BatchEmissionLinesResult =
  | { status: "ready"; lines: ReturnType<typeof buildBatchEmissionLines>; displacedTripGaps?: ReturnType<typeof displacedTripPreviewGaps>; storedEntries: StoredEntries }
  | { status: "blocked"; blocker: "unpinnedTemplate" | "templateNotFullyRead"; storedEntries: StoredEntries };

type StoredEntries = Awaited<ReturnType<typeof listEmissionEntriesForBatches>>;

/** Shared display read for an already authorized set of batches. */
export async function loadBatchesEmissionLines(
  ctx: OrgContext,
  batches: readonly { id: string; facilityId: string; removalTemplateId: string | null; productionEmissionsClaimedByRemovalId?: string | null; productionEmissionsClaimReservedBySubmissionId?: string | null }[],
  { comments = false, componentNames }: { comments?: boolean; componentNames?: "historical" } = {},
): Promise<Map<string, BatchEmissionLinesResult>> {
  if (!batches.length) return new Map();
  const ids = batches.map((batch) => batch.id);
  const templateIds = [...new Set(batches.flatMap((batch) => batch.removalTemplateId ? [batch.removalTemplateId] : []))];
  const [observations, storedEntries] = await Promise.all([
    getLatestTemplateObservations(ctx, "isometric", templateIds),
    listEmissionEntriesForBatches(ctx, ids),
  ]);
  const byTemplate = new Map(observations.map((observation) => [observation.externalTemplateId, observation]));
  // Missing observations block the batch; incomplete enrichment produces display lines with review blockers.
  const readyTemplates = new Map(batches.flatMap(batch => {
    const template = batch.removalTemplateId ? byTemplate.get(batch.removalTemplateId) : undefined;
    return template ? [[batch.id, template] as const] : [];
  }));
  const readyIds = [...readyTemplates.keys()];
  const byId = new Map(observations.map((observation) => [observation.id, observation]));
  const readyIdSet = new Set(readyIds);
  const previousIds = [...new Set(storedEntries.filter((entry) => readyIdSet.has(entry.creditBatchId))
    .map((entry) => entry.observationId))].filter((id) => !byId.has(id));
  const claimedReadyIds = batches.filter((batch) => readyIdSet.has(batch.id) && batch.productionEmissionsClaimedByRemovalId).map((batch) => batch.id);
  const [previous, automatic, storedComments, carryEntries, lineFiles, contenders, fileReservations] = await Promise.all([
    getTemplateObservationsByIds(ctx, previousIds),
    loadBatchesEmissionAutomaticFacts(ctx, readyIds, { useArchivedSubmission: true, templatesByBatch: Object.fromEntries(readyTemplates), excludeDisplacedTrips: true }),
    comments && readyIds.length ? listEmissionLineCommentsForBatches(ctx, readyIds) : [],
    loadBatchEmissionEntryCarry(ctx, readyIds),
    listEmissionLineFilesForBatches(ctx, readyIds),
    // Only a claimed batch can reopen through its claiming Removal's correction window.
    claimedReadyIds.length ? listEmissionEntryDraftContenders(ctx, claimedReadyIds, undefined, undefined, { savedOnly: true, forComponentFiles: true }) : [],
    loadComponentFileReservations(ctx, batches.flatMap(batch => batch.productionEmissionsClaimReservedBySubmissionId ? [batch.productionEmissionsClaimReservedBySubmissionId] : [])),
  ]);
  // A file Isometric already holds cannot be removed; the slot offers Replace for it instead.
  const claimedFileIds = lineFiles.flatMap((row) => row.document && claimedReadyIds.includes(row.anchor.creditBatchId) ? [row.document.id] : []);
  const sentDocumentIds = new Set((await listDocumentUploadsForDocuments(ctx, ISOMETRIC_PROVIDER, claimedFileIds)).map((upload) => upload.documentId));
  const carryByEntry = new Map(carryEntries.map(entry => [entry.id, entry]));
  for (const entry of carryEntries) if (entry.entryObservation) byId.set(entry.observationId, entry.entryObservation);
  for (const observation of previous) byId.set(observation.id, observation);
  const entriesByBatch = new Map<string, typeof storedEntries>();
  for (const entry of storedEntries) {
    const list = entriesByBatch.get(entry.creditBatchId) ?? [];
    list.push(entry);
    entriesByBatch.set(entry.creditBatchId, list);
  }
  const commentsByBatch = new Map<string, typeof storedComments>();
  for (const comment of storedComments) {
    const list = commentsByBatch.get(comment.creditBatchId) ?? [];
    list.push(comment);
    commentsByBatch.set(comment.creditBatchId, list);
  }
  const absentByTemplate = new Map<string, Set<string>>();
  if (componentNames === "historical") {
    for (const [batchId, template] of readyTemplates) {
      const trips = automatic[batchId]?.sentDeliveryTrips;
      if (!trips?.length) continue;
      const present = new Set(template.definition.groups.flatMap(group => group.components.map(component => component.id)));
      for (const { componentId } of trips) {
        if (present.has(componentId)) continue;
        const absent = absentByTemplate.get(template.externalTemplateId) ?? new Set<string>();
        absent.add(componentId);
        absentByTemplate.set(template.externalTemplateId, absent);
      }
    }
  }
  const historicalNames = new Map(await Promise.all([...absentByTemplate].map(async ([templateId, ids]) =>
    [templateId, await getLatestObservedComponentNames(ctx, ISOMETRIC_PROVIDER, templateId, [...ids])] as const)));
  return new Map(batches.map((batch): readonly [string, BatchEmissionLinesResult] => {
    const observation = readyTemplates.get(batch.id);
    const stored = entriesByBatch.get(batch.id) ?? [];
    if (!batch.removalTemplateId) return [batch.id, { status: "blocked", blocker: "unpinnedTemplate", storedEntries: stored }];
    if (!observation) return [batch.id, { status: "blocked", blocker: "templateNotFullyRead", storedEntries: stored }];
    const incoming = carryEntries.filter(entry => entry.creditBatchId !== batch.id && entry.carryingBatch?.creditBatchId === batch.id);
    const facts = deriveEmissionEntryFacts([...stored, ...incoming], observation, byId);
    const entries = mergeEntryCarryFacts(facts, carryEntries).map(entry => {
      const disposition = carryByEntry.get(entry.id);
      const carrier = disposition?.carryingBatch;
      const countedOn = carrier && carrier.creditBatchId !== batch.id ? carrier : undefined;
      const first = entry.values[0];
      // A pair of readings in unlike units has no scalar contribution unit: the display shows a bare 0.
      const contributionUnit = entry.total?.unit ?? (first && entry.values.every(value => value.unit === first.unit) ? first.unit : undefined);
      const contribution = { ...entry, countedOn, waitingAfterClaim: disposition?.waitingAfterClaim,
        total: (countedOn || disposition?.waitingAfterClaim) && contributionUnit ? { unit: contributionUnit, magnitude: "0" } : entry.total };
      return disposition && carrier?.creditBatchId === batch.id && entry.creditBatchId !== batch.id
        ? { ...contribution, carriedFromBatchId: entry.creditBatchId, carriedFromBatchCode: disposition.creditBatchCode }
        : contribution;
    });
    const recordsFileLocked = batchComponentFileLocked(batch, fileReservations, contenders);
    // A claimed batch that is not locked is open through its Removal's correction window.
    const recordsFileReplaceable = !!batch.productionEmissionsClaimedByRemovalId && !recordsFileLocked;
    const lines = buildBatchEmissionLines(observation, entries, byId, { ...automatic[batch.id], recordsFileLocked, recordsFileReplaceable },
      commentsByBatch.get(batch.id), groupEmissionLineFiles(lineFiles.filter(row => row.anchor.creditBatchId === batch.id)), sentDocumentIds);
    const displacedTripGaps = displacedTripPreviewGaps(observation, automatic[batch.id]?.sentDeliveryTrips, batch.facilityId, historicalNames.get(observation.externalTemplateId));
    // A delivery line the warning names has trips the preview leaves out: its empty state must not say "No deliveries yet".
    const displacedComponents = new Set(displacedTripGaps.map(gap => gap.componentId));
    const flagged = displacedComponents.size === 0 ? lines : lines.map(line => line.records?.source === "deliveries" && displacedComponents.has(line.componentId)
      ? { ...line, records: { ...line.records, displacedTrips: true } } : line);
    return [batch.id, { status: "ready", lines: flagged, storedEntries: stored, ...(displacedTripGaps.length > 0 && { displacedTripGaps }) }];
  }));
}

/** A delivery component that sent trips cannot take them any more: one gap per component, with where to fix it. */
export interface DisplacedTripGap {
  componentId: string;
  /** How many sent trips sit on the component. */
  tripCount: number;
  fact: string;
  instruction: string;
  /** The Check step of the Removal template setup when a vehicle can be mapped, Removal templates settings otherwise. */
  href: string;
  eligible: boolean;
}

export function displacedTripPreviewGaps(
  observation: EntryObservation, trips: BatchEmissionAutomaticFacts["sentDeliveryTrips"], facilityId: string, previousNames?: ReadonlyMap<string, string>,
): DisplacedTripGap[] {
  if (!trips?.length) return [];
  const byComponent = new Map<string, { codes: Set<string>; gap: NonNullable<ReturnType<typeof displacedDeliveryComponent>> }>();
  const components = repairComponentsFromDefinition(observation.definition);
  for (const { componentId, code } of trips) {
    const gap = displacedDeliveryComponent(componentId, observation.lineSources, components);
    if (!gap) continue;
    const group = byComponent.get(componentId) ?? { codes: new Set<string>(), gap };
    group.codes.add(code);
    byComponent.set(componentId, group);
  }
  return [...byComponent].map(([componentId, { codes, gap }]) => {
    const { fact, instruction } = displacedTripCopy({ codes: [...codes], ...gap, name: gap.component?.name || previousNames?.get(componentId) });
    const templateId = observation.externalTemplateId;
    const href = gap.eligible ? removalTemplateSetupHref(facilityId, { step: "check", templateId }) : removalTemplatesSettingsHref(facilityId);
    return { componentId, tripCount: codes.size, fact, instruction, href, eligible: gap.eligible };
  });
}

/** The same display derivation is used by the detail page and facility overview. */
export function buildBatchEmissionLines(
  observation: EntryObservation,
  entries: readonly (ReturnType<typeof deriveEmissionEntryFacts>[number] & LateEntryFacts & EntryOrigin & { waitingAfterClaim?: boolean; countedOn?: CountedOnBatch })[],
  previousObservations: ReadonlyMap<string, EntryObservation | null>,
  automaticFacts: BatchEmissionAutomaticFacts & Pick<BatchEmissionLineFacts, "recordsFileLocked" | "recordsFileReplaceable">,
  comments: Awaited<ReturnType<typeof listEmissionLineCommentsForBatches>> = [],
  lineFiles: NonNullable<BatchEmissionLineFacts["lineFiles"]> = [],
  sentDocumentIds: ReadonlySet<string> = new Set(),
) {
  const currentComponents = new Set(observation.definition.groups.flatMap((group) => group.components.map((component) => component.id)));
  const commentsByComponent = new Map(comments.map((comment) => [comment.componentId, comment]));
  const definition = withRemovedEntryComponents(observation.definition, entries, previousObservations);
  const problems = validateLineSources(observation.definition, observation.lineSources);
  const lines = deriveBatchEmissionLines({
    definition,
    lineSources: observation.lineSources,
    problems,
    enrichmentComplete: isEnrichmentComplete(observation.definition, observation.enrichment),
    ...automaticFacts,
    lineFiles,
    entries,
  });
  const assignedSources = new Set(lines.flatMap(({ componentId, contract }) =>
    currentComponents.has(componentId) && contract?.scope === "operating" && contract.automaticSource
      ? [contract.automaticSource] : [],
  ));
  return lines.map((line) => {
    const component = definition.groups
      .flatMap((group) => group.components)
      .find((component) => component.id === line.componentId)!;
    const inputShape = component.inputs
      .filter((input) => input.type === "monitored")
      .map((input) => {
        const enriched = observation.enrichment[component.id]?.[input.key];
        return {
          ...input,
          unit:
            enriched && !("status" in enriched)
              ? (canonicalUnit(input.quantityKind, enriched.unit) ?? null)
              : null,
        };
      });
    // Retired entry components remain visible for re-entry, but their comments do not.
    const removedFromTemplate = !currentComponents.has(line.componentId);
    // Effective contracts leave pending assignments unassigned. Only activity without an owner adds a gap.
    const hasUnresolvedAutomaticSource = !removedFromTemplate &&
      (!line.contract || line.contract.scope === "unassigned") &&
      catalogCandidates(component, line.groupKey).some((source) => {
        if (source === "sequestration" || assignedSources.has(source)) return false;
        // Transport counted on another credit batch can give this batch a zero without local activity.
        const figure = automaticFacts.automaticFigures[source];
        return (figure != null && canonicalDecimal(figure.magnitude) !== "0") || (automaticFacts.automaticRecordCounts?.[source] ?? 0) > 0 ||
          automaticFacts.automaticSourcesWithMissingReadings?.includes(source);
      });
    const comment = removedFromTemplate ? undefined : commentsByComponent.get(line.componentId);
    const file = lineFiles.find(row => row.anchor.componentId === line.componentId);
    return {
      ...line,
      lineFile: line.filePolicy === "lineFile" ? { anchorId: file?.anchor.id ?? null,
        version: file?.anchor.version ?? null,
        documents: (file?.documents ?? []).map((document) => ({ ...document, sent: sentDocumentIds.has(document.id) })),
        /** No add or remove: claimed or reserved without an open correction window. */
        locked: !!automaticFacts.recordsFileLocked,
        /** The correction window is open and Isometric holds a file of the set, so the set can be replaced. */
        canReplace: !!automaticFacts.recordsFileReplaceable && (file?.documents ?? []).some((document) => sentDocumentIds.has(document.id)),
        needsFile: !automaticFacts.recordsFileLocked && recordsNeedFile(line.filePolicy, line.records?.figure?.magnitude ?? "0"), policy: line.filePolicy } : null,
      label: line.displayName,
      description: component.description,
      inputShape,
      co2eFactor: removedFromTemplate ? null : deriveCo2eFactor(component, observation.enrichment),
      ...(hasUnresolvedAutomaticSource ? { hasUnresolvedAutomaticSource } : {}),
      unit: inputShape.length === 1 ? inputShape[0].unit : null,
      entryPolicy: line.contract?.entryPolicy ?? "none",
      entries: entries.filter((entry) => entry.componentId === line.componentId),
      removedFromTemplate,
      comment: comment ? {
        id: comment.id, body: comment.body, version: comment.version,
        updatedAt: comment.updatedAt, updatedBy: comment.updatedBy,
      } : null,
    };
  });
}
