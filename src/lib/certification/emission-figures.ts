import type { AutomaticSourceId } from "@/lib/isometric/template-observations/catalog-sources";
import type { TransportLegsByCategory } from "@/lib/isometric/utils/aggregation";
import { canonicalDecimal } from "@/lib/isometric/template-observations/units";
import { DomainError } from "@/lib/domain-errors";
import { ROUND_TRIP_DISTANCE_FACTOR } from "@/lib/calculations/round-trip";

export interface EmissionFigure { magnitude: string; unit: string }
export const UNIT_MISMATCH_COPY = { detail: "Emissions values use different units.", instruction: "Use the same unit before adding them." };
export const UNIT_MISMATCH_MESSAGE = `${UNIT_MISMATCH_COPY.detail} ${UNIT_MISMATCH_COPY.instruction}`;

export const SOURCE_UNITS: Record<AutomaticSourceId, string> = {
  "run-genset-diesel": "L", "run-startup-diesel": "L", "run-electricity": "kWh",
  "feedstock-dry-mass": "kg", "biochar-dry-mass": "kg", "safety-margin": "kg",
  "feedstock-transport": "km * tonne", "delivery-transport": "km * tonne",
  "sample-transport": "km * tonne", sequestration: "kg",
};
const KG_TO_TONNES = "0.001";

/** Integer multiplication preserves every entered decimal digit. */
export function multiplyEntryDecimals(a: string, b: string): string {
  const left = canonicalDecimal(a)!;
  const right = canonicalDecimal(b)!;
  const scale = (left.split(".")[1]?.length ?? 0) + (right.split(".")[1]?.length ?? 0);
  const product = BigInt(left.replace(".", "")) * BigInt(right.replace(".", ""));
  const digits = product.toString().padStart(scale + 1, "0");
  return canonicalDecimal(scale ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}` : digits)!;
}

/** Decimal strings use the observation canonicalizer and integer arithmetic.
 * Unit conversion belongs at the fact boundary; never sum unlike units.
 */
export function sumFigures(figures: EmissionFigure[]): EmissionFigure | null {
  if (!figures.length) return null;
  const unit = figures[0].unit;
  if (figures.some((figure) => figure.unit !== unit)) throw new DomainError("validation_failed", UNIT_MISMATCH_MESSAGE);
  const values = figures.map(({ magnitude }) => {
    const value = canonicalDecimal(magnitude);
    if (value === undefined) throw new DomainError("validation_failed", "An emissions value could not be read. Check the recorded values.");
    return value;
  });
  const scale = Math.max(...values.map((value) => value.split(".")[1]?.length ?? 0));
  const sum = values.reduce((total, value) => {
    const [whole, fraction = ""] = value.replace(/^-/, "").split(".");
    return total + BigInt(`${whole}${fraction.padEnd(scale, "0")}`) * (value.startsWith("-") ? BigInt(-1) : BigInt(1));
  }, BigInt(0));
  const digits = (sum < BigInt(0) ? -sum : sum).toString().padStart(scale + 1, "0");
  const magnitude = `${sum < BigInt(0) ? "-" : ""}${scale ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}` : digits}`;
  return { magnitude: canonicalDecimal(magnitude)!, unit };
}

export function batchTransportFigure(legs: TransportLegsByCategory["biochar"], source: "delivery-transport" | "feedstock-transport", exact?: Record<string, string | null>) {
  const values: EmissionFigure[] = legs.map((leg) => {
    // Intake legs can have exact stored masses. Delivery legs carry the whole recorded load.
    const mass = exact && Object.hasOwn(exact, leg.id) ? exact[leg.id] : leg.loadMassKg;
    return {
      magnitude: multiplyEntryDecimals(multiplyEntryDecimals(String(mass ?? 0), KG_TO_TONNES), multiplyEntryDecimals(String(leg.distanceKm), String(ROUND_TRIP_DISTANCE_FACTOR))),
      unit: SOURCE_UNITS[source],
    };
  });
  return sumFigures(values);
}
