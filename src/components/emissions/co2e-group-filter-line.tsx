"use client";

import { TextAction } from "@/components/ui/text-action";
import { cn } from "@/lib/utils";
import { FAINT } from "./co2e-parts";

/** Above the narrowed list: which template group it shows, and the way back to all. */
export function GroupFilterLine({ label, onClear }: { label: string; onClear: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-x-12 gap-y-4">
      <span className={cn("body-small", FAINT)}>Components in {label}</span>
      <TextAction onClick={onClear}>Show all components</TextAction>
    </div>
  );
}
