/** Application side-sheet view mode: the sections config for EntitySideSheet. */
import { MIX_BIN_CREDIT_HOLD_NOTICE } from "@/lib/application-guidance";
import { ApplicationAllocationShares } from "./application-allocation-shares";
import { ServerError } from "@/components/forms";
import { Button } from "@/components/ui";
import { certificationDetailField } from "@/lib/certification/certify-field-registry";
import { TRY_AGAIN_LABEL } from "@/lib/copy-utils";
import { formatCalendarDate } from "@/lib/format-utils";
import { formatApplicationEvidenceMethod, formatApplicationMethod, formatSoilTemperatureSource, type ApplicationEvidenceMethod, type ApplicationMethod, type SoilTemperatureSource } from "@/schemas/applications";
import { ApplicationEvidencePanel } from "./application-evidence-panel";
import { ApplicationStorageLocationSync } from "./application-storage-location-sync";
import { ApplicationSupportingEvidencePanel } from "./application-supporting-evidence-panel";
import { formatApplicationDeliveryDay, formatApplicationKgFromTons, formatFieldSizeHa } from "./mass-utils";
import type { DetailPanelSection } from "@/components/ui/detail-panel";
import type { UseQueryResult } from "@tanstack/react-query";
import type { ApplicationListItem } from "@/data-access/applications";
import type { ApplicationDeliveryOption } from "./mass-utils";
import { Notice } from "@/components/ui/notice";

const DELIVERY_RETRY_TEXT = "The delivery source could not be loaded.";

/** What the sheet knows besides the application: its delivery, the certification lock query and the facility durability. */
export interface ApplicationSheetContext {
  delivery: Pick<ApplicationDeliveryOption, "productBinName" | "formulationName" | "deliveryDate" | "deliveryDay"> | undefined;
  lock: Pick<UseQueryResult<unknown>, "data" | "isPending" | "error" | "isFetching" | "refetch">;
  durabilityOption: string;
  /** The linked delivery read of an archived facility's application, so the sheet can say loading or failed instead of "not recorded". */
  deliveryRead?: Pick<UseQueryResult<unknown>, "isPending" | "error" | "isFetching" | "refetch">;
  /** Read only (a link into an archived facility): no upload, delete or sync. */
  readOnly?: boolean;
}

/** "-8.1, 35.2", or null when either coordinate is missing. */
function formatFieldPosition(
  latitude: number | null,
  longitude: number | null,
): string | null {
  if (latitude == null || longitude == null) return null;
  return `${latitude}, ${longitude}`;
}

/** One line: the delivery code, then the order its line supplied (DL-26-008 · OR-031). */
export function deliveryWithOrderLabel(application: Pick<ApplicationListItem, "deliveryCode" | "orderCode">): string {
  return [application.deliveryCode, application.orderCode].filter(Boolean).join(" · ");
}

export function applicationSheetSections(application: ApplicationListItem, context: ApplicationSheetContext): DetailPanelSection[] {
  // A failed refetch over a delivery that already loaded changes nothing the sheet shows.
  const deliveryReadFailed = !!context.deliveryRead?.error && !context.delivery;
  return [
    {
      title: "Application details",
      fields: [
        { label: "Application date", value: formatCalendarDate(application.applicationDate) },
        { label: "Delivery", value: deliveryWithOrderLabel(application) },
        // The failed read shows as the notice below, so the row is left out rather than say it twice.
        ...(deliveryReadFailed ? [] : [{
          label: "Delivery source",
          value: context.delivery
            ? `${
                context.delivery.productBinName ??
                context.delivery.formulationName ??
                "Biochar delivery"
              } · ${formatApplicationDeliveryDay(context.delivery)}`
            : null,
          ...(context.deliveryRead?.isPending && !context.delivery ? { pending: true } : {}),
        }]),
        {
          label: "Biochar product applied",
          ...certificationDetailField("application", "biocharAppliedTons"),
          value: application.biocharAppliedTons != null
            ? formatApplicationKgFromTons(application.biocharAppliedTons)
            : null,
          secondary: {
            label: "Dry biochar applied",
            ...certificationDetailField("application", "biocharAppliedDryTons"),
            value: application.biocharAppliedDryTons != null
              ? formatApplicationKgFromTons(application.biocharAppliedDryTons)
              : null,
          },
        },
      ],
      content: application.heldOutOfCredits || deliveryReadFailed ? (
        <>
          {deliveryReadFailed && (
            // The Delivery source row is hidden while this shows, so the failure is stated once.
            <Notice
              tone="warning"
              action={<Button type="button" variant="weak" size="small" busy={context.deliveryRead?.isFetching} onClick={() => void context.deliveryRead?.refetch()}>{TRY_AGAIN_LABEL}</Button>}
            >
              {DELIVERY_RETRY_TEXT}
            </Notice>
          )}
          {application.heldOutOfCredits && <Notice>{MIX_BIN_CREDIT_HOLD_NOTICE}</Notice>}
        </>
      ) : undefined,
    },
    ...(application.allocationShares.length > 0 ? [{
      // The bar and key line are always visible; the ledger and source runs
      // open from the block's (i).
      title: "Batch shares",
      fields: [],
      content: <ApplicationAllocationShares shares={application.allocationShares} />,
    }] : []),
    {
      title: "Field details",
      fields: [
        { label: "Field size", value: formatFieldSizeHa(application.fieldSizeHa) },
        { label: "Field identifier", value: application.fieldIdentifier },
        { label: "Crop type", value: application.cropType },
        {
          label: "Application method",
          value: application.applicationMethodType
            ? formatApplicationMethod(application.applicationMethodType as ApplicationMethod)
            : null,
        },
        {
          label: "Field position",
          value: formatFieldPosition(
            application.gpsLatitude,
            application.gpsLongitude,
          ),
        },
      ],
    },
    {
      title: "Evidence method",
      fields: [
        {
          label: "Evidence method",
          value: formatApplicationEvidenceMethod(
            (application.evidenceMethod ?? "location") as ApplicationEvidenceMethod,
          ),
        },
      ],
      content: (
        <ApplicationEvidencePanel
          applicationId={application.id}
          // The Supporting evidence panel below carries the sheet's one lock notice.
          hideLockNotice
          mode={(application.evidenceMethod ?? "location") as ApplicationEvidenceMethod}
          boundary={application.gisBoundary ?? null}
          readOnly
        />
      ),
    },
    {
      title: "Supporting evidence",
      fields: context.lock.isPending && !context.readOnly ? [{ label: "Certification", value: "Checking whether Application fields can be edited." }] : [],
      content: (
        <>
          {context.lock.error && !context.readOnly && (
            <div className="flex flex-col gap-8">
              <ServerError message="The certification lock could not be checked. Fields remain view-only until the check succeeds." />
              <Button type="button" variant="weak" disabled={context.lock.isFetching} onClick={() => void context.lock.refetch()}>{TRY_AGAIN_LABEL}</Button>
            </div>
          )}
          <ApplicationSupportingEvidencePanel applicationId={application.id} readOnly={context.readOnly} />
        </>
      ),
    },
    {
      title: "Application site",
      fields: [],
      content: (
        <ApplicationStorageLocationSync
          applicationId={application.id}
          readOnly={context.readOnly}
        />
      ),
    },
    ...((application.durabilityOption ?? context.durabilityOption) === "1000_year" ? [] : [{
      title: "Soil temperature",
      fields: [
        {
          label: "Temperature source",
          value: application.soilTemperatureSource
            ? formatSoilTemperatureSource(application.soilTemperatureSource as SoilTemperatureSource)
            : null,
        },
        {
          label: "Soil temperature (°C)",
          ...certificationDetailField("application", "soilTemperatureC"),
          value: application.soilTemperatureC != null
            ? `${application.soilTemperatureC} °C`
            : null,
        },
      ],
    }]),
  ];
}
