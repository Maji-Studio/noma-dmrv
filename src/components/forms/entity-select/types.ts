/**
 * Entity Select Types
 * Common types for the searchable entity selection component
 */

export interface EntityOption {
  id: string;
  code: string;
  name: string;
  /** Optional subtitle for additional context (e.g., location, type) */
  subtitle?: string;
  /** Storage bins holding output from failed runs. */
  uncarbonized?: boolean;
  /** The stored record is archived: shown for context, read-only until restored. */
  archived?: boolean;
  /** Visible for context, but cannot be selected. */
  disabled?: boolean;
  /** Structured mass data for forms that render a selected entity's mass. */
  mass?: {
    moisturePercent: number | null;
  };
  /** Live stock shown below the closed select while this option is selected. */
  remainingMass?: {
    /** Remaining wet mass. Null renders the repository's explicit unknown copy. */
    wetKg: number | null;
    /** Omit for wet-only materials; null renders an explicit unknown dry mass. */
    dryKg?: number | null;
    /** What the dry figure measures; biochar unless the option holds feedstock or an Uncarbonized bin. */
    dryLabel?: "dry feedstock" | "dry mass";
    /** Qualifies figures whose delivered mass excludes the order being edited. */
    labelVariant?: "excluding-this-order";
  };
}

export type EntityType =
  | "facility"
  | "reactor"
  | "supplier"
  | "customer"
  | "customerLocation"
  | "driver"
  | "operator"
  | "storageLocation"
  | "vehicle"
  | "feedstockType"
  | "feedstock"
  | "productionRun"
  | "application"
  | "formulation"
  | "biocharProduct"
  | "order"
  | "creditBatch";

interface EntitySelectBaseProps {
  /** Id of the trigger; a wrapping FormField passes its own so the label names the control. */
  id?: string;
  /** Noun used for local-option search and placeholders. */
  optionLabel?: string;
  /** Loading state for caller-owned options. */
  isLoading?: boolean;
  /** Current selected value (entity ID) */
  value?: string;
  /** Fallback label when a saved value is absent from caller-owned options. */
  selectedLabel?: string;
  /** Callback when selection changes */
  onChange: (value: string | undefined) => void;
  onBlur?: () => void;
  /** Placeholder text */
  placeholder?: string;
  /** Disables all picker interaction, including editing. */
  disabled?: boolean;
  /** Locks selection while allowing an Edit-only menu for the selected entity. */
  selectionLocked?: boolean;
  /** Loading error for caller-owned options; does not mark the field invalid. */
  loadError?: Error | null;
  /** Field validation error styling. */
  error?: boolean;
  /** Optional className for styling */
  className?: string;
  /** Description ids supplied by a wrapping FormField. */
  "aria-describedby"?: string;
  /** Invalid state supplied by a wrapping FormField. */
  "aria-invalid"?: boolean | "true" | "false";
  /** Whether to allow creating new entities inline */
  allowCreate?: boolean;
  /** Label for the quick-add button */
  createLabel?: string;
  /** Callback when quick-add is triggered */
  onCreateNew?: () => void;
  /**
   * For an entity created on its own page rather than in a quick-add dialog
   * (reactors): the "Add new" row opens this page in a new tab, so the form
   * keeps what the operator entered. The options reload when the operator
   * comes back to this tab. `onCreateNew` wins when both are given.
   */
  createHref?: string;
  /** Filter options (e.g., facilityId for filtering reactors by facility) */
  filterBy?: Record<string, string>;
  /** Upstream source value(s); changes re-enable automatic selection after a user clear. */
  dependsOn?: string | null | (string | null | undefined)[];
  /**
   * Option ids to hide from the list — e.g. blend materials already picked on
   * other formulation lines, so each material can only be chosen once. The
   * current `value` is never hidden.
   */
  excludeIds?: readonly string[];
  /** Auto-select when there is exactly one option available */
  autoSelectSingle?: boolean;
  /**
   * Receives the only option's id when `autoSelectSingle` picks it, instead of
   * `onChange`, so a form can treat the pick as a default rather than an edit.
   */
  onAutoSelect?: (id: string) => void;
  /** Always show the search input while dropdown is open */
  alwaysShowSearch?: boolean;
  /** Hide the search input entirely */
  hideSearch?: boolean;
  /**
   * Whether the selected option's remaining-mass caption shows at all. A form
   * that states its own availability cue ("N kg available in this bin") turns
   * it off, so the field carries one stock figure, not two near-identical ones.
   */
  showRemainingMass?: boolean;
  /** Whether the selected option's remaining-mass caption includes dry mass. */
  showRemainingDryMass?: boolean;
  /** Custom formatter for the selected value display */
  formatSelectedLabel?: (entity: EntityOption) => React.ReactNode;
  /**
   * Rendered when the (unsearched) option list is empty: names the upstream
   * prerequisite that produces options and links straight to it, so an empty
   * picker is a next step, not a dead end (QA 2026-07-21 F4/isometric).
   */
  emptyHint?: {
    message: string;
    href?: string;
    linkLabel?: string;
  };
  /**
   * Renders an explicit "none" choice at the top of the list, selected while
   * `value` is empty. Use when an empty selection is a deliberate state the
   * operator should see named (e.g. "None (Pure biochar)"), not a blank
   * placeholder. Selecting it calls `onChange("")`.
   */
  noneOption?: {
    label: string;
    subtitle?: string;
  };
  /** Open the shared edit modal for the selected entity. */
  allowEdit?: boolean;
  /** Opens the selected entity without changing the value. */
  onEditSelected?: () => void;
  /** Overrides the default Edit <selectedOption.name> label. */
  editLabel?: string;
  /**
   * The RHF field path this picker writes, set as `data-field-name` on the
   * trigger so the form error summary can find and focus it when `id` differs.
   */
  fieldName?: string;

}

/** A picker has either a server entity type or a caller-owned list. */
export type EntitySelectProps = EntitySelectBaseProps & (
  /** Server-backed search. */
  | { entityType: EntityType; options?: undefined }
  /** Caller-owned options use local search and disable all entity queries. */
  | { entityType?: EntityType; options: readonly EntityOption[] }
);

export interface UseEntityOptionsParams {
  entityType: EntityType;
  search?: string;
  filterBy?: Record<string, string>;
  enabled?: boolean;
}

export interface QuickAddDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (entity: EntityOption) => void;
  entityType: EntityType;
  filterBy?: Record<string, string>;
}
