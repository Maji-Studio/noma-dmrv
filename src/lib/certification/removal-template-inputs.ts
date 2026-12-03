import { inputCountsDeliveryTransport } from "@/lib/certification/delivery-transport-input";
import { EMPTY_REMOVAL_LINE } from "@/lib/certification/emission-entry-messages";
import type { RemovalEntryContributions } from "@/lib/certification/removal-emission-contributions";
import { effectiveContract } from "@/lib/isometric/template-observations/line-sources";
import { removalLineBlockerMessage } from "@/lib/certification/removal-blockers";
import { deriveBatchEmissionLines, type BatchEmissionLine } from "@/lib/certification/emission-lines";
import { normalizeTemplateDefinition } from "@/lib/isometric/template-observations/normalize";
import { deliveryContractForFigure, deliveryFigureFor } from "./delivery-component-figures";
import { withTemplateOrder } from "@/lib/isometric/template-observations/template-order";
import { REMOVAL_TEMPLATE_BLOCKERS } from "@/lib/certification/removal-template-blockers";
import { type LineSources } from "@/lib/isometric/template-observations/line-sources";
import { ownValue } from "@/lib/isometric/semantic-binding-catalog";
import { pluralize } from "@/lib/copy-utils";
import { SafeError } from "@/lib/errors";
import type {
  AggregatedProductionData,
  CreateDatapointRequest,
  IsometricComponentBlueprint,
  IsometricGhgEntryTemplate,
} from "@/lib/isometric";
import {
  buildCreateDatapointRequest,
  lookupInputMapping,
} from "@/lib/isometric/transformers/datapoint";
import { isSequestrationBlueprintFamily } from "@/lib/isometric/storage-blueprints";
import {
  sourceIdsForDatapointTarget,
  type RemovalSourceBindingPlanEntry,
} from "@/lib/certification/removal-source-bindings";
import type { ResolvedFixedInput } from "./removal-snapshot-readers";

export interface ResolvedMonitoredInput {
  removalTemplateComponentId: string;
  componentBlueprintKey: string;
  componentDisplayName?: string;
  inputKey: string;
  quantity: { magnitude: number; unit: string };
  datapointType: string;
}

export interface ResolvedTemplateInputs {
  countsDeliveryTransport: boolean;
  monitored: ResolvedMonitoredInput[];
  fixed: ResolvedFixedInput[];
  datapointBodyByKey: Map<string, CreateDatapointRequest>;
  omittedTemplateComponentIds: string[];
}

export function resolveTemplateInputs(args: {
  template: IsometricGhgEntryTemplate;
  lineSources: LineSources;
  enrichmentComplete?: boolean;
  emissionLines?: BatchEmissionLine[] | null;
  entryContributions?: RemovalEntryContributions;
  blueprintsByKey: Map<string, IsometricComponentBlueprint>;
  agg: AggregatedProductionData;
  externalProjectId: string;
  sourceIds: string[];
  sourceBindingPlan?: RemovalSourceBindingPlanEntry[];
  omitProductionComponents: boolean;
}): ResolvedTemplateInputs {
  const {
    template,
    lineSources,
    blueprintsByKey,
    agg,
    externalProjectId,
    sourceIds,
    sourceBindingPlan,
    omitProductionComponents,
  } = args;

  // Revalidate capabilities independently from the loaded line states.
  const lineDecisions = [...(args.emissionLines ?? []), ...deriveBatchEmissionLines({
    definition: normalizeTemplateDefinition(template), lineSources: withTemplateOrder(template, lineSources), problems: [],
    enrichmentComplete: args.enrichmentComplete ?? true, automaticFigures: {}, unmappedDeliveryCount: agg.unmappedDeliveryCount, deliveryComponentFigures: agg.deliveryComponentFigures, entries: [],
    entriesCanSubmit: !!args.entryContributions,
  }).filter((line) => !args.entryContributions || line.blocker?.code !== "lineHasNoSource")];

  if (args.entryContributions?.blockers.length) throw new SafeError(removalLineBlockerMessage(args.entryContributions.blockers[0]));
  const monitored: ResolvedMonitoredInput[] = [];
  const fixed: ResolvedFixedInput[] = [];
  const datapointBodyByKey = new Map<string, CreateDatapointRequest>();
  let countsDeliveryTransport = false;
  const omittedTemplateComponentIds: string[] = [];
  const unboundFixedInputs: { component: string; inputKey: string }[] = [];

  for (const group of template.groups) {
    for (const component of group.components) {
      const stored = ownValue(lineSources, component.id);
      const lineContract = deliveryContractForFigure(stored, deliveryFigureFor(agg.deliveryComponentFigures, component.id, stored));
      const entryInputs = args.entryContributions?.inputs.filter((input) => input.componentId === component.id) ?? [];
      const contract = lineContract && effectiveContract(lineContract);
      const blocker = lineDecisions.find((line) => line.componentId === component.id && line.blocker)?.blocker;
      if (blocker) throw new SafeError(removalLineBlockerMessage(blocker));
      const monitoredMappings = component.inputs
        .filter((input) => input.type === "monitored")
        .map((input) =>
          lookupInputMapping(
            group.key,
            component.blueprint_key,
            input.input_key,
            lineContract,
          ),
        )
        .filter((mapping) => mapping != null);
      if (
        !entryInputs.length && (args.entryContributions?.sentSingleComponentIds.includes(component.id) || (omitProductionComponents &&
        monitoredMappings.length > 0 &&
        monitoredMappings.every((mapping) => mapping.bucket === "production")))
      ) {
        omittedTemplateComponentIds.push(component.id);
        continue;
      }
      if (isSequestrationBlueprintFamily(component.blueprint_key)) continue;
      const blueprint = blueprintsByKey.get(component.blueprint_key);
      if (!blueprint) {
        throw new SafeError(
          `Registry template component "${component.display_name}" is not available. Refresh the facility link in settings.`,
        );
      }
      for (const rtcInput of component.inputs) {
        if (rtcInput.type === "fixed") {
          if (!rtcInput.datapoint_id) {
            unboundFixedInputs.push({
              component: component.display_name,
              inputKey: rtcInput.input_key,
            });
            continue;
          }
          fixed.push({
            removalTemplateComponentId: component.id,
            inputKey: rtcInput.input_key,
            preboundDatapointId: rtcInput.datapoint_id,
          });
          continue;
        }

        const blueprintInput = blueprint.inputs.find(
          (input) => input.input_key === rtcInput.input_key,
        );
        if (!blueprintInput) {
          throw new SafeError(
            `Registry template component "${blueprint.key}" is missing a required field. Ask an Admin to update the template.`,
          );
        }
        const contribution = entryInputs.find((input) => input.inputKey === rtcInput.input_key);
        if (args.entryContributions && contract?.scope === "operating" && contract.entryPolicy !== "none" &&
          (!contract.automaticSource || (omitProductionComponents && lookupInputMapping(group.key, component.blueprint_key, rtcInput.input_key, lineContract)?.bucket === "production")) && !contribution) {
          throw new SafeError(EMPTY_REMOVAL_LINE);
        }
        const draft = buildCreateDatapointRequest({
          groupKey: group.key,
          componentBlueprintKey: component.blueprint_key,
          componentDisplayName: component.display_name,
          componentId: component.id,
          lineContract,
          entryContribution: contribution?.value,
          carriedEntries: args.entryContributions?.carriedEntries?.filter(entry => entry.componentId === component.id),
          omitAutomaticProduction: omitProductionComponents,
          rtcInput,
          blueprintInput,
          agg,
          projectId: externalProjectId,
          supplierRefId: "__placeholder__",
          sourceIds:
            sourceBindingPlan
              ? sourceIdsForDatapointTarget(sourceBindingPlan, {
                  componentId: component.id,
                  inputKey: rtcInput.input_key,
                })
              : sourceIds,
        });
        if (inputCountsDeliveryTransport(rtcInput.type, group.key, component.blueprint_key, rtcInput.input_key, lineContract)) {
          countsDeliveryTransport = true;
        }
        monitored.push({
          removalTemplateComponentId: component.id,
          componentBlueprintKey: component.blueprint_key,
          componentDisplayName: component.display_name,
          inputKey: rtcInput.input_key,
          quantity: {
            magnitude: draft.quantity.magnitude,
            unit: draft.quantity.unit ?? "",
          },
          datapointType: draft.type,
        });
        datapointBodyByKey.set(`${component.id}::${rtcInput.input_key}`, draft);
      }
    }
  }

  if (unboundFixedInputs.length > 0) {
    const components = Array.from(
      new Set(unboundFixedInputs.map((input) => input.component)),
    ).join(", ");
    throw new SafeError(
      `Removal template "${template.display_name}" has ${unboundFixedInputs.length} fixed ${pluralize(unboundFixedInputs.length, "value")} missing in ${components}. ${REMOVAL_TEMPLATE_BLOCKERS.missingFixedDatapoint}`,
    );
  }

  return {
    countsDeliveryTransport,
    monitored,
    fixed,
    datapointBodyByKey,
    omittedTemplateComponentIds,
  };
}
