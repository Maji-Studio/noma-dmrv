import type { UseFormReturn } from "react-hook-form";
import type { z } from "zod";
import type { DeliveryFormData, deliveryFormSchema } from "@/schemas/deliveries";
import type { DeliveryDrawRequest } from "@/lib/delivery-line-group";
import type { SubBinTake } from "@/lib/output-stock/sub-bin-draw";
import type { TripDrawPreview } from "@/schemas/record-credit-batches";

export type DeliveryFormValues = z.input<typeof deliveryFormSchema>;
export type DeliveryFormApi = UseFormReturn<DeliveryFormValues, unknown, DeliveryFormData>;
export type DeliveryLineData = DeliveryFormData["lines"][number];

/** One order in the trip's credit batch preview: its draw as the save plans it, or a saved order the edit leaves posted. */
export type DeliveryDrawPreview = TripDrawPreview;

/** The save gate of one order's stock draw, reported to the form that owns the button. */
export interface DeliveryLineStatus {
  canSave: boolean;
  /** The button stays pressable while a reached row is empty, so pressing it names the missing reading. */
  submitDisabled: boolean;
  /** Set while this saved order's date, mass and moisture cannot be edited: why, in the operator's words. */
  lockedReason?: string;
  /** The stock preview's refusal, when it is the delivery time (not the mass) that causes it. */
  dateBlockingMessage?: string;
  /** The draw editor holds a change the form fields do not show (a sub-bin reading). */
  drawChanged?: boolean;
  /** Wet mass the bin holds after this line, for the prefill of the next order on it; undefined until known. */
  afterWetKg?: number | null;
  /** The line as the save will send it, for the other orders on its bin; null until complete. */
  request?: DeliveryDrawRequest | null;
  /** A saved order whose mass, moisture, sub-bins or date changed: the save posts its bin again. */
  stockChanged?: boolean;
  /** The stock preview refuses this draw or failed to load, which keeps Save disabled. */
  stockBlocked?: boolean;
  /** What this order takes from each sub-bin of a split bin, for the orders after it; null until known. */
  takes?: Readonly<Record<string, SubBinTake>> | null;
  /** Why this order's credit batch preview waits although it has a bin: its bin's history is loading or failed. */
  creditBatchWait?: "pending" | "error";
  /** This order in the trip's credit batch line beside Save; null until it has a bin. */
  creditBatchPreview?: DeliveryDrawPreview | null;
}

/** What the form calls on an order row at submit, kept by the row in the form's registry. */
export interface DeliveryLineSubmit {
  /** Writes the draw's readings into the form just before its submit runs. */
  beginSubmit: () => void;
  /** Puts the saved sub-bin readings back, after the server refused the changed ones. */
  restoreDraw: () => void;
  /** The line as the server takes it: stock fields only when the stock changed. */
  payload: (draft: DeliveryLineData) => DeliveryLineData;
}
