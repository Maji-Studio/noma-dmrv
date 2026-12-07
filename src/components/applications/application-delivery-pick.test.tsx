// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApplicationDeliveryOption } from "./mass-utils";

vi.mock("@/hooks/use-organization-settings", async () => {
  const { DEFAULT_ORGANIZATION_SETTINGS } = await import(
    "@/config/organization-settings"
  );
  return {
    useOrganizationDefaultValues: () => ({
      defaults: DEFAULT_ORGANIZATION_SETTINGS,
    }),
  };
});
vi.mock("./application-evidence-panel", () => ({
  ApplicationEvidencePanel: () => null,
}));
vi.mock("./application-supporting-evidence-panel", () => ({
  ApplicationSupportingEvidencePanel: () => null,
}));
vi.mock("./field-position-field", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./field-position-field")>()),
  FieldPositionField: () => null,
}));

import { ApplicationForm } from "./application-form";

const LINE: ApplicationDeliveryOption = {
  id: "line-1",
  deliveryId: "trip-1",
  code: "DL-26-001",
  status: "delivered",
  deliveryDate: "2026-09-22",
  orderCode: "OR-26-001",
  formulationName: "Chicken manure 50/50",
  productBinName: "BCF",
  massDryKg: 450,
  deliveredWetMassKg: 1_000,
  orderQuantityKg: 1_000,
  moistureContentPercent: 55,
  defaultSoilTemperatureC: null,
  facilityDefaultSoilTemperatureC: null,
  destinationGpsLatitude: null,
  destinationGpsLongitude: null,
  alreadyAppliedWetKg: 400,
  alreadyAppliedDryKg: 180,
};
const SECOND_LINE: ApplicationDeliveryOption = {
  ...LINE,
  id: "line-2",
  orderCode: "OR-26-002",
  formulationName: "Pure biochar",
  deliveredWetMassKg: 500,
  alreadyAppliedWetKg: 100,
};

function renderForm(deliveries: ApplicationDeliveryOption[]) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <ApplicationForm deliveries={deliveries} onSubmit={() => undefined} />
    </QueryClientProvider>,
  );
}

async function pickDelivery() {
  fireEvent.click(screen.getByTestId("entity-select-trigger"));
  fireEvent.click(await screen.findByRole("option", { name: /DL-26-001|OR-26-001|Chicken/ }));
}

afterEach(cleanup);

describe("ApplicationDeliveryPick", () => {
  it("asks which order a delivery with two orders gave, preselects none, and prefills the picked line's remainder", async () => {
    renderForm([LINE, SECOND_LINE]);
    await pickDelivery();

    const radios = await screen.findAllByRole("radio");
    expect(radios).toHaveLength(2);
    expect(radios.some((radio) => (radio as HTMLInputElement).checked)).toBe(false);
    const mass = screen.getByRole("spinbutton", { name: /Biochar product applied/ }) as HTMLInputElement;
    expect(mass.value).toBe("");

    fireEvent.click(screen.getByRole("radio", { name: /OR-26-002/ }));

    // Line 2: 500 delivered - 100 applied.
    expect(await screen.findByDisplayValue("400")).toBe(mass);
    expect((screen.getByRole("radio", { name: /OR-26-002/ }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole("radio", { name: /OR-26-001/ }) as HTMLInputElement).checked).toBe(false);
  });

  it("picks the only order of a one-order delivery and shows it as text, not radios", async () => {
    renderForm([LINE]);
    await pickDelivery();

    const readOnly = await screen.findByTestId("application-order-readonly");
    expect(readOnly.textContent).toContain("OR-26-001");
    expect(screen.queryAllByRole("radio")).toHaveLength(0);
    // The line is picked: its remainder (1,000 - 400) is in the applied mass.
    expect(await screen.findByDisplayValue("600")).toBeTruthy();
  });
});

vi.mock("@/hooks/use-facility-context", () => ({
  useFacilityContext: () => ({ facilityId: "facility-1" }),
  useFacilityClock: () => ({ timeZone: "UTC", hint: "" }),
}));
