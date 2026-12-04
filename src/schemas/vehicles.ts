/**
 * Vehicle Validation Schemas
 * Zod schemas for vehicle CRUD operations
 */

import { z } from "zod";
import { modelYearSchema } from "./model-year";

// ============================================
// Constants
// ============================================

export const vehicleTypes = [
  "trike",
  "truck",
  "tractor",
  "van",
  "pickup",
  "trailer",
] as const;

export type VehicleType = (typeof vehicleTypes)[number];

export const VEHICLE_TYPE_OPTIONS: ReadonlyArray<{ value: VehicleType; label: string }> = [
  { value: "trike", label: "Trike" },
  { value: "truck", label: "Truck" },
  { value: "tractor", label: "Tractor" },
  { value: "van", label: "Van" },
  { value: "pickup", label: "Pickup" },
  { value: "trailer", label: "Trailer" },
];

/**
 * Display label for a stored `vehicles.vehicle_type` value. The column is free
 * text seeded from the lowercase {@link vehicleTypes} slugs, so read surfaces
 * must never render it raw. Unknown/legacy values fall back to sentence case.
 */
export function formatVehicleType(value: string): string {
  const known = VEHICLE_TYPE_OPTIONS.find((option) => option.value === value);
  if (known) return known.label;
  const trimmed = value.trim();
  if (!trimmed) return trimmed;
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

export const fuelTypes = [
  "Diesel",
  "Gasoline",
  "Electric",
  "Hybrid",
  "Biodiesel",
] as const;

export type FuelType = (typeof fuelTypes)[number];

export const FUEL_TYPE_OPTIONS: ReadonlyArray<{ value: FuelType; label: string }> = [
  { value: "Diesel", label: "Diesel" },
  { value: "Gasoline", label: "Gasoline" },
  { value: "Electric", label: "Electric" },
  { value: "Hybrid", label: "Hybrid" },
  { value: "Biodiesel", label: "Biodiesel" },
];

export interface SelectOption {
  value: string;
  label: string;
}

/**
 * Fit a stored free-text value to a select's options. `vehicle_type` and
 * `fuel_type` are free text, and older rows hold other casings ("diesel").
 * With `ignoreCase`, a value takes the option that matches it in any case.
 * A value no option matches is kept as an extra option, so opening and saving
 * an edit never clears it. Vehicle type matches exactly: re-casing it would
 * count as a type change, which a submitted credit batch can refuse.
 */
export function selectOptionsForStoredValue(
  options: ReadonlyArray<SelectOption>,
  stored: string | null | undefined,
  { ignoreCase }: { ignoreCase: boolean },
): { value: string; options: ReadonlyArray<SelectOption> } {
  const trimmed = stored?.trim() ?? "";
  if (!trimmed) return { value: "", options };
  const fold = (text: string) => (ignoreCase ? text.toLowerCase() : text);
  const match = options.find((option) => fold(option.value) === fold(trimmed));
  if (match) return { value: match.value, options };
  return { value: trimmed, options: [...options, { value: trimmed, label: trimmed }] };
}

// ============================================
// Vehicle Form Schema (Client-side validation)
// ============================================

export const vehicleFormSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Vehicle name is required")
    .max(255, "Vehicle name must be less than 255 characters"),
  // Optional: audit/evidence metadata, not used in the certified transport calc.
  identifier: z
    .string()
    .max(50, "Identifier must be less than 50 characters")
    .optional(),
  // Required fleet record requested by the Transportation module, not a factor selector.
  vehicleType: z
    .string()
    .min(1, "Vehicle type is required")
    .max(50, "Vehicle type must be less than 50 characters"),
  // Optional: operational metadata only.
  fuelType: z
    .string()
    .max(50, "Fuel type must be less than 50 characters")
    .optional(),
  /** Stored as L/100km in the form, converted to L/km before server submission */
  fuelConsumptionLPer100Km: z
    .number()
    .positive("Fuel consumption must be positive")
    .max(1000, "Fuel consumption seems too high")
    .optional()
    .nullable(),
  // Optional Transportation module record copied onto feedstock legs for evidence.
  modelYear: modelYearSchema,
});

// ============================================
// Type Inference
// ============================================

export type VehicleFormData = z.infer<typeof vehicleFormSchema>;
export type CreateVehicleData = z.infer<typeof vehicleFormSchema>;
// ============================================
// Helpers
// ============================================

/** Convert L/100km (user-friendly) to L/km (DB storage) */
export function lPer100KmToLPerKm(lPer100Km: number): number {
  return lPer100Km / 100;
}

/** Server refusal path (L/km) to form field (L/100 km). */
export const VEHICLE_REFUSAL_ALIASES = { fuelConsumptionLPerKm: "fuelConsumptionLPer100Km" } as const;

/** Convert L/km (DB storage) to L/100km (user-friendly) */
export function lPerKmToLPer100Km(lPerKm: number): number {
  return lPerKm * 100;
}
