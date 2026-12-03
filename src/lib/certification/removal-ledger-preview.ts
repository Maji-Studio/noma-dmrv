import { deliveryComponentFigures, deliveryFigureFor } from "./delivery-component-figures";
import type { LineSources } from "@/lib/isometric/template-observations/line-sources";
import type { ChainOfCustodyData } from "@/data-access/chain-of-custody";
import { type RemovalRunSummary } from "@/lib/certification/mass-accounting";
import { kgToTonnes } from "@/lib/calculations/unit-conversions";
import {
  aggregateProductionRuns,
  enrichWithTransportLegs,
  type ProductionRunForCertification,
  type TransportLegsByCategory,
} from "@/lib/isometric";
import { logger, sanitizeErrorMessage } from "@/lib/log";
import {
  includesProductionInputs,
  productionClaimContribution,
} from "./production-claim-policy";

export interface RemovalLedgerInput {
  id: string;
  component: string;
  input: string;
  magnitude: number | null;
  unit: string;
  /** Why a required input has no magnitude. Null whenever `magnitude` is set. */
  missingReason: string | null;
  /** A transport input this Removal sends as 0 because an earlier Removal already sent those trips. */
  sentEarlier?: true;
}

export interface RemovalLedgerClaim {
  creditBatchId: string;
  creditBatchCode: string;
  claimingRemovalId: string | null;
  claimingRemovalCode: string | null;
  contribution: "production-and-delivery" | "delivery-only";
}

export interface RemovalLedgerPreview {
  inputs: RemovalLedgerInput[];
  inputsUnavailable: boolean;
  claims: RemovalLedgerClaim[];
  creditBatches: Array<{ id: string; code: string }>;
  productionRuns: Array<{ id: string; code: string | null }>;
  applications: Array<{
    id: string;
    code: string;
    deliveryCode: string;
    creditBatchIds: string[];
  }>;
}

/** A required transport category with no legs recorded. */
export const NO_LEGS_RECORDED = "No legs recorded";
/** Legs exist but the category gives no single sum (a leg without a load mass or distance, or mixed factors). */
export const LEGS_CANNOT_BE_SUMMED = "Recorded legs cannot be summed";

/** Why a required transport input has no mass-distance: no legs, or legs the sum refuses. */
function transportGap(magnitude: number | null, legCount: number): string | null {
  if (magnitude != null) return null;
  return legCount === 0 ? NO_LEGS_RECORDED : LEGS_CANNOT_BE_SUMMED;
}

interface MemberBatchClaim {
  creditBatchId: string;
  code: string;
  claimedByRemovalId: string | null;
  claimingRemovalCode?: string | null;
  productionRunIds: string[];
  applicationIds: string[];
  applicationSlices?: Array<{ applicationId: string }>;
}

function input(
  id: string,
  component: string,
  label: string,
  magnitude: number | null,
  unit: string,
  missingReason: string | null = null,
  sentEarlier = false,
): RemovalLedgerInput {
  return { id, component, input: label, magnitude, unit, missingReason, ...(sentEarlier ? { sentEarlier: true as const } : {}) };
}

export function buildRemovalLedgerPreview(args: {
  removalId: string | null;
  memberBatchClaims: MemberBatchClaim[];
  lineSources?: LineSources;
  removalTemplate?: { groups: { components: { id: string; display_name: string }[] }[] } | null;
  runs: ProductionRunForCertification[];
  lineages: ChainOfCustodyData[];
  transportLegs: TransportLegsByCategory;
  attributionByRunId: Map<string, number>;
  runSummary: RemovalRunSummary;
  requiredTransportCategories: readonly ("feedstock" | "biochar" | "sample")[];
}): RemovalLedgerPreview {
  const claims: RemovalLedgerClaim[] = args.memberBatchClaims.map((batch) => ({
    creditBatchId: batch.creditBatchId,
    creditBatchCode: batch.code,
    claimingRemovalId: batch.claimedByRemovalId,
    claimingRemovalCode: batch.claimingRemovalCode ?? null,
    contribution: productionClaimContribution(
      batch.claimedByRemovalId,
      args.removalId,
    ),
  }));
  const productionRunIds = new Set(
    args.memberBatchClaims
      .filter((batch) =>
        includesProductionInputs(batch.claimedByRemovalId, args.removalId),
      )
      .flatMap((batch) => batch.productionRunIds),
  );
  const inputs: RemovalLedgerInput[] = [];
  let inputsUnavailable = args.runs.length === 0;

  try {
    if (args.runs.length > 0) {
      const aggregate = enrichWithTransportLegs(
        aggregateProductionRuns(args.runs, args.attributionByRunId, {
          productionRunIds,
        }),
        args.transportLegs,
      );
      inputs.push(
        input(
          "biochar-dry-mass",
          "Stored carbon",
          "Biochar, dry mass",
          kgToTonnes(aggregate.totalBiocharDryMassKg),
          "t",
        ),
      );
      if (productionRunIds.size > 0) {
        inputs.push(
          input(
            "feedstock-dry-mass",
            "Production",
            "Feedstock, dry mass",
            kgToTonnes(aggregate.totalFeedstockDryMassKg),
            "t",
          ),
          input(
            "diesel",
            "Production",
            "Diesel",
            aggregate.totalDieselLitres,
            "L",
          ),
          input(
            "grid-electricity",
            "Production",
            "Grid electricity",
            aggregate.totalElectricityKwh,
            "kWh",
          ),
        );
      }
      if (args.requiredTransportCategories.includes("feedstock")) {
        inputs.push(
          input(
            "feedstock-transport",
            "Feedstock transport",
            "Mass and distance",
            aggregate.feedstockTransportMassDistanceTonneKm,
            "t·km",
            transportGap(aggregate.feedstockTransportMassDistanceTonneKm, args.transportLegs.feedstock.length),
          ),
        );
      }
      if (args.requiredTransportCategories.includes("biochar")) {
        const sources = args.lineSources ?? {};
        const figures = deliveryComponentFigures(sources, args.transportLegs.biochar);
        const components = args.removalTemplate?.groups.flatMap(group => group.components) ?? [];
        for (const [id, contract] of Object.entries(sources)) {
          const figure = deliveryFigureFor(figures, id, contract);
          const magnitude = figure?.magnitude == null ? null : Number(figure.magnitude);
          if (figure) inputs.push(input(id, components.find(component => component.id === id)?.display_name ?? id,
            "Mass and distance", magnitude, "t·km", transportGap(magnitude, figure.count),
            !args.transportLegs.biochar.length && args.transportLegs.biocharTransportOwnedElsewhere));
        }
        if (!Object.keys(figures).length && !Object.values(sources).some(contract => contract.vehicleMappingEntry)) inputs.push(
          input(
            "biochar-transport",
            "Biochar delivery",
            "Mass and distance",
            aggregate.biocharTransportMassDistanceTonneKm,
            "t·km",
            transportGap(aggregate.biocharTransportMassDistanceTonneKm, args.transportLegs.biochar.length),
            args.transportLegs.biochar.length === 0 && args.transportLegs.biocharTransportOwnedElsewhere === true,
          ),
        );
      }
    }
  } catch (error) {
    // Transparency must remain available while incomplete source data blocks
    // numeric aggregation; claim and source links below are still useful.
    inputs.length = 0;
    inputsUnavailable = true;
    logger.warn(
      {
        removalId: args.removalId,
        errorMessage: sanitizeErrorMessage(error),
      },
      "Removal ledger inputs could not be aggregated",
    );
  }

  return {
    inputs,
    inputsUnavailable,
    claims,
    creditBatches: args.memberBatchClaims.map((batch) => ({
      id: batch.creditBatchId,
      code: batch.code,
    })),
    productionRuns: args.runs.map((run) => ({ id: run.id, code: run.code })),
    applications: [
      ...new Map(
        args.lineages.map((lineage) => [
          lineage.application.id,
          {
            id: lineage.application.id,
            code: lineage.application.code,
            deliveryCode: lineage.delivery.code,
            creditBatchIds: args.memberBatchClaims
              .filter((batch) => {
                const applicationIds = batch.applicationSlices?.map(
                  (slice) => slice.applicationId,
                ) ?? batch.applicationIds;
                return applicationIds.includes(lineage.application.id);
              })
              .map((batch) => batch.creditBatchId),
          },
        ]),
      ).values(),
    ],
  };
}
