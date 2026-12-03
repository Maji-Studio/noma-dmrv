// @vitest-environment jsdom
import { VEHICLE_UNSET_OPTION_ID, vehicleRowId } from "@/lib/certification/removal-template-setup-vehicles";
import { errorBox } from "../../../../tests/helpers/error-box-text";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assignmentsFromPlan } from "@/lib/certification/removal-template-setup-plan";
import { StaleVersionError } from "@/lib/stale-version";
import { RemovalTemplateSetupFlow } from "./setup-flow";
import { REMOVAL_TEMPLATE_BLOCKERS } from "@/lib/certification/removal-template-blockers";
import { addedComponent, component, dieselSource, electricityClash, operating, option, setupData, startupDefault, template, TRIKE_LEGS, TRUCK_LEGS, oldTransport, vehicleDecision } from "./test-support";

const onClose = vi.fn();
const mutateAsync = vi.fn();
const never = () => new Promise(() => undefined);
const success = vi.fn();
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ success }) }));
const applyMutation = { mutateAsync, isPending: false } as unknown as React.ComponentProps<typeof RemovalTemplateSetupFlow>["apply"];

const FACILITY = "11111111-1111-4111-8111-111111111111";
const withDecisions = template("tpl-protocol", "Protocol default", { decisions: [electricityClash, dieselSource] });
const nothingToDecide = template("tpl-ready", "Sandbox template", { defaults: [startupDefault] });
const BATCH_VERSIONS = [
  { id: "22222222-2222-4222-8222-222222222222", expectedVersion: 3, removalTemplateId: null },
  { id: "33333333-3333-4333-8333-333333333333", expectedVersion: 1, removalTemplateId: null },
];
const withImpact = (base: typeof nothingToDecide, impact: Partial<typeof nothingToDecide>) => ({ ...base, ...impact });

function renderFlow(data = setupData({ fitting: [withDecisions, nothingToDecide] }), props: Partial<React.ComponentProps<typeof RemovalTemplateSetupFlow>> = {}) {
  return render(
    <RemovalTemplateSetupFlow data={data} facilityId={FACILITY} templateId={null} step={null} onReload={vi.fn()} onClose={onClose} apply={applyMutation} {...props} />,
  );
}

beforeEach(() => { vi.clearAllMocks(); mutateAsync.mockResolvedValue({}); });
afterEach(cleanup);

describe("RemovalTemplateSetupFlow", () => {
  it("lists templates one per line, preselects nothing when several fit, and Next waits for a pick", () => {
    renderFlow();
    expect((screen.getByRole("radio", { name: /Protocol default/ }) as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByText("Pick a template to continue.")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Pick the template" })).toBeTruthy();
    expect(screen.getByText("3 components. 3 to decide.")).toBeTruthy();
    expect(screen.getByText("1 component. Nothing to decide.")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: /Protocol default/ }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByRole("heading", { name: "Check what changes" })).toBeTruthy();
  });

  it("names the vehicle types that start without a component on the template card", () => {
    renderFlow(setupData({ fitting: [template("tpl-fleet", "Fleet", { decisions: [vehicleDecision] })] }));
    expect(screen.getByText("2 components. 2 vehicle types to map.")).toBeTruthy();
  });

  it("counts only the choices still open on the template card, not mapped vehicle rows", () => {
    const mapped = { ...vehicleDecision, vehicleRows: [vehicleDecision.vehicleRows![0]] };
    renderFlow(setupData({ fitting: [template("tpl-mapped", "All mapped", { decisions: [mapped] })] }));
    expect(screen.getByText("2 components. Nothing to decide.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect((screen.getByLabelText("Trike") as HTMLSelectElement).value).toBe("trike-legs");
  });

  it("has two steps, Template and Check, and no Apply or Decisions step", () => {
    renderFlow(setupData({ fitting: [nothingToDecide] }));
    expect(screen.queryByRole("button", { name: /^Decisions/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Apply/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByRole("button", { name: "Set template" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("heading", { name: "Pick the template" })).toBeTruthy();
  });

  it("keeps the Set template label busy and disables Back and Cancel while the save is pending", () => {
    const pending = { mutateAsync, isPending: true } as unknown as React.ComponentProps<typeof RemovalTemplateSetupFlow>["apply"];
    renderFlow(setupData({ fitting: [nothingToDecide] }), { step: "check", templateId: "tpl-ready", apply: pending });
    expect((screen.getByRole("button", { name: "Set template" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Back" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Cancel" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("lists templates that do not fit as disabled rows marked Does not fit, with their reason", () => {
    const unfit = { id: "tpl-unfit", name: "Wrong tier", reason: "The storage component does not match this facility's durability tier." };
    renderFlow(setupData({ fitting: [nothingToDecide], notFitting: [unfit] }));
    const radio = screen.getByRole("radio", { name: /Wrong tier/ }) as HTMLInputElement;
    expect(radio.disabled).toBe(true);
    expect(screen.getByText("Does not fit")).toBeTruthy();
    expect(screen.getByText(unfit.reason)).toBeTruthy();
    expect((screen.getByRole("radio", { name: /Sandbox template/ }) as HTMLInputElement).checked).toBe(true);
  });

  it("groups the choices by source, with From noma and Isometric component headings, and holds Set template until they are answered", () => {
    renderFlow(setupData({ fitting: [withDecisions] }), { step: "check", templateId: "tpl-protocol" });
    expect(screen.getByRole("heading", { name: "Diesel from production runs" })).toBeTruthy();
    expect(screen.getAllByText("From noma").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Isometric component").length).toBeGreaterThan(0);
    expect((screen.getByLabelText("Generator diesel") as HTMLSelectElement).value).toBe("");
    expect((screen.getByLabelText("Startup diesel") as HTMLSelectElement).value).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Set template" }));
    expect(screen.getByText("Pick a component for Electricity from production runs. Pick a component or No component for Generator diesel and Startup diesel.")).toBeTruthy();
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  it("offers a No component choice per source and says which component then takes a manual entry", () => {
    renderFlow(setupData({ fitting: [withDecisions] }), { step: "check", templateId: "tpl-protocol" });
    expect(screen.queryByText(/takes a manual entry\./)).toBeNull();
    fireEvent.change(screen.getByLabelText("Generator diesel"), { target: { value: "none" } });
    fireEvent.change(screen.getByLabelText("Startup diesel"), { target: { value: "none" } });
    expect(screen.getByText("Biomass processing fuel usage takes a manual entry.")).toBeTruthy();
    expect(screen.queryByText(/Neither, entry|Emissions entry/)).toBeNull();
    fireEvent.change(screen.getByRole("combobox", { name: "Electricity from production runs" }), { target: { value: "pyrolyzer" } });
    fireEvent.click(screen.getByRole("button", { name: "Set template" }));
    expect(screen.queryByText(/to decide/)).toBeNull();
    expect(mutateAsync.mock.calls[0][0].answers).toEqual({ "clash:run-electricity": "pyrolyzer", fuel: "entry" });
  });

  it("frees a component from its other source when it is picked again", () => {
    renderFlow(setupData({ fitting: [withDecisions] }), { step: "check", templateId: "tpl-protocol" });
    fireEvent.change(screen.getByLabelText("Generator diesel"), { target: { value: "fuel" } });
    fireEvent.change(screen.getByLabelText("Startup diesel"), { target: { value: "fuel" } });
    expect((screen.getByLabelText("Generator diesel") as HTMLSelectElement).value).toBe("");
    expect((screen.getByLabelText("Startup diesel") as HTMLSelectElement).value).toBe("fuel");
  });

  it("sends fingerprints, answers and the batch snapshot, no overrides, then closes the dialog", async () => {
    renderFlow(setupData({ fitting: [withDecisions] }), { step: "check", templateId: "tpl-protocol" });
    fireEvent.change(screen.getByRole("combobox", { name: "Electricity from production runs" }), { target: { value: "pyrolyzer" } });
    fireEvent.change(screen.getByLabelText("Generator diesel"), { target: { value: "fuel" } });
    fireEvent.change(screen.getByLabelText("Startup diesel"), { target: { value: "none" } });
    fireEvent.click(screen.getByRole("button", { name: "Set template" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(mutateAsync).toHaveBeenCalledWith({
      facilityId: FACILITY,
      removalTemplateId: "tpl-protocol",
      fingerprints: { semanticFingerprint: "tpl-protocol-semantic", fullFingerprint: "tpl-protocol-full" },
      planFingerprint: "tpl-protocol-plan",
      answers: { "clash:run-electricity": "pyrolyzer", fuel: "run-genset-diesel" },
      overrides: {},
      batchVersions: BATCH_VERSIONS,
    });
    expect(success).toHaveBeenCalled();
  });

  it("does not offer a source another component already owns, and its answers pass assignmentsFromPlan", async () => {
    const taken = template("tpl-taken", "Startup default", { decisions: [dieselSource], defaults: [startupDefault] });
    renderFlow(setupData({ fitting: [taken] }), { step: "check", templateId: "tpl-taken" });
    expect(screen.queryByLabelText("Startup diesel")).toBeNull();
    expect(screen.getByText("Startup fuel usage")).toBeTruthy();
    expect(screen.queryByText(/fills it/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Set template" }));
    expect(await screen.findByText("Pick a component or No component for Generator diesel.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Generator diesel"), { target: { value: "fuel" } });
    fireEvent.click(screen.getByRole("button", { name: "Set template" }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalled());
    const { answers } = mutateAsync.mock.calls[0][0];
    expect(answers).toEqual({ fuel: "run-genset-diesel" });
    expect(() => assignmentsFromPlan(taken.plan, answers, {})).not.toThrow();
  });

  it("names only the blank row when another diesel row already has No component", async () => {
    renderFlow(setupData({ fitting: [withDecisions] }), { step: "check", templateId: "tpl-protocol" });
    fireEvent.change(screen.getByRole("combobox", { name: "Electricity from production runs" }), { target: { value: "pyrolyzer" } });
    fireEvent.change(screen.getByLabelText("Generator diesel"), { target: { value: "none" } });
    fireEvent.click(screen.getByRole("button", { name: "Set template" }));
    expect(await screen.findByText("Pick a component or No component for Startup diesel.")).toBeTruthy();
    expect(screen.queryByText(/for Generator diesel/)).toBeNull();
    expect(mutateAsync).not.toHaveBeenCalled();
    expect((screen.getByLabelText("Generator diesel") as HTMLSelectElement).value).toBe("none");
    fireEvent.change(screen.getByLabelText("Startup diesel"), { target: { value: "fuel" } });
    fireEvent.click(screen.getByRole("button", { name: "Set template" }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalled());
    expect(mutateAsync.mock.calls[0][0].answers).toEqual({ "clash:run-electricity": "pyrolyzer", fuel: "run-startup-diesel" });
  });

  it("blocks Set template while one diesel row is blank, even when the only component is picked for the other", async () => {
    const onlyDiesel = template("tpl-diesel", "Diesel only", { decisions: [dieselSource] });
    renderFlow(setupData({ fitting: [onlyDiesel] }), { step: "check", templateId: "tpl-diesel" });
    fireEvent.change(screen.getByLabelText("Generator diesel"), { target: { value: "fuel" } });
    fireEvent.click(screen.getByRole("button", { name: "Set template" }));
    expect(await screen.findByText("Pick a component or No component for Startup diesel.")).toBeTruthy();
    expect(mutateAsync).not.toHaveBeenCalled();
    expect((screen.getByLabelText("Startup diesel") as HTMLSelectElement).getAttribute("aria-invalid")).toBe("true");
    fireEvent.change(screen.getByLabelText("Startup diesel"), { target: { value: "none" } });
    expect((screen.getByLabelText("Startup diesel") as HTMLSelectElement).getAttribute("aria-invalid")).not.toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Set template" }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalled());
  });

  it("names the clash and the blank diesel row together in the notice", async () => {
    renderFlow(setupData({ fitting: [withDecisions] }), { step: "check", templateId: "tpl-protocol" });
    fireEvent.change(screen.getByLabelText("Generator diesel"), { target: { value: "fuel" } });
    fireEvent.click(screen.getByRole("button", { name: "Set template" }));
    expect(await screen.findByText("Pick a component for Electricity from production runs. Pick a component or No component for Startup diesel.")).toBeTruthy();
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  it("shows a single-row clash without column headers, the heading naming its select", () => {
    renderFlow(setupData({ fitting: [template("tpl-clash", "Clash only", { decisions: [electricityClash] })] }), { step: "check", templateId: "tpl-clash" });
    expect(screen.queryByText("From noma")).toBeNull();
    expect(screen.queryByText("Isometric component")).toBeNull();
    expect(screen.getByRole("combobox", { name: "Electricity from production runs" })).toBeTruthy();
  });

  it("shows a source another component owns as plain text that reads in the arrow's direction", () => {
    const taken = template("tpl-taken", "Startup default", { decisions: [dieselSource], defaults: [startupDefault] });
    renderFlow(setupData({ fitting: [taken] }), { step: "check", templateId: "tpl-taken" });
    const label = screen.getByText("Startup diesel");
    expect(label.tagName).not.toBe("LABEL");
    expect(label.closest("li")?.textContent).toContain("Startup dieselfills Startup fuel usage");
  });

  it("treats a diesel decision whose sources are all owned elsewhere as answered, with no red row or notice", async () => {
    const gensetDefault = { ...startupDefault, ...component("genset", "Generator fuel usage"), proposal: option("run-genset-diesel", "run-genset-diesel", { genset: operating("run-genset-diesel") }), options: [option("run-genset-diesel", "run-genset-diesel", { genset: operating("run-genset-diesel") })] };
    const allTaken = template("tpl-all-taken", "All taken", { decisions: [dieselSource], defaults: [startupDefault, gensetDefault] });
    renderFlow(setupData({ fitting: [allTaken] }), { step: "check", templateId: "tpl-all-taken" });
    expect(screen.queryByLabelText("Generator diesel")).toBeNull();
    expect(screen.getByText("Generator fuel usage")).toBeTruthy();
    expect(screen.getByText("Biomass processing fuel usage takes a manual entry.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Set template" }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalled());
    expect(screen.queryByText(/Pick a component/)).toBeNull();
  });

  it("with no vehicles shows the nested empty state linking to Vehicles, no column headers, and Set template stays available", async () => {
    const empty = template("tpl-empty", "No fleet", { decisions: [{ ...vehicleDecision, vehicleRows: [] }] });
    renderFlow(setupData({ fitting: [empty] }), { step: "check", templateId: "tpl-empty" });
    expect(screen.queryByText("From noma")).toBeNull();
    expect(screen.getByRole("link", { name: "Vehicles page" }).getAttribute("href")).toBe("/vehicles");
    fireEvent.click(screen.getByRole("button", { name: "Set template" }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalled());
  });

  describe("vehicle rows", () => {
    const withVehicles = template("tpl-vehicles", "Vehicle template", { decisions: [vehicleDecision] });
    const renderVehicles = (plan = withVehicles) => renderFlow(setupData({ fitting: [plan] }), { step: "check", templateId: plan.id });

    it("shows one row per vehicle type under Delivery transport legs; the mapped one keeps its component", () => {
      renderVehicles();
      expect(screen.getByRole("heading", { name: "Delivery transport legs" })).toBeTruthy();
      expect((screen.getByLabelText("Trike") as HTMLSelectElement).value).toBe("trike-legs");
      expect((screen.getByLabelText("Truck") as HTMLSelectElement).value).toBe(VEHICLE_UNSET_OPTION_ID);
      expect((screen.getByLabelText("Van") as HTMLSelectElement).value).toBe(VEHICLE_UNSET_OPTION_ID);
      expect(screen.getAllByRole("option", { name: "No component" })).toHaveLength(3);
    });

    it("sends the answered rows by row id, and an unset row does not hold Set template", async () => {
      renderVehicles();
      fireEvent.change(screen.getByLabelText("Truck"), { target: { value: "truck-legs" } });
      fireEvent.click(screen.getByRole("button", { name: "Set template" }));
      await waitFor(() => expect(onClose).toHaveBeenCalled());
      // Van stays unset and unanswered; the save goes through.
      expect(mutateAsync.mock.calls[0][0].answers).toEqual({ [vehicleRowId("truck")]: "truck-legs" });
      expect(screen.queryByText(/to decide/)).toBeNull();
    });

    it("lets the operator unset a mapped row and sends the unset option", async () => {
      renderVehicles();
      fireEvent.change(screen.getByLabelText("Trike"), { target: { value: VEHICLE_UNSET_OPTION_ID } });
      fireEvent.click(screen.getByRole("button", { name: "Set template" }));
      await waitFor(() => expect(mutateAsync).toHaveBeenCalled());
      expect(mutateAsync.mock.calls[0][0].answers).toEqual({ [vehicleRowId("trike")]: VEHICLE_UNSET_OPTION_ID });
    });

    it("names the component that takes a manual entry, also while a row stays on No component", () => {
      renderVehicles();
      // Truck and Van start unset, so the truck component is unfed from the start.
      expect(screen.getByText("Biochar transport by truck takes a manual entry.")).toBeTruthy();
      fireEvent.change(screen.getByLabelText("Truck"), { target: { value: "truck-legs" } });
      expect(screen.queryByText(/takes a manual entry\./)).toBeNull();
      fireEvent.change(screen.getByLabelText("Trike"), { target: { value: "truck-legs" } });
      // Van is still unset.
      expect(screen.getByText("Biochar transport by trike takes a manual entry.")).toBeTruthy();
    });

    it("does not say a component takes a manual entry when it keeps a historic vehicle mapping", () => {
      const keeper = { ...TRIKE_LEGS, contract: { ...operating("delivery-transport"), vehicleTypes: ["trike"] } } as typeof TRIKE_LEGS;
      const decision = { ...vehicleDecision, components: [keeper, TRUCK_LEGS], vehicleRows: [{ id: vehicleRowId("truck"), vehicleType: "truck", currentComponentId: "truck-legs", unsetOptionId: VEHICLE_UNSET_OPTION_ID }] };
      renderVehicles(template("tpl-history", "History", { decisions: [decision] }));
      expect(screen.queryByText(/takes a manual entry/)).toBeNull();
    });

    it("warns, without blocking, when the picked component still uses the old transport blueprint", async () => {
      const decision = { ...vehicleDecision, components: [TRIKE_LEGS, oldTransport(TRUCK_LEGS)] };
      renderVehicles(template("tpl-old", "Old transport", { decisions: [decision] }));
      expect(screen.queryByText(/needs Mass-distance in Isometric/)).toBeNull();
      fireEvent.change(screen.getByLabelText("Truck"), { target: { value: "truck-legs" } });
      expect(screen.getByText("This component needs Mass-distance in Isometric before a Removal can be sent.")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Set template" }));
      await waitFor(() => expect(mutateAsync).toHaveBeenCalled());
    });

    it("shows the warning once when two rows pick the same old-blueprint component", () => {
      const decision = { ...vehicleDecision, components: [oldTransport(TRIKE_LEGS), TRUCK_LEGS] };
      renderVehicles(template("tpl-old", "Old transport", { decisions: [decision] }));
      fireEvent.change(screen.getByLabelText("Truck"), { target: { value: "trike-legs" } });
      expect(screen.getAllByText(/needs Mass-distance in Isometric/)).toHaveLength(1);
    });
  });

  it("shows Now to After with Not set when nothing is set, and no default or batch checkboxes", () => {
    renderFlow(setupData({ fitting: [nothingToDecide] }), { step: "check", templateId: "tpl-ready" });
    expect(screen.getByText("Removal template now")).toBeTruthy();
    expect(screen.getByText("Not set")).toBeTruthy();
    expect(screen.getByText("After")).toBeTruthy();
    expect(screen.getAllByText("Sandbox template").length).toBeGreaterThan(0);
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByText(/default/i)).toBeNull();
    expect(screen.queryByText(/noma decided/)).toBeNull();
    expect(screen.getByText(/manual entry on each credit batch\./)).toBeTruthy();
  });

  it("names the credit batches that switch and those that keep their template, leaving archived ones out", () => {
    const impact = withImpact(nothingToDecide, {
      batchesThatSwitch: [{ id: "a", code: "CB-3" }, { id: "b", code: "CB-4" }, { id: "c", code: "CB-5" }],
      batchesKept: [
        { id: "d", code: "CB-1", templateName: "Old", reason: "removalSent" },
        { id: "e", code: "CB-2", templateName: "Old", reason: "removalSent" },
        { id: "f", code: "CB-6", templateName: "Old", reason: "certified" },
        { id: "g", code: "CB-0", templateName: "Old", reason: "archived" },
      ],
    });
    renderFlow(setupData({ fitting: [impact], currentTemplateName: "Old" }), { step: "check", templateId: "tpl-ready" });
    const line = screen.getByText(/switch to it\./).closest("p");
    expect(line?.textContent).toBe("Credit batches CB-3, CB-4 and CB-5 switch to it. CB-1 and CB-2 keep their template: their Removals are sent. CB-6 keeps its template: it is certified.");
    expect(screen.getByRole("link", { name: "CB-3" }).getAttribute("href")).toContain("/credit-batches/a");
    expect(screen.queryByText(/CB-0/)).toBeNull();
    expect(screen.getByText("Old")).toBeTruthy();
  });

  it("says plainly when no credit batch switches", () => {
    const none = withImpact(nothingToDecide, { batchesKept: [{ id: "d", code: "CB-1", templateName: "Old", reason: "removalSent" }] });
    renderFlow(setupData({ fitting: [none] }), { step: "check", templateId: "tpl-ready" });
    expect(screen.getByText(/No credit batches switch\./).textContent).toBe("No credit batches switch. CB-1 keeps its template: its Removal is sent.");
  });

  it("shows the server's stale message and offers a reload", async () => {
    const onReload = vi.fn();
    mutateAsync.mockRejectedValue(new StaleVersionError("The template changed in Isometric. Review it again.", { entity: "removal_template_observation", id: "tpl-ready", code: "stale_version" } as never));
    renderFlow(setupData({ fitting: [nothingToDecide] }), { onReload, step: "check", templateId: "tpl-ready" });
    fireEvent.click(screen.getByRole("button", { name: "Set template" }));
    expect(await screen.findByText(errorBox("The template changed in Isometric. Review it again."))).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Reload template" }));
    expect(onReload).toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("shows why a blocked template is Not ready and never offers it", () => {
    const blocked = template("tpl-blocked", "Fixed values missing", { defaults: [startupDefault] }, REMOVAL_TEMPLATE_BLOCKERS.missingFixedDatapoint);
    renderFlow(setupData({ fitting: [withDecisions, blocked] }));
    const radio = screen.getByRole("radio", { name: /Fixed values missing/ }) as HTMLInputElement;
    expect(radio.disabled).toBe(true);
    expect(screen.getByText("Not ready")).toBeTruthy();
    expect(screen.getByText(/Isometric has fixed values without a datapoint in this template/)).toBeTruthy();
  });

  it("keeps Next disabled and says so when every template is blocked", () => {
    const blocked = template("tpl-blocked", "Fixed values missing", { defaults: [startupDefault] }, REMOVAL_TEMPLATE_BLOCKERS.missingFixedDatapoint);
    renderFlow(setupData({ fitting: [blocked] }));
    expect(screen.getByText(/This template cannot be set up yet\./)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Next" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("Cancel closes the dialog without saving", () => {
    renderFlow();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalled();
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  it("sends one save for a double click", () => {
    mutateAsync.mockImplementation(never);
    renderFlow(setupData({ fitting: [nothingToDecide] }), { step: "check", templateId: "tpl-ready" });
    const save = screen.getByRole("button", { name: "Set template" });
    fireEvent.click(save);
    fireEvent.click(save);
    expect(mutateAsync).toHaveBeenCalledTimes(1);
  });

  it("keeps the batch versions and fingerprints the draft started with when the data refreshes", async () => {
    const view = renderFlow(setupData({ fitting: [nothingToDecide] }), { step: "check", templateId: "tpl-ready" });
    const refreshed = setupData({
      fitting: [{ ...nothingToDecide, planFingerprint: "newer-plan" }],
      batchVersions: [{ id: "22222222-2222-4222-8222-222222222222", expectedVersion: 9, removalTemplateId: null }],
    });
    view.rerender(<RemovalTemplateSetupFlow data={refreshed} facilityId={FACILITY} templateId="tpl-ready" step="check" onReload={vi.fn()} onClose={onClose} apply={applyMutation} />);
    fireEvent.click(screen.getByRole("button", { name: "Set template" }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalled());
    const sent = mutateAsync.mock.calls[0][0];
    expect(sent.planFingerprint).toBe("tpl-ready-plan");
    expect(sent.batchVersions).toEqual(BATCH_VERSIONS);
  });

  it("never opens another template when the requested one is not offered, and says why", () => {
    const unfit = { id: "tpl-unfit", name: "Wrong tier", reason: "The storage component does not match this facility's durability tier." };
    renderFlow(setupData({ fitting: [nothingToDecide, withDecisions], notFitting: [unfit] }), { templateId: "tpl-unfit", step: "check" });
    expect(screen.getByRole("heading", { name: "Pick the template" })).toBeTruthy();
    expect(screen.getAllByRole("radio").every((radio) => !(radio as HTMLInputElement).checked)).toBe(true);
    cleanup();
    renderFlow(setupData({ fitting: [nothingToDecide] }), { templateId: "tpl-gone", step: "check" });
    expect(screen.getByText(/not in this Isometric project/)).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: /Sandbox template/ }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByRole("heading", { name: "Check what changes" })).toBeTruthy();
  });

  it("offers a way out when no template fits", () => {
    renderFlow(setupData({ fitting: [] }));
    expect(screen.getByText(/No Removal template in Tanzania biochar fits this facility/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open Settings, Facilities" }).getAttribute("href")).toContain("/settings/facilities");
    expect((screen.getByRole("button", { name: "Next" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("asks an added component explicitly, with nothing preselected", () => {
    const added = template("tpl-added", "Changed template", { decisions: [addedComponent] });
    renderFlow(setupData({ fitting: [added] }), { step: "check", templateId: "tpl-added" });
    expect(screen.getByRole("heading", { name: "Added to the template" })).toBeTruthy();
    expect(screen.getByText("Filled by")).toBeTruthy();
    expect((screen.getByLabelText("Staff transport") as HTMLSelectElement).value).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Set template" }));
    expect(screen.getByText("Pick what fills Staff transport.")).toBeTruthy();
  });
});
