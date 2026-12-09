/**
 * Form Entity Select
 * Entity select component with React Hook Form integration
 */
"use client";

import { useId } from "react";
import { useController, type Control, type FieldPath, type FieldValues } from "react-hook-form";
import { FormField } from "../form-field";
import type { CertFieldStatus } from "@/components/ui/certification-field-tag";
import { useClearOnDependencyChange } from "@/hooks/use-clear-on-dependency-change";
import { EntitySelect } from "./entity-select";
import { useSelectDefault } from "./use-select-default";
import type { EntitySelectProps, EntityType } from "./types";

/** How a value reached the field: `asDefault` when it became the form's baseline. */
export interface EntityPickChange {
  asDefault: boolean;
}

interface FormEntitySelectProps<
  TFieldValues extends FieldValues = FieldValues,
  TName extends FieldPath<TFieldValues> = FieldPath<TFieldValues>,
  TTransformed = TFieldValues,
> {
  /** React Hook Form control object */
  control: Control<TFieldValues, unknown, TTransformed>;
  /** Preserve a caller's existing field id. */
  id?: string;
  /** Field name in the form */
  name: TName;
  /** Label for the field */
  label: string;
  /** The type of entity to select */
  entityType: EntityType;
  /** Placeholder text */
  placeholder?: string;
  /** Helper text displayed below the field */
  helperText?: string;
  /** Whether the field is disabled */
  disabled?: boolean;
  selectionLocked?: EntitySelectProps["selectionLocked"];
  /** Whether to allow creating new entities inline */
  allowCreate?: boolean;
  /** Label for the quick-add button */
  createLabel?: string;
  /** Callback when quick-add is triggered */
  onCreateNew?: () => void;
  /**
   * Optional side effect after the form value changes, including the
   * automatic pick of a lone option. On a pick that became the field's
   * default (`change.asDefault`), a side effect that sets other fields should
   * set them as defaults too (`resetField`), or the untouched form turns dirty.
   */
  onChange?: (value: string | undefined, change: EntityPickChange) => void;
  /** Filter options (e.g., facilityId for filtering reactors by facility) */
  filterBy?: Record<string, string>;
  /** Option ids to hide (e.g. materials already picked on other lines). */
  excludeIds?: readonly string[];
  /** Whether the field is required */
  required?: boolean;
  /** Shows the CERT chip on the label; `certifyStatus` is the saved record's state (see docs/forms.md, CERT chip status). */
  certifyRequired?: boolean;
  certifyStatus?: CertFieldStatus;
  /**
   * Auto-select when there is exactly one option (defaults to true when
   * required). On an untouched form the pick is the field's default, not an edit.
   */
  autoSelectSingle?: boolean;
  /** Always show the search input while dropdown is open */
  alwaysShowSearch?: boolean;
  /** Hide the search input entirely */
  hideSearch?: boolean;
  /** Whether the selected option's remaining-mass caption includes dry mass. */
  showRemainingDryMass?: EntitySelectProps["showRemainingDryMass"];
  /**
   * Dependency value(s) for cascading selects.
   * When any value changes, the selected value is cleared automatically.
   * Accepts a single value or an array for multi-dependency cascades.
   *
   * @example
   * // Single dependency: bin clears when feedstock type changes
   * <FormEntitySelect dependsOn={watchedFeedstockTypeId} ... />
   *
   * // Multiple dependencies: bin clears when feedstock type OR facility changes
   * <FormEntitySelect dependsOn={[watchedFeedstockTypeId, watchedFacilityId]} ... />
   */
  dependsOn?: EntitySelectProps["dependsOn"];
  /** Empty-list hint naming the upstream prerequisite (see EntitySelectProps). */
  emptyHint?: EntitySelectProps["emptyHint"];
  /** Also available when selection is locked with selectionLocked. */
  allowEdit?: boolean;
  onEditSelected?: EntitySelectProps["onEditSelected"];
  editLabel?: string;
}

export function FormEntitySelect<
  TFieldValues extends FieldValues = FieldValues,
  TName extends FieldPath<TFieldValues> = FieldPath<TFieldValues>,
  TTransformed = TFieldValues,
>({
  control,
  id: suppliedId,
  name,
  label,
  entityType,
  placeholder,
  helperText,
  disabled = false,
  selectionLocked = false,
  allowCreate = false,
  createLabel,
  onCreateNew,
  onChange,
  filterBy,
  excludeIds,
  required,
  certifyRequired,
  certifyStatus,
  autoSelectSingle,
  alwaysShowSearch = false,
  hideSearch = false,
  showRemainingDryMass = true,
  dependsOn,
  emptyHint,
  allowEdit,
  onEditSelected,
  editLabel,
}: FormEntitySelectProps<TFieldValues, TName, TTransformed>) {
  const generatedId = useId();
  const id = suppliedId ?? generatedId;
  const { field, fieldState } = useController({ control, name });
  const setOwnChange = useSelectDefault(control);

  useClearOnDependencyChange(dependsOn, (value) => setOwnChange(name, value, field.onChange));

  return (
    <FormField
      id={id}
      label={label}
      error={fieldState.error?.message}
      helperText={helperText}
      required={required}
      certifyRequired={certifyRequired}
      certifyStatus={certifyStatus}
    >
      <EntitySelect
        id={id}
        fieldName={name}
        entityType={entityType}
        value={field.value}
        onBlur={field.onBlur}
        onChange={(value) => {
          field.onChange(value);
          onChange?.(value, { asDefault: false });
        }}
        onAutoSelect={(value) => {
          const asDefault = setOwnChange(name, value, field.onChange);
          onChange?.(value, { asDefault });
        }}
        placeholder={placeholder}
        disabled={disabled}
        selectionLocked={selectionLocked}
        error={!!fieldState.error}
        allowCreate={allowCreate}
        createLabel={createLabel}
        onCreateNew={onCreateNew}
        filterBy={filterBy}
        dependsOn={dependsOn}
        excludeIds={excludeIds}
        autoSelectSingle={autoSelectSingle ?? required}
        alwaysShowSearch={alwaysShowSearch}
        hideSearch={hideSearch}
        showRemainingDryMass={showRemainingDryMass}
        emptyHint={emptyHint}
        allowEdit={allowEdit}
        onEditSelected={onEditSelected}
        editLabel={editLabel}
      />
    </FormField>
  );
}
