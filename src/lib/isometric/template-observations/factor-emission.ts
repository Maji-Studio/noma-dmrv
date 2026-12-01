import type { EmissionFigure } from "@/lib/certification/emission-lines";
import { ownValue } from "../semantic-binding-catalog";
import { inputEnrichment } from "./enrichment";
import type { QuantityKind, TemplateComponent, TemplateEnrichment } from "./types";
import { ATOM_MAGNITUDE_SCALES, canonicalDecimal, canonicalProductScale, canonicalUnit } from "./units";

const FACTOR_INPUT_KINDS = {
  energy_carbon_emission_factor: "energy",
  volume_carbon_emission_factor: "volume",
  mass_carbon_emission_factor: "mass",
  distance_carbon_emission_factor: "distance",
  mass_distance_carbon_emission_factor: "mass_distance",
  time_emission_factor: "time",
} as const satisfies Partial<Record<QuantityKind, QuantityKind>>;

type FactorInputKind = (typeof FACTOR_INPUT_KINDS)[keyof typeof FACTOR_INPUT_KINDS];

/** The fixed factor as recorded by the template, with its display-only conversion rate. */
export interface Co2eFactor extends EmissionFigure {
  kgPerInputUnit: number;
  inputUnit: string;
  inputKind: FactorInputKind;
}

export function deriveCo2eFactor(component: TemplateComponent, enrichment: TemplateEnrichment): Co2eFactor | null {
  return readCo2eFactor(component, enrichment).factor;
}

export type Co2eFactorRead =
  | { factor: Co2eFactor }
  | { factor: null; reason: "noSingleFixedFactor" | "unreadableFactor" };

export function readCo2eFactor(component: TemplateComponent, enrichment: TemplateEnrichment): Co2eFactorRead {
  const monitored = component.inputs.filter((input) => input.type === "monitored");
  const factors = component.inputs.filter((input) => input.type === "fixed" && Object.hasOwn(FACTOR_INPUT_KINDS, input.quantityKind));
  if (monitored.length !== 1 || factors.length !== 1) return { factor: null, reason: "noSingleFixedFactor" };
  const unreadable = { factor: null, reason: "unreadableFactor" } as const;
  const [input] = monitored;
  const [factor] = factors;
  const inputKind = ownValue<FactorInputKind>(FACTOR_INPUT_KINDS, factor.quantityKind);
  if (!inputKind || inputKind !== input.quantityKind) return unreadable;

  const activity = inputEnrichment(enrichment, component.id, input.key);
  const fixed = inputEnrichment(enrichment, component.id, factor.key);
  if (!activity || "status" in activity || typeof activity.unit !== "string") return unreadable;
  if (!fixed || "status" in fixed || typeof fixed.unit !== "string" || fixed.fixedValue == null) return unreadable;

  const inputUnit = canonicalUnit(inputKind, activity.unit);
  const factorUnit = canonicalUnit(factor.quantityKind, fixed.unit);
  const value = canonicalDecimal(fixed.fixedValue);
  if (!inputUnit || !factorUnit || value === undefined) return unreadable;
  const [carbon, denominator] = factorUnit.split(" / ");
  const denominatorUnit = denominator && canonicalUnit(inputKind, denominator);
  const carbonScale = ownValue(ATOM_MAGNITUDE_SCALES.carbon, carbon);
  const denominatorScale = denominatorUnit ? canonicalProductScale(denominatorUnit) : undefined;
  const inputScale = canonicalProductScale(inputUnit);
  if (carbonScale === undefined || denominatorScale === undefined || inputScale === undefined) return unreadable;

  const kgPerInputUnit = ((Number(value) * carbonScale) / denominatorScale) * inputScale;
  if (!Number.isFinite(kgPerInputUnit)) return unreadable;
  return { factor: { magnitude: String(fixed.fixedValue), unit: fixed.unit, kgPerInputUnit, inputUnit, inputKind } };
}

export function factorEmissionKg(figure: EmissionFigure, factor: Co2eFactor | null): number | null {
  if (!factor || typeof figure.unit !== "string") return null;
  const unit = canonicalUnit(factor.inputKind, figure.unit);
  const value = canonicalDecimal(figure.magnitude);
  if (!unit || value === undefined) return null;
  const scale = canonicalProductScale(unit);
  const inputScale = canonicalProductScale(factor.inputUnit);
  if (scale === undefined || inputScale === undefined) return null;
  const kg = ((Number(value) * scale) / inputScale) * factor.kgPerInputUnit;
  return Number.isFinite(kg) ? kg : null;
}
