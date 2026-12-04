/** September 2026 operator-entered demo facts. Masses are kilograms. */
export const MAFINGA_CODE = "FAC-MAFINGA";
export const TIME_ZONE = "Africa/Dar_es_Salaam";
export const FACILITY = {
  name: "Mafinga Facility", country: "Tanzania", location: "Mafinga, Iringa",
  address: "Mafinga, Iringa, Tanzania", gpsLatitude: -8.30, gpsLongitude: 35.28,
  timezone: TIME_ZONE,
};
export const FORESTRY = { name: "Forestry waste", category: "forestry", usage: "pyrolysis" } as const;
export const MANURE = { name: "Chicken manure", category: "amendment", usage: "blend" } as const;
export const SUPPLIERS = [
  { name: "Demo Mafinga Forestry Sawmill", distanceKm: 15 },
  { name: "Demo Mafinga Poultry Farm", distanceKm: 12 },
] as const;
export const SUPPLIER_LOCATION = {
  name: "Mafinga Airport source", country: "Tanzania", stateRegion: "Iringa", city: "Mafinga",
  gpsLatitude: -8.32, gpsLongitude: 35.29, isDefault: true,
} as const;
export const CUSTOMER = { name: "Demo Mbeya Coffee Farm", cropType: "Coffee" };
export const CUSTOMER_LOCATION = {
  name: "Demo coffee field", country: "Tanzania", stateRegion: "Mbeya", city: "Mbeya",
  gpsLatitude: -8.91, gpsLongitude: 33.46, distanceKm: 240,
  isDefault: true,
} as const;
export const FORMULATION = { name: "Chicken manure 50/50", biocharPercent: 50, ingredientPercent: 50 };
export const DELIVERIES = [
  { date: "2026-09-02", material: "forestry", massKg: 2000, moisture: 20, distanceKm: 15 },
  { date: "2026-09-04", material: "manure", massKg: 1000, moisture: 30, distanceKm: 12 },
  { date: "2026-09-05", material: "forestry", massKg: 2000, moisture: 20, distanceKm: 18 },
] as const;
export const RUN_DATES = ["2026-09-08", "2026-09-10", "2026-09-12"] as const;
export const RUN = {
  startTime: "08:00", endTime: "16:00", wetMassKg: 1000, moisturePercent: 20,
  biocharOutputKg: 300, biocharMoisturePercent: 10, feedingRateKgHr: 125,
  residenceTimeMinutes: 30, dieselOperationLiters: 8, dieselGensetLiters: 4,
  preprocessingFuelLiters: 2, electricityKwh: 24,
};
export const SAMPLE_DATES = ["2026-09-13", "2026-09-14", "2026-09-15"] as const;
export const SAMPLE = {
  weightGrams: 500,
  totalCarbonPercent: 78, organicCarbonPercent: 76, inorganicCarbonPercent: 2,
  totalHydrogenPercent: 2, totalNitrogenPercent: 1, totalOxygenPercent: 9,
  ashContentPercent: 10, moistureContentPercent: 10, ph: 9,
  randomReflectanceR0Percent: 2.5, sReflectanceFraction: 0.9,
  residualCarbonPercent: 90, r0MeasurementCount: 500,
};
export const IN_PROCESS_SAMPLE = {
  time: "15:30", weightGrams: 250, volumeMl: 800, temperatureC: 38,
  moistureContentPercent: RUN.biocharMoisturePercent,
};
export const SAMPLE_REFLECTANCE = { lowerBinPercent: 1.6, upperBinPercent: 2.6 };
export const PRODUCT_DATES = ["2026-09-15", "2026-09-18"] as const;
/** Facility wall clock the seeded products are mixed and placed at. */
export const PRODUCT_TIME = "10:00";
/** The manure intake reads 30%; the operator measures the same for the ingredient added. */
export const PRODUCT = { biocharWetKg: 300, ingredientWetKg: 300, ingredientMoisturePercent: 30, moisturePercent: 10, waterAddedKg: 0 };
export const ORDER = { date: "2026-09-20", quantityKg: 1000, packaging: "loose" } as const;
export const SHIPMENT = { date: "2026-09-22", time: "09:00", wetMassKg: 1000, moisturePercent: 20 };
export const APPLICATION = {
  date: "2026-09-24", fieldIdentifier: "Coffee block A", fieldSizeHa: 0.4,
  soilTemperatureC: 21, soilTemperatureSource: "baseline", applicationMethodType: "manual",
} as const;
/** Template used by the Dark Earth sandbox demo when several fit the facility. */
export const DEMO_REMOVAL_TEMPLATE_ID = "rvt_1KS4S43VPSBXA26X";
/** Operating components with no separate activity in the demo. */
export const DEMO_ZERO_COMPONENTS = new Set([
  "Laboratory analysis electricity use EU",
  "Laboratory analysis electricity use India",
  "Mass-distance-based CI emissions samples to EU",
  "Mass-distance-based CI emissions samples to India",
  "Sampling consumables",
  "Staff travel flights",
  "Staff travel local",
]);
export const STACK_TEST = {
  flueGasKgPerHour: 5250,
  concentrationPpmByComponent: { "Pyrolyzer CH₄ emissions": 2, "Pyrolyzer CO emissions": 8 },
  fractionDenominator: { ppm: 1, "%": 10_000, dimensionless: 1_000_000 },
} as const;
export const EQUIPMENT = {
  reactor: { identifier: "Mafinga reactor 1", reactorType: "batch", nominalThroughputTph: 0.125 },
  driver: { name: "Demo driver" }, operator: { name: "Demo operator" },
  vehicle: { name: "Demo truck", identifier: "DEMO-MAFINGA", vehicleType: "truck", fuelType: "Diesel", fuelConsumptionLPerKm: 0.3 },
} as const;
export const PERIOD = { start: "2026-09-01", end: "2026-09-30" };
export const CSV = { intervalMinutes: 5, minutesPerHour: 60, hours: 8, millisecondsPerMinute: 60_000, temperatureC: 550, temperatureSwingC: 15, pressureBar: 1.02, pressureSwingBar: 0.01, oscillationRows: 6 };
