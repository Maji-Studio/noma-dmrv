"use client";

/**
 * PROTOTYPE chrome: the variant switcher, fixed outside the page content so it
 * never reads as part of the design. Each link keeps every other param.
 */
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useState } from "react";
import { cn } from "@/lib/utils";
import { BIN_VARIANTS, SCENARIOS, SHEET_VARIANTS, usePrototypeParams } from "./params";

const LABELS: Record<string, string> = {
  current: "Now",
  a: "A",
  b: "B",
  c: "C",
  "1": "1",
  "2": "2",
  "3": "3",
  real: "Seed",
  many: "Many",
  nostock: "No stock",
  nobins: "No bins",
};

const DEFAULTS: Record<string, string> = { variant: "current", sheet: "current", scenario: "real" };

function Group({ name, title, options, active }: { name: string; title: string; options: readonly string[]; active: string }) {
  const pathname = usePathname();
  const params = useSearchParams();
  const hrefFor = (value: string) => {
    const next = new URLSearchParams(params.toString());
    if (value === DEFAULTS[name]) next.delete(name);
    else next.set(name, value);
    return `${pathname}?${next.toString()}`;
  };
  return (
    <div className="flex shrink-0 items-center gap-4">
      <span className="px-4 font-mono text-[10px] uppercase tracking-[0.06em] text-[var(--clr-dark-purple-30)]">{title}</span>
      {options.map((value) => (
        <Link
          key={value}
          href={hrefFor(value)}
          scroll={false}
          aria-current={value === active ? "true" : undefined}
          className={cn(
            "flex min-h-44 items-center px-8 font-mono text-[11px] font-medium md:min-h-32",
            value === active ? "bg-[var(--paper)] text-[var(--ink)]" : "text-[var(--paper)] hover:bg-[var(--clr-dark-purple-80)]",
          )}
        >
          {LABELS[value] ?? value}
        </Link>
      ))}
    </div>
  );
}

/** "auto": the bar from md up, a pill on a phone (the bar would cover a sheet's footer). */
type SwitcherMode = "auto" | "open" | "closed";

export function PrototypeSwitcher() {
  const { variant, sheet, scenario } = usePrototypeParams();
  const [mode, setMode] = useState<SwitcherMode>("auto");
  return (
    <>
      <button
        type="button"
        onClick={() => setMode("open")}
        aria-label="Open the prototype switcher"
        // Bottom right: clear of the phone peek (64px up) and of a sheet's footer buttons (left).
        className={cn(
          "fixed right-8 bottom-8 z-[100] min-h-44 bg-[var(--ink)] px-12 font-mono text-[11px] uppercase text-[var(--paper)] md:min-h-32",
          mode === "open" ? "hidden" : mode === "auto" ? "md:hidden" : "",
        )}
      >
        {variant === "current" ? "Now" : variant.toUpperCase()} · {sheet === "current" ? "Now" : sheet}
      </button>
      <div
        role="navigation"
        aria-label="Prototype variants"
        className={cn(
          "fixed bottom-8 left-1/2 z-[100] max-w-[calc(100vw-16px)] -translate-x-1/2 items-center gap-12 overflow-x-auto bg-[var(--ink)] px-8 py-4 shadow-[0_2px_12px_rgba(0,0,0,0.25)]",
          mode === "open" ? "flex" : mode === "auto" ? "hidden md:flex" : "hidden",
        )}
      >
        <Group name="variant" title="Bins" options={BIN_VARIANTS} active={variant} />
        <Group name="sheet" title="Click" options={SHEET_VARIANTS} active={sheet} />
        <Group name="scenario" title="Data" options={SCENARIOS} active={scenario} />
        <button
          type="button"
          onClick={() => setMode("closed")}
          className="min-h-44 shrink-0 px-8 font-mono text-[11px] uppercase text-[var(--clr-dark-purple-30)] hover:text-[var(--paper)] md:min-h-32"
        >
          Hide
        </button>
      </div>
    </>
  );
}
