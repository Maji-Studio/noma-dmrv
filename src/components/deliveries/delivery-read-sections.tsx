/** Delivery side-sheet view mode: the sections config for EntitySideSheet. */
import { TRANSPORT_EVIDENCE_HINTS } from "@/components/transport-legs/transport-evidence-hints";
import { TransportEvidencePanel, TransportRoutePreview } from "@/components/transport-legs";
import { distanceReadFields } from "@/components/transport-legs/distance-override";
import { TransportDistanceDriftNotice } from "@/components/transport-legs/transport-distance-drift";
import { StatusBadge } from "@/components/ui/status-badge";
import { resolveFacilityTimezone } from "@/lib/date-utils";
import type { CertFieldStatus } from "@/components/ui/certification-field-tag";
import { certificationDetailField, isCertifyEntityField } from "@/lib/certification/certify-field-registry";
import { hasAcceptedTransportEvidence } from "@/lib/certification/transport-evidence";
import { formatFacilityDateTime, formatMassKg } from "@/lib/format-utils";
import { formatMoisturePercent, MOISTURE_FIELD_LABEL, qualifyMassLabel, WET_MASS_FIELD_LABEL } from "@/lib/mass-moisture";
import { DeliveryStockDetails } from "./delivery-stock-details";
import type { DetailPanelSection } from "@/components/ui/detail-panel";
import type { DeliveryWithRelations } from "@/data-access/deliveries";

import { MISSING_VALUE } from "@/lib/copy-utils";
import { deliveryLoad } from "@/lib/delivery-wet-mass";
import { ROW_DIVIDER } from "./delivery-line-row";
import { MIN_ORDERS_FOR_TRIP_LOAD } from "./delivery-orders-section";

const ROUTE_EMPTY =
  "No route to draw yet. Record the delivered wet mass and a distance to the destination.";

export type DeliverySheetRecord = Omit<DeliveryWithRelations, "proofOfDeliveryCount">;

/** The orders on the trip, one row each: code, product and bin, wet mass, then the batches the order drew. */
function DeliveryOrdersRead({ lines }: { lines: DeliverySheetRecord["lines"] }) {
  return (
    <ul className="flex flex-col [border:var(--hair-2)] bg-[var(--color-background-white)]" data-testid="delivery-orders-read">
      {lines.map((line) => (
        <li key={line.id} className={`flex flex-col gap-12 px-16 py-16 ${ROW_DIVIDER}`}>
          <div className="flex items-baseline justify-between gap-16">
            <span className="flex min-w-0 flex-col">
              <span className="body-medium font-medium text-[var(--color-text-primary)]">{line.orderCode}</span>
              <span className="body-small text-[var(--color-text-secondary)]">
                {[line.formulationName, line.binName].filter(Boolean).join(", ")}
              </span>
            </span>
            <span className="whitespace-nowrap body-medium tabular-nums text-[var(--color-text-primary)]">{formatMassKg(line.deliveredWetMassKg)}</span>
          </div>
          <DeliveryStockDetails deliveryLineId={line.id} storageLocationId={line.storageLocationId} wetMassKg={line.deliveredWetMassKg} dryMassKg={line.massDryKg} />
        </li>
      ))}
    </ul>
  );
}

/** `proofStatus` is the saved proof-of-delivery state of the record: neutral until its files load. */
export function deliverySheetSections(
  delivery: DeliverySheetRecord,
  facilities: readonly { id: string; timezone: string }[],
  proofStatus: CertFieldStatus = "neutral",
  /** Read only (a link into an archived facility): no write actions. */
  options: { readOnly?: boolean } = {},
): DetailPanelSection[] {
  const load = deliveryLoad(delivery.lines);
  return [
    {
      title: "Delivery information",
      fields: [
        { label: "Delivery date and time", value: formatFacilityDateTime(delivery.deliveryDate, resolveFacilityTimezone(facilities, delivery.facilityId)) },
        { label: "Status", value: <StatusBadge status={delivery.status} /> },
        { label: "Customer location", value: [delivery.customerName, delivery.destinationName].filter(Boolean).join(" · ") || MISSING_VALUE.notRecorded },
      ],
    },
    {
      title: "Orders",
      fields: [],
      content: <DeliveryOrdersRead lines={delivery.lines} />,
    },
    {
      title: "Mass and moisture",
      fields: [
        // With one order the Orders row already states the wet mass; from two on this is the trip load, as in the form.
        ...(delivery.lines.length >= MIN_ORDERS_FOR_TRIP_LOAD ? [{
          label: qualifyMassLabel(
            WET_MASS_FIELD_LABEL,
            "Biochar product",
          ),
          ...certificationDetailField("delivery", "deliveredWetMassKg"),
          value: formatMassKg(load.wetKg),
        }] : []),
        {
          label: qualifyMassLabel(
            MOISTURE_FIELD_LABEL,
            "Biochar product",
          ),
          value: formatMoisturePercent(load.moisturePercent),
        },
      ],
    },
    {
      title: "Transport",
      fields: distanceReadFields({
        overrideKm: delivery.distanceKmOverride,
        effectiveKm: delivery.effectiveDistanceKm,
        note: delivery.distanceNote,
        locationName: delivery.destinationName,
        derivedSource: delivery.recordedDistanceSource,
        // Resetting a delivery override restores its recorded pair snapshot.
        locationDefaultKm: delivery.recordedDistanceKm,
        certify: certificationDetailField("delivery", "effectiveDistanceKm"),
      }),
      // The leg this delivery adds to its product's biochar distribution.
      content: (
        <div className="flex flex-col gap-16">
        <TransportDistanceDriftNotice target={{ entityType: "delivery", entityId: delivery.id }} recordCode={delivery.code} readOnly={options.readOnly} />
        <TransportRoutePreview
          entityType="biochar"
          originName={delivery.facilityName}
          destinationName={delivery.destinationName}
          distanceKm={delivery.effectiveDistanceKm}
          distanceSource={delivery.effectiveDistanceSource}
          loadMassKg={load.wetKg}
          evidenceAttached={hasAcceptedTransportEvidence(delivery.transportEvidenceDocumentCount)}
          emptyMessage={ROUTE_EMPTY}
          originPoint={{ lat: delivery.facilityGpsLatitude, lng: delivery.facilityGpsLongitude }}
          destinationPoint={{ lat: delivery.destinationGpsLatitude, lng: delivery.destinationGpsLongitude }}
        />
        </div>
      ),
    },
    {
      title: "Delivery evidence",
      hint: TRANSPORT_EVIDENCE_HINTS.delivery,
      certifyRequired: isCertifyEntityField("delivery", "proofOfDelivery"),
      certifyStatus: proofStatus,
      fields: [],
      content: (
        <TransportEvidencePanel
          entityType="delivery"
          entityId={delivery.id}
          readOnly
          embedded
        />
      ),
    },
  ];
}
