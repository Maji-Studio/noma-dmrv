import type { CertifierProvider } from "@/schemas/credit-batches";
import type { FeedstockTypeUsage } from "@/schemas/feedstock-types";

export type { CertifierProvider } from "@/schemas/credit-batches";

export interface CreditBatchFeedstockTypeFact {
  id: string;
  name: string | null;
  usage: FeedstockTypeUsage | null;
  isometricFeedstockTypeId: string | null;
}

export interface ApplicationCo2eStoredPreview {
  applicationId: string;
  applicationCode: string;
  co2eStoredTonnes: number | null;
  rawFDurable: number | null;
  fDurable: number | null;
  durabilityCapped: boolean;
  organicCarbonPercent: number | null;
  effectiveSoilTemperatureC: number | null;
  missingInputs: string[];
  warnings: string[];
}

export interface CreditBatchCo2eStoredPreview {
  provider: CertifierProvider | null;
  co2eStoredTonnes: number | null;
  componentKey: string | null;
  moduleVersion: string | null;
  formulaVersion: string | null;
  applicationResults: ApplicationCo2eStoredPreview[];
  missingInputs: string[];
  warnings: string[];
  /**
   * CO₂e stored of the applications a Removal holds: the stored side of the net
   * (#1779). Null when one of them has no figure or a batch-wide gate applies;
   * 0 when no Removal holds an application.
   */
  heldCo2eStoredTonnes: number | null;
  /**
   * Applications no Removal holds yet, and their CO₂e stored. `co2eStoredTonnes`
   * counts them; the net does not. `allOutside`: the batch has applications and
   * no Removal holds any of them, so the net has no stored side.
   */
  notInRemoval: { applicationIds: string[]; co2eStoredTonnes: number | null; allOutside: boolean };
}
