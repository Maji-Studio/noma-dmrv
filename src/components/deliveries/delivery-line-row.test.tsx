// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { focusField } from "@/components/forms/form-error-summary-dom";
import { DeliveryLineRow } from "./delivery-line-row";

afterEach(cleanup);

it("opens a closed order when the error summary goes to one of its fields", () => {
  const onToggle = vi.fn();
  const { container } = render(
    <form>
      <ul>
        <DeliveryLineRow index={1} summary={{ orderCode: "OR-2", productName: null, binName: null, wetMassKg: null }} open={false} hasError
          panelId="order-1" onToggle={onToggle} onRemove={vi.fn()}>
          <input name="lines.1.deliveredWetMassKg" id="lines.1.deliveredWetMassKg" />
        </DeliveryLineRow>
      </ul>
    </form>,
  );
  expect(focusField(container.querySelector("form"), "lines.1.deliveredWetMassKg")).toBe(true);
  expect(onToggle).toHaveBeenCalledTimes(1);
});
