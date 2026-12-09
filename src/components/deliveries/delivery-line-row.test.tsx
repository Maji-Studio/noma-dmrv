// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { focusField } from "@/components/forms/form-error-summary-dom";
import { formatMassKg } from "@/lib/format-utils";
import { DeliveryLineRow } from "./delivery-line-row";

afterEach(cleanup);

function ClosedOrder() {
  const [open, setOpen] = useState(false);
  return (
    <form data-testid="form">
      <ul>
        <DeliveryLineRow index={1} summary={{ orderCode: "OR-2", productName: null, binName: null, wetMassKg: null }} open={open} hasError
          panelId="order-1" onToggle={() => setOpen((value) => !value)} onRemove={vi.fn()}>
          <label htmlFor="lines.1.deliveredWetMassKg">Wet mass</label>
          <input name="lines.1.deliveredWetMassKg" id="lines.1.deliveredWetMassKg" />
        </DeliveryLineRow>
      </ul>
    </form>
  );
}

it("opens a closed order when the error summary goes to one of its fields, and moves focus to the field", async () => {
  Element.prototype.scrollIntoView = vi.fn();
  render(<ClosedOrder />);
  expect(screen.getByRole("button", { name: "Open OR-2" })).toBeTruthy();
  expect(focusField(screen.getByTestId("form"), "lines.1.deliveredWetMassKg")).toBe(true);
  await waitFor(() => expect(screen.getByRole("button", { name: "Close OR-2" })).toBeTruthy());
  await waitFor(() => expect(document.activeElement).toBe(document.getElementById("lines.1.deliveredWetMassKg")));
});

it("keeps the header line on an open order: its code, one remove and the close chevron", () => {
  render(
    <ul>
      <DeliveryLineRow index={0} summary={{ orderCode: "OR-1", productName: "Blend A", binName: "Bin 06", wetMassKg: 1200 }} open hasError={false}
        panelId="order-0" onToggle={vi.fn()} onRemove={vi.fn()}>
        <label htmlFor="lines.0.orderId">Order</label>
        <input id="lines.0.orderId" />
      </DeliveryLineRow>
    </ul>,
  );
  expect(screen.getByText("OR-1")).toBeTruthy();
  expect(screen.getAllByText("Blend A").length).toBeGreaterThan(0);
  expect(screen.getAllByRole("button", { name: /^Remove / })).toHaveLength(1);
  const close = screen.getByRole("button", { name: "Close OR-1" });
  // Trash and chevron sit on the header line, never inside the order's fields.
  const fields = document.getElementById(close.getAttribute("aria-controls")!)!;
  expect(within(fields).queryByRole("button", { name: /^(Remove|Close) / })).toBeNull();
  // The open fields carry the bin and wet mass, so the header does not repeat them.
  expect(screen.queryByText("Bin 06")).toBeNull();
  expect(screen.queryByText(formatMassKg(1200))).toBeNull();
});
