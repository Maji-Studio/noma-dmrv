import { recordHref } from "@/lib/record-links";
import type {
  BatchHealthCheck,
  BatchHealthCheckKey,
  BatchHealthFixTarget,
} from "./batch-health";
import {
  ENTITY_FOCUS_TARGETS,
  FEEDSTOCK_TYPE_EDIT_LABEL,
} from "@/lib/entity-deep-link";
import { sampleCreateHref } from "@/lib/sample-create-intent";
import { REMOVAL_TEMPLATES_SETUP_PARAM, facilityCertificationSettingsHref, removalTemplateSetupHref, removalTemplatesSettingsHref, DECIDE_LINES_LINK_LABEL, OPEN_REMOVAL_TEMPLATES_LINK_LABEL } from "./links";

export const MAP_VEHICLE_TYPES_LABEL = "Map vehicle types";
export const BATCH_DETAILS_FIX_LABEL = "Edit details";

/** The facility's credit batch list, where a repair with no single batch lands. */
export function creditBatchListHref(facilityId: string): string {
  return `/credit-batches?${new URLSearchParams({ facility: facilityId })}`;
}

export interface BatchHealthFixLink {
  label: string;
  href: string;
}

// Note: every readiness surface labels a check through `certCheckLabel`
// (`requirement-labels.ts`): the named problem while unmet, the neutral
// requirement otherwise. The batch page and the removal wizard therefore can't
// phrase the same gap differently.

export function fallbackBatchHealthFixTarget(
  key: BatchHealthCheckKey,
): BatchHealthFixTarget {
  switch (key) {
    case "emissions":
      return "emissions";
    case "templateSet":
    case "templateLines":
      return "certificationTemplates";
    case "carbon":
      // Carbon & durability inputs (organic carbon %, H:Corg ratio) are lab
      // sample measurements — they live on the run's samples, NOT the batch
      // form, so the fix must land on Lab Samples.
      return "labSamples";
    case "facilityEmissions":
      return "certificationEmissions";
    case "feedstockTypeMapping":
      return "feedstockTypes";
    case "production":
      return "productionRuns";
    case "transport":
      return "deliveryDistances";
    case "entityReadiness":
      return "sourceData";
  }
}

export function resolveBatchHealthFixTarget(
  check: Pick<BatchHealthCheck, "key" | "fixTarget">,
): BatchHealthFixTarget {
  return check.fixTarget ?? fallbackBatchHealthFixTarget(check.key);
}

export function batchHealthFixLinkFor(
  // Only the key + explicit fixTarget drive the link — narrower than the full
  // check so callers (and tests) needn't construct unrelated fields.
  check: Pick<BatchHealthCheck, "key" | "fixTarget" | "affectedRecords">,
  facilityId: string,
  creditBatchId?: string,
): BatchHealthFixLink {
  const target = resolveBatchHealthFixTarget(check);
  const locationHref = check.affectedRecords?.[0]?.href;
  if ((target === "deliveryDistances" || target === "feedstocks") && locationHref &&
      check.affectedRecords?.every(record => record.href === locationHref)) {
    return { label: "Edit location distances", href: locationHref };
  }
  const affectedIds = check.affectedRecords?.map((record) => record.id) ?? [];
  const affectedCount = affectedIds.length;
  const query = (
    extra?: Record<string, string>,
    includeAffectedIds = true,
  ) => {
    const params = new URLSearchParams({ facility: facilityId, ...extra });
    if (includeAffectedIds && affectedIds.length > 0) {
      params.set("ids", affectedIds.join(","));
    }
    return params.toString();
  };
  switch (target) {
    case "emissions":
      return { label: "Review emissions", href: creditBatchId ? recordHref("creditBatch", creditBatchId, { facilityId, tab: "emissions" }) : `/credit-batches?${query(undefined, false)}` };
    case "certificationTemplates":
      if (locationHref && new URLSearchParams(locationHref.split("?")[1]).get(REMOVAL_TEMPLATES_SETUP_PARAM) === "check") {
        return { label: MAP_VEHICLE_TYPES_LABEL, href: locationHref };
      }
      return { label: "Review Removal templates", href: removalTemplatesSettingsHref(facilityId) };
    case "templateSetup":
    case "templateReplacement":
      return { label: "Set template", href: removalTemplateSetupHref(facilityId) };
    case "templateLines":
      return { label: OPEN_REMOVAL_TEMPLATES_LINK_LABEL, href: removalTemplatesSettingsHref(facilityId) };
    case "templateLineReview":
      return { label: DECIDE_LINES_LINK_LABEL, href: removalTemplateSetupHref(facilityId) };
    case "batchDetails":
      return {
        label: BATCH_DETAILS_FIX_LABEL,
        href: "#batch-details",
      };
    case "labSamples":
      return {
        label:
          affectedCount > 0
            ? `Fix ${affectedCount} ${affectedCount === 1 ? "Sample" : "Samples"}`
            : "Add Sample data",
        href: creditBatchId
          ? sampleCreateHref(facilityId, creditBatchId)
          : `/lab-samples?${query(undefined, false)}`,
      };
    case "certificationEmissions":
      return {
        label: "Open Settings, Facilities",
        href: facilityCertificationSettingsHref(facilityId),
      };
    case "applications":
      // Applications auto-match by crediting period — there is no manual "link"
      // action. Send the operator to where applications are recorded/verified.
      return {
        label:
          affectedCount > 0
            ? `Fix ${affectedCount} ${affectedCount === 1 ? "application" : "applications"}`
            : "Review applications",
        href: `/applications?${query(
          creditBatchId ? { creditBatch: creditBatchId } : undefined,
        )}`,
      };
    case "productionRuns":
      return {
        label:
          affectedCount > 0
            ? `Fix ${affectedCount} production ${affectedCount === 1 ? "run" : "runs"}`
            : "Link production data",
        href: `/production-runs?${query(
          creditBatchId ? { creditBatch: creditBatchId } : undefined,
        )}`,
      };
    case "biocharProducts":
      return {
        label: "Link production run",
        href: `/biochar-products?${query(
          creditBatchId ? { creditBatch: creditBatchId } : undefined,
          false,
        )}`,
      };
    case "feedstocks": {
      const feedstockId = affectedIds[0];
      return {
        label: "Review feedstock transport",
        href: affectedCount === 1
          ? recordHref("feedstock", feedstockId, { facilityId, mode: "edit", focus: ENTITY_FOCUS_TARGETS.transportEvidence })
          : `/feedstock-intake?${query()}`,
      };
    }
    case "feedstockTypes": {
      const feedstockTypeId = affectedIds[0];
      return {
        label: FEEDSTOCK_TYPE_EDIT_LABEL,
        href: feedstockTypeId ? recordHref("feedstockType", feedstockTypeId, { facilityId, mode: "edit" }) : `/feedstock-types?${new URLSearchParams({ facility: facilityId })}`,
      };
    }
    case "orders":
      // One order opens its sheet, like one feedstock or one delivery's proof.
      if (affectedCount === 1) return {
        label: `Review ${check.affectedRecords![0].code}`,
        href: recordHref("order", affectedIds[0], { facilityId }),
      };
      return {
        label: "Review orders",
        href: `/orders?${query()}`,
      };
    case "deliveryEvidence":
      if (affectedCount === 1) return {
        label: `Review ${check.affectedRecords![0].code} evidence`,
        href: recordHref("delivery", affectedIds[0], { facilityId, mode: "edit", focus: ENTITY_FOCUS_TARGETS.transportEvidence }),
      };
    case "deliveryDistances":
      // A counted proof or distance to-do lists exactly its blocked deliveries.
      return {
        label: "Review deliveries",
        href: `/deliveries?${query(creditBatchId ? { creditBatch: creditBatchId } : undefined)}`,
      };
    case "deliveries":
      if (affectedCount === 1 && locationHref) return { label: `Edit ${check.affectedRecords![0].code}`, href: locationHref };
      return {
        label: "Review deliveries",
        href: `/deliveries?${query(
          creditBatchId ? { creditBatch: creditBatchId } : undefined,
          false,
        )}`,
      };
    case "sourceData":
      return {
        label: "Review source data",
        href: `/production-runs?${query(
          creditBatchId ? { creditBatch: creditBatchId } : undefined,
          false,
        )}`,
      };
  }
}
