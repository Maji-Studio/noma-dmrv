import type { UseFormReturn } from "react-hook-form";
import type { z } from "zod";
import type { DeliveryFormData, deliveryFormSchema } from "@/schemas/deliveries";
import type { RecordCreditBatchPreviewInput } from "@/schemas/record-credit-batches";

export type DeliveryFormValues = z.input<typeof deliveryFormSchema>;
export type DeliveryFormApi = UseFormReturn<DeliveryFormValues, unknown, DeliveryFormData>;
export type DeliveryLineData = DeliveryFormData["lines"][number];

/** One new order's draw as the save plans it with the other orders on its bin; set once its fields are complete. */
export interface DeliveryLineRequest {
  orderId: string;
  storageLocationId: string;
  deliveredWetMassKg: number;
  moisturePercent?: number;
  sources?: { layerId: string; moisturePercent: number }[];
}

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
  /** A new order's complete draw, for the orders after it on the same bin; null until complete. */
  request?: DeliveryLineRequest | null;
  /** Solids this order takes from each sub-bin of a split bin, for the orders after it; null until known. */
  drawnSolids?: Readonly<Record<string, number>> | null;
  /** A new order's credit batch preview input, for the form footer of a one-order delivery. */
  creditBatchPreview?: RecordCreditBatchPreviewInput | null;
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
