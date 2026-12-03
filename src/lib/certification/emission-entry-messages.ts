export const REENTER_EMISSION_ENTRY = "Enter the values again for the current component.";
export const ENTRY_FILE_MISSING_INSTRUCTION = "Add a file for each emissions entry with a value.";
export const COMPONENT_FILE_LABEL = "Component file";
export const EMISSION_LINE_FILE_CHANGED = "The component file changed. Reload and review this Removal again.";
export const LINE_FILE_MISSING_INSTRUCTION = "Add a file for the From records amount on this credit batch.";
export const RETURNED_BY_ISOMETRIC_LABEL = "Returned by Isometric";
export const EMISSION_ENTRY_OUTSIDE_CORRECTION_WINDOW = "Keep the entry date within this Removal's period.";
export const ENTRY_HAS_NO_REMOVAL = "No Removal can carry this entry yet. Change its date to fit the Removal period, or wait for a later Removal.";
export const EMPTY_REMOVAL_LINE = "Record a value or confirm that this component has no emissions for this Removal.";
export const DELIVERY_TRANSPORT_CHANGED = "The deliveries counted for transport have changed. Refresh the Removal review.";
export const EMISSION_ENTRIES_CHANGED = "Emissions entries changed. Review the Removal again.";
export const EMISSION_ENTRY_FILE_MISMATCH = "An emissions entry file no longer matches this Removal's entries. Refresh the Removal and submit again.";

export function formatEmissionEntryMessageLabel(parts: {
  componentDisplayName?: string;
  occurredOn?: string;
  creditBatchCode?: string;
}): string {
  return `${parts.componentDisplayName ? `the ${parts.componentDisplayName} entry` : "the emissions entry"}${parts.occurredOn ? ` of ${parts.occurredOn}` : ""}${parts.creditBatchCode ? ` (${parts.creditBatchCode})` : ""}`;
}

export const EMISSION_ENTRY_FILE_UNAVAILABLE = (label: string) => `A file on ${label} is unavailable. Refresh the Removal and submit again.`;
export const EMISSION_ENTRY_FILE_DUPLICATE = (label: string) => `A file on ${label} is attached to more than one entry. Remove the duplicate file and submit again.`;
export const sentEntryOutsideRemovalPeriod = (label: string) =>
  `This Removal sent ${label}, which is now outside the Removal period. Change the entry date to fit the period, or change the application date back.`;
