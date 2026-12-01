/**
 * TemplateSetupNotice: shown instead of the emission lines when the credit
 * batch has no usable Removal template. It links to setup and can offer an
 * in-place retry when the template read is incomplete.
 */
import type { ReactNode } from "react";
import Link from "next/link";
import { Notice } from "@/components/ui/notice";
import { buttonVariants } from "@/components/ui/button";
import { batchHealthFixLinkFor } from "@/lib/certification/batch-health-links";
import {
  removalTemplateBlockerDestination,
  type RemovalTemplateBlocker,
} from "@/lib/certification/removal-template-blockers";

const SET_TEMPLATE_LABEL = "Set template";

/** The notice text: the full message, or on a read-only batch only the fact. */
export function templateSetupNoticeText(blocker: RemovalTemplateBlocker, readOnly: boolean): string {
  if (!readOnly) return blocker.message;
  return blocker.copy?.readOnlyDetail ?? blocker.copy?.detail ?? blocker.message;
}

/** Where and under what label a blocker is fixed: the same link the notice offers. */
export function templateSetupLink(blocker: RemovalTemplateBlocker, facilityId: string, creditBatchId: string): { href: string; label: string } {
  const fixTarget = removalTemplateBlockerDestination(blocker.code);
  const link = batchHealthFixLinkFor(
    { key: fixTarget === "templateSetup" ? "templateSet" : "templateLines", fixTarget },
    facilityId,
    creditBatchId,
  );
  // The Overview tab calls the unpinned state "Set template"; the link helper says "Switch".
  return { href: link.href, label: blocker.code === "unpinnedTemplate" ? SET_TEMPLATE_LABEL : link.label };
}

export function TemplateSetupNotice({
  blocker,
  facilityId,
  creditBatchId,
  readOnly = false,
  retryAction,
}: {
  blocker: RemovalTemplateBlocker;
  facilityId: string;
  creditBatchId: string;
  /** A read-only batch states the problem without its repair step or Settings link. */
  readOnly?: boolean;
  retryAction?: ReactNode;
}) {
  const link = templateSetupLink(blocker, facilityId, creditBatchId);
  const settingsAction = readOnly ? undefined : <Link href={link.href} className={buttonVariants({ variant: "weak", size: "small" })}>{link.label}</Link>;
  return (
    <Notice
      tone="warning"
      action={retryAction ? <>{retryAction}{" "}{settingsAction}</> : settingsAction}
    >
      {templateSetupNoticeText(blocker, readOnly)}
    </Notice>
  );
}
