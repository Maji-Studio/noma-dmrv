import type { LineSources } from "@/lib/isometric/template-observations/line-sources";
import { inputCountsDeliveryTransport } from "./delivery-transport-input";
import { deliveryComponentTrips, deliveryContractForFigure } from "./delivery-component-figures";
import type { RemovalSubmissionContext } from "./certify-context-types";
import { missingFeedstockTransportIds } from "@/lib/certification/submission-readiness";
import { aggregateBiocharTransportMassDistance, transportVehicleAdvisories } from "@/lib/isometric/utils/aggregation";
import {
  aggregateTransportMassDistance,
  collectTransportEntityIds,
  type IsometricGhgEntryTemplate,
} from "@/lib/isometric";
import { TRANSPORT_CATEGORIES } from "@/lib/isometric/semantic-binding-catalog";
import {
  lookupBindingTriple,
  projectTransportCategories,
  type TransportCategoryTable,
} from "@/lib/isometric/semantic-binding-projections";
import type { TransportLegsByCategory } from "./shared";

export interface TransportCoverageBucket {
  count: number;
  ownedElsewhere?: boolean;
  entityIds: string[];
  legIds: string[];
  firstLegEntityId: string | null;
  // Non-null when at least one leg fails the per-leg uniformity or completeness
  // checks. Pooling several batches raises the chance of a mixed method/mode,
  // so the panel surfaces the warning before submission.
  aggregationWarning: string | null;
  vehicleAdvisories: string[];
  missingEntityIds?: string[];
}

export interface TransportCoverage {
  feedstock: TransportCoverageBucket;
  biochar: TransportCoverageBucket;
  sample: TransportCoverageBucket;
}

export type TransportCategory = keyof TransportCoverage;

// (group, blueprint, input) → transport category, projected from the
// semantic binding catalog.
const TRANSPORT_CATEGORY_TUPLES: TransportCategoryTable =
  projectTransportCategories();

export function deriveRequiredTransportCategories(
  template: IsometricGhgEntryTemplate,
  categoryTuples: TransportCategoryTable = TRANSPORT_CATEGORY_TUPLES,
): TransportCategory[] {
  const seen = new Set<TransportCategory>();
  for (const group of template.groups) {
    for (const component of group.components) {
      for (const rtcInput of component.inputs) {
        if (rtcInput.type !== "monitored") continue;
        const category = lookupBindingTriple(
          categoryTuples,
          group.key,
          component.blueprint_key,
          rtcInput.input_key,
        );
        if (category) seen.add(category);
      }
    }
  }
  return TRANSPORT_CATEGORIES.filter((category) => seen.has(category) && category !== "sample");
}

export function countedDeliveryTrips(
  template: IsometricGhgEntryTemplate | null, lineSources: LineSources,
  legs: TransportLegsByCategory["biochar"], omitted: readonly string[],
) {
  const sources = Object.fromEntries((template?.groups ?? []).flatMap(group =>
    group.components.flatMap(component => {
      const stored = lineSources[component.id];
      if (!stored || omitted.includes(component.id)) return [];
      // A former owner with a manual entry still takes the trips it already sent.
      const contract = deliveryContractForFigure(stored, stored.vehicleMappingEntry);
      return component.inputs.some(input => inputCountsDeliveryTransport(input.type, group.key, component.blueprint_key, input.input_key, contract))
        ? [[component.id, stored] as const] : [];
    })));
  return deliveryComponentTrips(sources, legs);
}

type TransportContext = Pick<RemovalSubmissionContext, "transportLegs" | "removalTemplate" | "lineSources" | "removalEntryContext">;

export function countedTransportLedgerLegs(ctx: TransportContext): TransportLegsByCategory {
  const legs = ctx.transportLegs;
  if (!legs.biochar.length) return legs;
  const trips = countedDeliveryTrips(ctx.removalTemplate, ctx.lineSources, legs.biochar, ctx.removalEntryContext?.contributions.sentSingleComponentIds ?? []);
  const counted = new Set(trips.map(trip => trip.deliveryId));
  return { ...legs, biochar: legs.biochar.filter(leg => counted.has(leg.id)) };
}

export function buildRemovalTransportCoverage(ctx: TransportContext, entityIds: ReturnType<typeof collectTransportEntityIds>) {
  return buildTransportCoverage(countedTransportLedgerLegs(ctx), entityIds);
}

export function buildTransportCoverage(
  legs: TransportLegsByCategory,
  entityIds: ReturnType<typeof collectTransportEntityIds>,
): TransportCoverage {
  return {
    feedstock: {
      ownedElsewhere: entityIds.feedstockTransportOwnedElsewhere,
      missingEntityIds: missingFeedstockTransportIds(entityIds.feedstockIds, legs.feedstock),
      vehicleAdvisories: transportVehicleAdvisories(legs.feedstock, "Feedstock"),
      count: legs.feedstock.length,
      entityIds: entityIds.feedstockIds,
      legIds: legs.feedstock.map((leg) => leg.id),
      firstLegEntityId: legs.feedstock[0]?.entityId ?? null,
      aggregationWarning: aggregateTransportMassDistance(
        legs.feedstock,
        "Feedstock",
      ).warning,
    },
    biochar: {
      ownedElsewhere: legs.biocharTransportOwnedElsewhere,
      vehicleAdvisories: transportVehicleAdvisories(legs.biochar, "Biochar"),
      count: legs.biochar.length,
      entityIds: entityIds.biocharProductIds,
      legIds: legs.biochar.map((leg) => leg.id),
      firstLegEntityId: legs.biochar[0]?.entityId ?? null,
      aggregationWarning: aggregateBiocharTransportMassDistance(legs.biochar).warning,
    },
    sample: {
      vehicleAdvisories: [],
      count: 0,
      entityIds: [],
      legIds: [],
      firstLegEntityId: null,
      aggregationWarning: null,
    },
  };
}

export const EMPTY_TRANSPORT_COVERAGE: TransportCoverage = {
  feedstock: {
    count: 0,
    entityIds: [],
    legIds: [],
    firstLegEntityId: null,
    aggregationWarning: null,
    vehicleAdvisories: [],
  },
  biochar: {
    count: 0,
    entityIds: [],
    legIds: [],
    firstLegEntityId: null,
    aggregationWarning: null,
    vehicleAdvisories: [],
  },
  sample: {
    count: 0,
    entityIds: [],
    legIds: [],
    firstLegEntityId: null,
    aggregationWarning: null,
    vehicleAdvisories: [],
  },
};
