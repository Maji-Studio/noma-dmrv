"use client";

import { cn } from "@/lib/utils";
import { FAINT } from "./co2e-parts";

/** Above the narrowed list: which template group it shows, and the way back to all. */
export function GroupFilterLine({ label, onClear }: { label: string; onClear: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-x-12 gap-y-4">
      <span className={cn("body-small", FAINT)}>Components in {label}</span>
      <button type="button" onClick={onClear} className="inline-flex min-h-44 items-center body-small font-medium text-[var(--color-text-interaction-primary)] underline underline-offset-4">
        Show all components
      </button>
    </div>
  );
}
