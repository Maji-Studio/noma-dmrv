/**
 * Settings → Removal templates: each component's fixed CO₂e factor, read only
 * (#1722). The factor is set on the Isometric template; noma reads it from the
 * template as last read and uses it for the CO₂e preview on the Emissions tab.
 */
"use client";

import { ServerError } from "@/components/forms";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/loading-skeleton";
import { formatCo2eFactor } from "@/components/emissions/emission-line-display";
import { useRemovalTemplateFactors } from "@/hooks/use-removal-template-setup";
import { TRY_AGAIN_LABEL } from "@/lib/copy-utils";

const NOT_USED_COPY = {
  appliedShare: "Not used in the preview: Isometric uses the applied share",
  severalInputs: "Not used in the preview: several inputs",
  unusable: "Not used in the preview",
};

const NO_FACTOR_COPY = {
  noSingleFixedFactor: "No single fixed factor",
  unreadableFactor: "Factor could not be read",
};

export function RemovalTemplateFactors({ facilityId }: { facilityId: string }) {
  const query = useRemovalTemplateFactors(facilityId);
  if (query.isError) {
    return (
      <ServerError
        message="The CO₂e factors could not be loaded."
        action={<Button size="small" busy={query.isFetching} onClick={() => void query.refetch()}>{TRY_AGAIN_LABEL}</Button>}
      />
    );
  }
  if (query.isLoading) return <Skeleton className="h-160 w-full" aria-busy="true" aria-label="Loading CO₂e factors" />;
  const groups = query.data;
  if (!groups?.length) return null;
  return (
    <section aria-labelledby="template-factors-title" className="flex flex-col border border-[var(--color-border-secondary)] bg-[var(--color-background-white)]">
      <div className="flex flex-col gap-4 px-20 pt-20 pb-12">
        <h3 id="template-factors-title" className="title-heading-3">CO₂e factors</h3>
        <p className="body-small text-[var(--color-text-secondary)]">Set on the Isometric template. The Emissions tab previews CO₂e with them.</p>
      </div>
      <dl className="flex flex-col pb-12">
        {groups.map((group) => (
          <div key={group.key} className="flex flex-col">
            <dt className="px-20 pt-12 pb-4 body-caption font-medium text-[var(--color-text-tertiary)]">{group.name}</dt>
            {group.components.map((component) => (
              <dd key={component.id} className="grid grid-cols-1 gap-x-16 gap-y-2 px-20 py-8 [border-top:var(--row-divider)] sm:grid-cols-[minmax(0,1fr)_auto]">
                <span className="body-small">{component.name}</span>
                <span className={component.factor ? "body-small tabular-nums sm:text-right" : "body-small text-[var(--color-text-tertiary)] sm:text-right"}>
                  {component.factor ? formatCo2eFactor(component.factor) : NO_FACTOR_COPY[component.reason]}
                  {component.notUsedInPreview && <span className="block text-[var(--color-text-tertiary)]">{NOT_USED_COPY[component.notUsedInPreview]}</span>}
                </span>
              </dd>
            ))}
          </div>
        ))}
      </dl>
    </section>
  );
}
