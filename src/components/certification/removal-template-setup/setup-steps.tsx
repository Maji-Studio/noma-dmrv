/**
 * The template step of Removal template setup and the credit batch impact lines
 * of the Check step (see check-step.tsx). Presentational: the setup flow owns
 * every choice.
 */
"use client";

import { recordHref } from "@/lib/record-links";
import Link from "next/link";
import { ChoiceCardGroup } from "@/components/forms/choice-card-group";
import { Notice } from "@/components/ui/notice";
import type { useRemovalTemplateSetup } from "@/hooks/use-removal-template-setup";
import { creditBatchListHref } from "@/lib/certification/batch-health-links";
import { initialControlCount, unmappedVehicleCount } from "@/lib/certification/removal-template-setup-check-groups";
import { formatCount } from "@/lib/copy-utils";
import {
  blockedCopy,
  keptCopy,
  NO_SWITCH_COPY,
  switchLead,
  switchTail,
  toDecideLabel,
} from "@/lib/certification/removal-template-setup-copy";

export type SetupData = NonNullable<ReturnType<typeof useRemovalTemplateSetup>["data"]>;
export type SetupTemplate = SetupData["fitting"][number];

/* Template ----------------------------------------------------------------- */

const NOT_FITTING_BADGE = "Does not fit";
const NOT_READY_BADGE = "Not ready";

export function TemplateStep({ data, templateId, onChange, invalid, notOffered, facilitySettingsHref }: {
  data: SetupData;
  templateId: string | null;
  onChange: (id: string) => void;
  invalid: boolean;
  /** Why the template a link named is not in this project. */
  notOffered: string | null;
  facilitySettingsHref: string;
}) {
  const describe = (template: SetupTemplate) => template.blockedReason
    ? blockedCopy(template.blockedReason)
    : `${formatCount(template.componentCount, "component")}. ${toDecideLabel(initialControlCount(template.plan), unmappedVehicleCount(template.plan))}.`;
  const project = data.projectName ?? "this project";
  // Every Removal template in the project is listed; the ones that do not fit stay disabled with their reason.
  const options = [
    ...data.fitting.map((template) => ({ value: template.id, title: template.name, description: describe(template), disabled: !!template.blockedReason, badge: template.blockedReason ? NOT_READY_BADGE : undefined })),
    ...data.notFitting.map((template) => ({ value: template.id, title: template.name, description: template.reason, disabled: true, badge: NOT_FITTING_BADGE })),
  ];
  return (
    <div className="flex flex-col gap-16">
      {notOffered && <Notice tone="warning">{notOffered}</Notice>}
      {data.fitting.length === 0 && (
        <Notice
          tone="warning"
          action={<Link href={facilitySettingsHref} className="body-small underline underline-offset-2">Open Settings, Facilities</Link>}
        >
          {`No Removal template in ${project} fits this facility. Check the facility's durability tier or add a template in Isometric.`}
        </Notice>
      )}
      {options.length > 0 && (
        <ChoiceCardGroup
          legend="Removal template"
          value={templateId}
          onValueChange={onChange}
          error={invalid && !templateId}
          options={options}
          singleColumn
          radioIndicator
        />
      )}
    </div>
  );
}

/* Check -------------------------------------------------------------------- */

/** Codes as links, joined "CB-1, CB-2 and CB-3". */
function JoinedCodes({ batches, facilityId }: { batches: { id?: string; code: string }[]; facilityId: string }) {
  return (
    <>
      {batches.map((batch, index) => (
        <span key={batch.code}>
          {index > 0 && (index === batches.length - 1 ? " and " : ", ")}
          <Link href={batch.id ? recordHref("creditBatch", batch.id, { facilityId }) : creditBatchListHref(facilityId)} className="underline underline-offset-2">
            {batch.code}
          </Link>
        </span>
      ))}
    </>
  );
}

const KEPT_REASONS = ["removalSent", "certified"] as const;

/** Which credit batches switch and which keep their template, in plain words. Archived batches are left out. */
export function ImpactLines({ template, facilityId }: { template: SetupTemplate; facilityId: string }) {
  const switching = template.batchesThatSwitch;
  const groups = KEPT_REASONS.map((reason) => ({ reason, batches: template.batchesKept.filter((batch) => batch.reason === reason) }))
    .filter((group) => group.batches.length > 0);
  const hasBatches = switching.length > 0 || groups.length > 0;
  if (!hasBatches) return null;
  return (
    <p className="body-small text-[var(--color-text-secondary)]">
      {switching.length === 0 ? NO_SWITCH_COPY : (
        <>
          {switchLead(switching.length)}
          <JoinedCodes batches={switching} facilityId={facilityId} />
          {switchTail(switching.length)}
        </>
      )}
      {groups.map((group) => (
        <span key={group.reason}>
          {" "}
          <JoinedCodes batches={group.batches} facilityId={facilityId} />
          {keptCopy(group.reason, group.batches.length)}
        </span>
      ))}
    </p>
  );
}
