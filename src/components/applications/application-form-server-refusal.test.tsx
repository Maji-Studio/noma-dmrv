// @vitest-environment jsdom
/**
 * A server refusal shows at the field it names, where the form used to copy
 * the server's custody rules (#1298): the delivery not yet delivered, the
 * application dated before its delivery, and an applied mass over what the
 * delivery has left. Locks are covered with the shared hook.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Application } from "@/db/schema/application";
import { ActionError } from "@/lib/action-error";
import type { RecordLockView } from "@/lib/record-lock-view";
import type { ApplicationDeliveryOption } from "./mass-utils";

vi.mock("@/hooks/use-organization-settings", async () => {
  const { DEFAULT_ORGANIZATION_SETTINGS } = await import("@/config/organization-settings");
  return { useOrganizationDefaultValues: () => ({ defaults: DEFAULT_ORGANIZATION_SETTINGS }) };
});
vi.mock("./application-evidence-panel", () => ({ ApplicationEvidencePanel: ({ boundary, onBoundaryChange }: { boundary: unknown; onBoundaryChange: (value: unknown) => void }) => (
    <button type="button" data-testid="boundary" data-field-name="gisBoundary" onClick={() => onBoundaryChange(EDITED_BOUNDARY)}>{JSON.stringify(boundary)}</button>
  ) }));
vi.mock("./application-supporting-evidence-panel", () => ({ ApplicationSupportingEvidencePanel: () => null }));
vi.mock("./field-position-field", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./field-position-field")>()),
  FieldPositionField: ({ latitude, longitude, onPositionChange }: { latitude: number; longitude: number; onPositionChange: (value: { lat: number; lng: number }) => void }) => (
    <button type="button" name="gpsLatitude" onClick={() => onPositionChange({ lat: -9, lng: 36 })}>{latitude},{longitude}</button>
  ),
}));

import { ApplicationForm } from "./application-form";

const EDITED_BOUNDARY = {
      version: 1, source: "paste", fileName: null, capturedAt: "2026-01-01T00:00:00Z",
      collection: { type: "FeatureCollection", bbox: [0, 0, 1, 1], features: [
        { type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] } },
      ] },
      stats: { features: 1, vertices: 4, areaHectares: 1, bbox: [0, 0, 1, 1], center: [0.5, 0.5] }, notes: [],
    } as const;

const DELIVERY: ApplicationDeliveryOption = {
  id: "11111111-1111-4111-8111-111111111111",
  deliveryId: "22222222-2222-4222-8222-222222222222",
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

const APPLICATION = {
  id: "application-1",
  deliveryLineId: DELIVERY.id,
  applicationDate: new Date("2026-10-02T00:00:00Z"),
  biocharAppliedTons: 0.4,
  biocharAppliedDryTons: 0.18,
  fieldSizeHa: 2,
  fieldIdentifier: "Field 1",
  cropType: "maize",
  applicationMethodType: "manual",
  evidenceMethod: "customer_location",
  gpsLatitude: -8.5,
  gpsLongitude: 35.2,
} as unknown as Application;

const OPEN_LOCK: RecordLockView = { level: "open", heldBy: [], usedBy: [], freeFields: [], howToFree: null, returnedBy: [] };

const refusal = (path: string, message: string) =>
  new ActionError({ error: message, code: "validation_failed", issues: [{ path: [path], code: "validation_failed", message }] });

const LOCK_REASON = "This application is in a Removal sent to Isometric. Correct the Removal first."
const lockRefusal = (path: string) =>
  new ActionError({ error: LOCK_REASON, code: "certification_locked", issues: [{ path: [path], code: "certification_locked", message: LOCK_REASON }] });

function renderRefused(error: ActionError, { footer = null as string | null, edit = () => {}, record = APPLICATION, deliveries = [DELIVERY] } = {}) {
  const onSubmit = vi.fn((_data, onRefusal) => {
    expect(onRefusal(error, "Application was not saved. Try again.")).toBe(footer);
  });
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <ApplicationForm application={record} lock={OPEN_LOCK} deliveries={deliveries} onSubmit={onSubmit} />
    </QueryClientProvider>,
  );
  edit();
  fireEvent.submit(view.container.querySelector("form")!);
  return onSubmit;
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(cleanup);

describe("ApplicationForm server refusals", () => {
  it("shows a delivery that is not delivered at the delivery field", async () => {
    const message = "Delivery DL-26-001 is not marked as delivered. Mark it as delivered before recording an application.";
    const onSubmit = renderRefused(refusal("deliveryLineId", message));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    // The reason shows once, at the field; the summary link names the field only.
    expect(await screen.findAllByText(message)).toHaveLength(1);
    expect(screen.getByText("Not saved. Fix 1 field.")).toBeTruthy();
  });

  it("keeps the server's reason beside a picked order of a delivery with several orders", async () => {
    const second = { ...DELIVERY, id: "33333333-3333-4333-8333-333333333333", orderCode: "OR-26-002" };
    const message = "Delivery DL-26-001 is not marked as delivered. Mark it as delivered before recording an application.";
    const onSubmit = renderRefused(refusal("deliveryLineId", message), { deliveries: [DELIVERY, second] });
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(await screen.findAllByText(message)).toHaveLength(1);
    expect(screen.queryByText("Select the order this field received.")).toBeNull();
  });

  it("shows a date before the delivery at the application date", async () => {
    const message = "Application date cannot be before the delivery date of DL-26-001 (Sep 22, 2026). Choose that day or a later one.";
    const onSubmit = renderRefused(refusal("applicationDate", message));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    // The reason shows once, at the field; the summary link names the field only.
    expect(await screen.findAllByText(message)).toHaveLength(1);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText(/Application date/)));
  });

  it("shows an over-draw at the applied mass, renamed from the operation's field", async () => {
    const message = "Only 600 kg remains in this delivery. Reduce the applied mass.";
    const onSubmit = renderRefused(refusal("appliedWetMassKg", message));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(await screen.findAllByText(new RegExp(message))).toHaveLength(1);
    expect(screen.getByText(/Remaining now/)).toBeTruthy();
  });

  it("marks a changed field that became locked and gives the reason once", async () => {
    const onSubmit = renderRefused(lockRefusal("fieldSizeHa"), {
      footer: LOCK_REASON,
      edit: () => fireEvent.change(screen.getByLabelText(/Field size/), { target: { value: "3" } }),
    });
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(await screen.findAllByText("Not saved. 1 field is locked.")).toHaveLength(1);
    expect(screen.getAllByText("Locked. Your change was not saved.").length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText(LOCK_REASON)).toBeNull();
    expect((screen.getByLabelText(/Field size/) as HTMLInputElement).value).toBe("2");
  });

  it("leaves a whole-record lock on the unchanged delivery to the footer", async () => {
    const onSubmit = renderRefused(lockRefusal("deliveryLineId"), { footer: LOCK_REASON });
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(screen.queryByText("Locked. Your change was not saved.")).toBeNull();
    expect(screen.queryByText(/Not saved\./)).toBeNull();
  });
});

vi.mock("@/hooks/use-facility-context", () => ({
  useFacilityContext: () => ({ facilityId: "facility-1" }),
  useFacilityClock: () => ({ timeZone: "UTC", hint: "" }),
}));

it("restores the committed baseline after an update whose attachment upload failed", async () => {
  const client = new QueryClient();
  let saved = APPLICATION;
  const onSubmit = vi.fn();
  const form = () => <QueryClientProvider client={client}><ApplicationForm application={saved} lock={OPEN_LOCK} deliveries={[DELIVERY]} onSubmit={onSubmit} errorMessage="Application updated, but 1 attachment failed to upload." /></QueryClientProvider>;
  const view = render(form());
  const size = () => screen.getByLabelText(/Field size/) as HTMLInputElement;
  fireEvent.change(size(), { target: { value: "3" } });
  fireEvent.submit(view.container.querySelector("form")!);
  await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
  // The partial-save handler explicitly advances the baseline while the
  // failed upload keeps this same form mounted. Preserve later typed input too.
  saved = { ...APPLICATION, fieldSizeHa: 3, version: 2 };
  fireEvent.change(size(), { target: { value: "3.5" } });
  act(() => onSubmit.mock.calls[0][2](saved));
  view.rerender(form());
  expect(size().value).toBe("3.5");
  onSubmit.mockImplementation((_data, onRefusal) => onRefusal(lockRefusal("fieldSizeHa"), LOCK_REASON));
  // No further typing: the value typed during upload must remain dirty.
  fireEvent.submit(view.container.querySelector("form")!);
  await waitFor(() => expect(screen.getByText("Locked. Your change was not saved.")).toBeTruthy());
  expect(size().value).toBe("3");
});


it("keeps typed input when the same application is refetched while editing", () => {
  const client = new QueryClient();
  const form = (application: Application) => (
    <QueryClientProvider client={client}>
      <ApplicationForm application={application} lock={OPEN_LOCK} deliveries={[DELIVERY]} onSubmit={vi.fn()} />
    </QueryClientProvider>
  );
  const view = render(form(APPLICATION));
  const size = () => screen.getByLabelText(/Field size/) as HTMLInputElement;
  fireEvent.change(size(), { target: { value: "4" } });
  view.rerender(form({ ...APPLICATION, fieldSizeHa: 3, version: 2 }));
  expect(size().value).toBe("4");
});

it("scrolls to the partial-save message again after a second committed update", async () => {
  const client = new QueryClient();
  const message = "Application updated, but 1 attachment failed to upload.";
  const onSubmit = vi.fn((_data, _onRefusal, onCommitted) => onCommitted(APPLICATION));
  const view = render(<QueryClientProvider client={client}><ApplicationForm application={APPLICATION} lock={OPEN_LOCK} deliveries={[DELIVERY]} onSubmit={onSubmit} errorMessage={message} /></QueryClientProvider>);
  for (const attempt of [1, 2]) {
    vi.mocked(Element.prototype.scrollIntoView).mockClear();
    fireEvent.submit(view.container.querySelector("form")!);
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(attempt));
    await waitFor(() => expect(Element.prototype.scrollIntoView).toHaveBeenCalled());
    expect(screen.getByText(message)).toBeTruthy();
  }
});

it("restores registered manual coordinates after a lock", async () => {
  const onSubmit = renderRefused(lockRefusal("gpsLatitude"), {
    footer: LOCK_REASON,
    edit: () => fireEvent.click(screen.getByRole("button", { name: "-8.5,35.2" })),
  });
  await waitFor(() => expect(onSubmit).toHaveBeenCalled());
  expect(screen.getByRole("button", { name: "-8.5,35.2" })).toBeTruthy();
});

it("restores a registered GIS boundary after a lock", async () => {
  const savedBoundary = { ...EDITED_BOUNDARY, capturedAt: "2025-01-01T00:00:00Z" };
  const onSubmit = renderRefused(lockRefusal("gisBoundary"), {
    footer: LOCK_REASON,
    record: { ...APPLICATION, gisBoundary: savedBoundary } as unknown as Application,
    edit: () => fireEvent.click(screen.getByTestId("boundary")),
  });
  await waitFor(() => expect(onSubmit).toHaveBeenCalled());
  expect(screen.getByTestId("boundary").textContent).toBe(JSON.stringify(savedBoundary));
});
