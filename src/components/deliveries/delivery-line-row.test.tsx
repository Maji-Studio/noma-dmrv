// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { focusField } from "@/components/forms/form-error-summary-dom";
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
