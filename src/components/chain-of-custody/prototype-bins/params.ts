/**
 * PROTOTYPE (storage bins round 1). Delete this whole folder once Kenji picks.
 *
 * URL params that switch the prototype on the real `/traceability` route:
 * `?variant=` (how bins appear), `?sheet=` (what a record click opens) and
 * `?scenario=` (fixture payloads for states the seed cannot show).
 */
import { useSearchParams } from "next/navigation";

export const BIN_VARIANTS = ["current", "a", "b", "c"] as const;
export const SHEET_VARIANTS = ["current", "1", "2", "3"] as const;
export const SCENARIOS = ["real", "many", "nostock", "nobins"] as const;

export type BinVariant = (typeof BIN_VARIANTS)[number];
export type SheetVariant = (typeof SHEET_VARIANTS)[number];
export type Scenario = (typeof SCENARIOS)[number];

export interface PrototypeParams {
  variant: BinVariant;
  sheet: SheetVariant;
  scenario: Scenario;
}

function pick<T extends string>(raw: string | null, options: readonly T[], fallback: T): T {
  return options.includes(raw as T) ? (raw as T) : fallback;
}

export function usePrototypeParams(): PrototypeParams {
  const params = useSearchParams();
  return {
    variant: pick(params.get("variant"), BIN_VARIANTS, "current"),
    sheet: pick(params.get("sheet"), SHEET_VARIANTS, "current"),
    scenario: pick(params.get("scenario"), SCENARIOS, "real"),
  };
}
