"use client";

/**
 * Pieces the CO₂e waterfall on the Emissions tab and the Traceability CO₂e
 * view share (#1723): the big net figure with its one sentence and (i), the
 * line that says CO₂e stored is missing, and the hover and pin state of a chart.
 */
import { useState } from "react";
import Link from "next/link";
import { ChartBarIcon } from "@phosphor-icons/react/dist/ssr";
import { EmptyState } from "@/components/ui";
import { buttonVariants } from "@/components/ui/button";
import { PHONE_TOUCH_TARGET } from "@/components/ui/touch-target";
import { MAP_VEHICLE_TYPES_LABEL } from "@/lib/certification/batch-health-links";
import { OPEN_REMOVAL_TEMPLATES_LINK_LABEL } from "@/lib/certification/links";
import { Notice } from "@/components/ui/notice";
import { ExplanationInfo } from "@/components/ui/explanation-info";
import { MISSING_VALUE } from "@/lib/copy-utils";
import { cn } from "@/lib/utils";
import { LIT_INK } from "@/components/ui/chart-tokens";
import { balanceSentence, co2eText, isEmptyBalance, notInRemovalLine, type Co2eBalance } from "./co2e-balance-model";
import { CO2E_PREVIEW_HINT } from "./emission-line-display";

const EMPTY_ICON_SIZE = 32;
export const MUTED = "text-[var(--color-text-secondary)]";
export const FAINT = "text-[var(--color-text-tertiary)]";
export const NO_PREVIEW_HEADLINE = "No CO₂e preview yet";
export const PANEL = "bg-[var(--paper)] [border:var(--panel-border)]";

export function Co2ePreviewInfo({ title = "Net removal (preview)" }: { title?: string }) {
  return <ExplanationInfo title={title} hint={CO2E_PREVIEW_HINT} />;
}

/**
 * "CO₂e stored: Not yet computed. Missing: ...": the existing missing-value wording.
 * Where the key numbers above already show the gap, `withGap` is false and the line only says when the net shows.
 */
export function StoredMissingLine({ balance, className, withGap = true }: { balance: Co2eBalance; className?: string; withGap?: boolean }) {
  // With no application in a Removal, the not-in-Removal line under the figure says why there is no net.
  if (balance.storedKg !== null || balance.notInRemoval?.allOutside) return null;
  return (
    <p className={cn("body-small", MUTED, className)}>
      {withGap
        ? `CO₂e stored: ${MISSING_VALUE.notYetComputed}.${balance.storedGap ? ` ${balance.storedGap}` : ""} The net shows once it is computed.`
        : "The net shows once CO₂e stored is computed."}
    </p>
  );
}

const DISPLACED_TRIPS_TITLE = "Sent trips not in preview";
/** The handoff for a viewer who cannot change Removal templates, in the wording other notices use. */
const ADMIN_HANDOFF = "Ask an Admin to update the Removal template.";

/**
 * One warning per component whose sent trips the preview leaves out: the fact,
 * then the instruction once, with a link to the fix. Without `withFix` (a
 * viewer who cannot change templates) it states the fact and who to ask.
 */
export function DisplacedTripNotices({ balance, withFix = true, className }: { balance: Pick<Co2eBalance, "displacedTripGaps">; withFix?: boolean; className?: string }) {
  if (balance.displacedTripGaps.length === 0) return null;
  return (
    <div className={cn("flex min-w-0 flex-col gap-8", className)} data-testid="displaced-trip-notices">
      {balance.displacedTripGaps.map((gap) => (
        <Notice
          key={gap.componentId}
          tone="warning"
          title={DISPLACED_TRIPS_TITLE}
          action={withFix ? (
            <Link href={gap.href} className={cn(buttonVariants({ variant: "weak", size: "small" }), PHONE_TOUCH_TARGET)}>
              {gap.eligible ? MAP_VEHICLE_TYPES_LABEL : OPEN_REMOVAL_TEMPLATES_LINK_LABEL}
            </Link>
          ) : undefined}
        >
          {gap.fact} {withFix ? gap.instruction : ADMIN_HANDOFF}
        </Notice>
      ))}
    </div>
  );
}

/** Big figure: the net preview, or the emissions preview when there is no stored figure; then one sentence. `withNotices` false leaves the displaced trip warnings to the caller, for a layout where this column is narrow. */
export function NetHeadline({ balance, size = "large", withStoredGap = true, withFix = true, withNotices = true }: { balance: Co2eBalance; size?: "large" | "medium"; withStoredGap?: boolean; withFix?: boolean; withNotices?: boolean }) {
  if (isEmptyBalance(balance)) return null;
  const sentence = balanceSentence(balance);
  // The divider only when a line sits under it: a headline with just a warning has nothing to separate.
  const hasDetail = !!sentence || balance.storedKg === null;
  const notices = withNotices ? <DisplacedTripNotices balance={balance} withFix={withFix} className="mt-12" /> : null;
  if (!balance.hasPreview) {
    // Activity is recorded but nothing converts: no figure, and why.
    return (
      <div className="flex min-w-0 flex-col">
        <div className={cn("font-light tracking-[-0.02em]", size === "large" ? "text-[36px]" : "text-[28px]")} style={{ lineHeight: 1.1 }}>
          {NO_PREVIEW_HEADLINE}
        </div>
        {hasDetail && (
          <div className="mt-12 border-t border-[var(--clr-dark-purple-10)] pt-12">
            {sentence && <p className={cn("body-small", MUTED)}>{sentence}</p>}
            <StoredMissingLine balance={balance} className="mt-4" withGap={withStoredGap} />
          </div>
        )}
        {notices}
      </div>
    );
  }
  const hasNet = balance.netKg !== null;
  const figure = hasNet ? balance.netKg! : balance.emissionsKg;
  const [number, ...unit] = co2eText(figure).split(" ");
  return (
    <div className="flex min-w-0 flex-col">
      {/* Divs, not <p>: the global p rule would beat the size utilities. */}
      <div
        className={cn("font-light tabular-nums tracking-[-0.02em]", size === "large" ? "text-[48px]" : "text-[36px]")}
        style={{ lineHeight: 1.05, color: hasNet ? LIT_INK : "var(--color-text-primary)" }}
      >
        {number}
      </div>
      <div className="mt-8 flex items-center gap-4">
        <span className="body-medium">{unit.join(" ")} {hasNet ? "net removal (preview)" : "emissions (preview)"}</span>
        <Co2ePreviewInfo title={hasNet ? "Net removal (preview)" : "Emissions (preview)"} />
      </div>
      {hasDetail && (
        <div className="mt-12 border-t border-[var(--clr-dark-purple-10)] pt-12">
          {sentence && <p className={cn("body-small", MUTED)}>{sentence}</p>}
          <StoredMissingLine balance={balance} className="mt-4" withGap={withStoredGap} />
        </div>
      )}
      {notices}
    </div>
  );
}

/** Hover previews a column; a click or tap pins it. */
export function useCo2eFocus(initial: string | null = null) {
  const [pinned, setPinned] = useState<string | null>(initial);
  const [hovered, setHovered] = useState<string | null>(null);
  return {
    active: hovered ?? pinned,
    pinned,
    hover: setHovered,
    pin: setPinned,
    toggle: (key: string) => setPinned((current) => (current === key ? initial : key)),
  };
}

/** What fills the empty CO₂e view, in one wording for both surfaces and for read-only batches, which cannot record anything; then the applications in no Removal (#1779). */
export function noEmissionsDescription(balance: Pick<Co2eBalance, "notInRemoval">): string {
  const outside = notInRemovalLine(balance);
  return `The preview appears once a component has recorded activity or a manual entry.${outside ? ` ${outside}` : ""}`;
}

/** A click that reports no pointer detail came from the keyboard (Enter or Space on a button). */
export function isKeyboardClick(event: { detail: number }): boolean {
  return event.detail === 0;
}

/** No component holds activity yet: the key numbers above show CO₂e stored or its gap, so this only says why there is no net. */
export function NoEmissionsYet({ balance }: { balance: Pick<Co2eBalance, "notInRemoval"> }) {
  return (
    <EmptyState
      icon={<ChartBarIcon size={EMPTY_ICON_SIZE} weight="thin" />}
      title="No emissions recorded yet"
      description={noEmissionsDescription(balance)}
      padding="sm"
    />
  );
}
