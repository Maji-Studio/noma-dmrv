/**
 * Credit-batch side-sheet view mode, the sections config for EntitySideSheet.
 *
 * The sheet is a preview of the batch page (`/credit-batches/[id]`), which
 * holds the open items, Samples and activity. Certification progress leads,
 * then the batch's identity (mirroring the edit form's section titles), the
 * member production runs closed by the carbon estimate they produce, and notes.
 */
import { creditBatchName } from "@/lib/credit-batch-label";
import { recordHref } from "@/lib/record-links";
import { CompositionCard, DerivedHeadline } from "@/components/forms";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import type { DetailPanelSection } from "@/components/ui/detail-panel";
import type { CreditBatchHealthSummary } from "@/fn/certification";
import type {
  CreditBatchProductionRunOption,
  CreditBatchWithRelations,
} from "@/data-access/credit-batches";
import { StockRows } from "@/components/storage-locations/stock-figures";
import { formatDate, formatTonnes } from "@/lib/format-utils";
import { formatWetDryMass, PERCENT_SCALE } from "@/lib/mass-moisture";
import { CertifiedState, CreditBatchLifecycleSteps } from "./credit-batch-lifecycle";
import { CreditBatchRemovalTemplate } from "./credit-batch-removal-template";
import { SheetLinkRow, SheetLinkRows } from "@/components/ui/sheet-link-row";
import { COMPLETED_PRODUCTION_RUN_STATUS } from "@/lib/production-runs/lifecycle";
import { APPLIED_DRY_LABEL } from "@/lib/credit-batches/batch-page";
import { LOAD_FAILED, TRY_AGAIN_LABEL } from "@/lib/copy-utils";
import { kgToTonnes } from "@/lib/calculations/unit-conversions";
import { claimedProductionInputs, formatFeedstockDryMass, formatInput } from "./claimed-production-inputs";
import { carbonEstimateGap } from "@/lib/certification/carbon-estimate-gap";
import { Notice } from "@/components/ui/notice";
import { CreditBatchEmissionsPanel } from "./credit-batch-emissions-panel";
import { CreditBatchLateRunsNotice, CreditBatchMissingRunsNotice, type LateRunRef, type MissingRunRef } from "./credit-batch-missing-runs-notice";

/** Names the figure, so the headline needs no label of its own. */
const CARBON_ESTIMATE_TITLE = "CO₂e stored, before project emissions";
const CARBON_ESTIMATE_HINT =
  "A local estimate of stored CO₂e before project emissions. The registry result is authoritative.";
/** What the input rows are to the estimate above them. */
const CARBON_ESTIMATE_BASIS =
  "These inputs are not in the estimate. Isometric turns them into project emissions at submission.";
/** Durable fractions read as a percentage with one decimal. */
const DURABILITY_PERCENT_DIGITS = 1;

/**
 * Carbon estimate: one headline figure with the inputs behind it.
 *
 * It closes the Production runs section because the runs listed above it are
 * what it is computed from. The figure is the only thing an operator reads off
 * the block. The physical inputs the registry turns into deductions are the
 * arithmetic behind it, not a competing list, so they sit behind the caption's
 * (i) as label and figure rows.
 *
 * The caption names the figure, so the headline carries no label of its own.
 * There is no gross-to-net chain to draw here: noma submits input quantities
 * and Isometric applies the emission factors (ADR 0018, ADR 0020), so no local
 * emission figure exists to subtract.
 */
function CreditBatchCarbonEstimate({
  creditBatch,
  productionRuns,
  isLoadingRuns,
  runsError,
  failedRuns,
}: {
  creditBatch: CreditBatchWithRelations;
  productionRuns: CreditBatchProductionRunOption[];
  isLoadingRuns: boolean;
  runsError: Error | null;
  failedRuns: FailedContributorRuns;
}) {
  // What the Removal sends: members and failed contributors, never running runs (#1779).
  const { totals, runningLine, failedLine } = claimedProductionInputs(productionRuns, new Set(creditBatch.productionRunIds), failedRuns.runs);
  const estimate = creditBatch.co2eStoredPreview?.co2eStoredTonnes ?? null;
  const gap = estimate == null ? carbonEstimateGap(creditBatch.co2eStoredPreview?.missingInputs ?? []) : null;
  const inputRows = [
    {
      label: "Feedstock dry mass",
      value: formatFeedstockDryMass(totals.feedstockDryKg),
    },
    { label: "Diesel", value: formatInput(totals.dieselLiters, "L") },
    {
      label: "Grid electricity",
      value: formatInput(totals.electricityKwh, "kWh"),
    },
  ];
  const runsPending = Boolean(runsError || failedRuns.error) || isLoadingRuns || failedRuns.isLoading;

  return (
    <CompositionCard
      title={CARBON_ESTIMATE_TITLE}
      hint={CARBON_ESTIMATE_HINT}
      headline={<DerivedHeadline
        value={estimate == null ? null : `≈ ${formatTonnes(estimate, { unit: "t CO₂e" })}`}
        sub={gap ?? undefined}
      />}
      explanation={
        <div className="flex flex-col gap-8">
          {runsPending ? (
            <StockRows
              label="Production inputs"
              rows={[{
                label: "Production inputs",
                value: (
                  <span aria-busy={isLoadingRuns || failedRuns.isLoading || undefined} className="text-[var(--color-text-tertiary)]">
                    {runsError || failedRuns.error ? `${LOAD_FAILED}. Reload the page.` : "Loading…"}
                  </span>
                ),
              }]}
            />
          ) : (
            <div className="flex flex-col gap-4">
              <StockRows label="Production inputs claimed by this batch" rows={inputRows} />
              {failedLine && <p className="body-caption text-[var(--color-text-secondary)]">{failedLine}</p>}
              {runningLine && <p className="body-caption text-[var(--color-text-secondary)]">{runningLine}</p>}
            </div>
          )}
          <p className="body-caption text-[var(--color-text-tertiary)]">
            {CARBON_ESTIMATE_BASIS}
          </p>
        </div>
      }
    />
  );
}

/** A durable fraction (0 to 1) as a percentage with one decimal. */
function formatDurabilityPercent(fraction: number): string {
  return `${(fraction * PERCENT_SCALE).toFixed(DURABILITY_PERCENT_DIGITS)}%`;
}

export function durabilityLabel(value: CreditBatchWithRelations["durabilityOption"]) {
  return value === "200_year" ? "200 years" : "1,000 years";
}

function ProductionRunLink({
  run,
  facilityId,
}: {
  run: CreditBatchProductionRunOption;
  facilityId: string;
}) {
  return (
    <SheetLinkRow
      href={recordHref("productionRun", run.id, { facilityId })}
      ariaLabel={`Open production run from ${formatDate(run.date)}${
        run.biocharStorageName ? ` in ${run.biocharStorageName}` : ""
      }`}
      primary={formatDate(run.date)}
      secondary={run.biocharStorageName}
      meta={
        <>
          {run.status !== COMPLETED_PRODUCTION_RUN_STATUS && (
            <StatusBadge status={run.status} size="small" />
          )}
          <span className="body-caption tabular-nums text-[var(--color-text-tertiary)]">
            {formatWetDryMass({
              wetKg: run.biocharOutputKg,
              dryKg: run.biocharDryMassKg,
            })}
          </span>
        </>
      }
    />
  );
}

interface CreditBatchRunsContentProps {
  creditBatch: CreditBatchWithRelations;
  productionRuns: CreditBatchProductionRunOption[];
  isLoadingRuns: boolean;
  runsError: Error | null;
  isRetryingRuns: boolean;
  onRetryRuns: () => void;
}

function CreditBatchRunsContent({
  creditBatch,
  productionRuns: allRuns,
  isLoadingRuns,
  runsError,
  isRetryingRuns,
  onRetryRuns,
}: CreditBatchRunsContentProps) {
  // A marked batch takes no new runs, so running runs are not previews of it.
  const productionRuns = creditBatch.certifiedAt != null
    ? allRuns.filter((run) => run.status === COMPLETED_PRODUCTION_RUN_STATUS)
    : allRuns;
  if (runsError) {
    return (
      <Notice
        tone="warning"
        action={
          <Button
            variant="weak"
            size="small"
            busy={isRetryingRuns}
            onClick={onRetryRuns}
          >
            {TRY_AGAIN_LABEL}
          </Button>
        }
      >
        The linked production runs could not be loaded.
      </Notice>
    );
  }

  if (isLoadingRuns) {
    return (
      <span className="body-caption text-[var(--color-text-tertiary)]" aria-busy>
        Loading production runs…
      </span>
    );
  }

  if (productionRuns.length === 0) {
    return (
      <span className="body-caption text-[var(--color-text-tertiary)]">
        No production runs linked.
      </span>
    );
  }

  const previewCount = productionRuns.filter(
    (run) => run.status !== COMPLETED_PRODUCTION_RUN_STATUS,
  ).length;

  return (
    <div className="flex flex-col gap-8">
      <span className="body-caption text-[var(--color-text-tertiary)]">
        {creditBatch.productionRunCount} completed
        {previewCount > 0
          ? `, ${previewCount} ${previewCount === 1 ? "preview" : "previews"}`
          : ""}
      </span>
      <SheetLinkRows>
        {productionRuns.map((run) => (
          <ProductionRunLink
            key={run.id}
            run={run}
            facilityId={creditBatch.facilityId}
          />
        ))}
      </SheetLinkRows>
    </div>
  );
}

/** The batch's Failed contributor runs, archived batches included, with the read's loading and error state. */
export interface FailedContributorRuns {
  runs: readonly CreditBatchProductionRunOption[];
  isLoading: boolean;
  error: Error | null;
}

interface CreditBatchSheetSectionsOptions extends CreditBatchRunsContentProps {
  /** Failed runs that count in the batch: claimed inputs include them (#1779). */
  failedContributorRuns: FailedContributorRuns;
  /** Removal/GHG lifecycle summary; undefined while loading or unavailable. */
  healthSummary?: CreditBatchHealthSummary;
  isHealthLoading: boolean;
  /** Admin: may switch the batch's Removal template. */
  canManage?: boolean;
  /** The deep-link focus target the sheet was opened with. */
  activeFocusTarget?: string | null;
  /** A Removal holds biochar from this batch (`isCreditBatchMembershipLocked`). */
  inRemoval?: boolean;
  /** Applied dry biochar (kg) from the page model; undefined while it loads, null when it failed. */
  appliedDryKg?: number | null;
  /** Completed runs that fit the batch but are not in it (unsent holder only). */
  missingRuns?: readonly MissingRunRef[];
  /** Completed runs recorded after the batch's Removal was sent (Sent only). */
  lateRuns?: readonly LateRunRef[];
  /** Opens Edit, where Add run lives; undefined when the batch cannot be edited. */
  onEditMissingRuns?: () => void;
  /** A read-only batch (archived facility): notices state facts alone, with no repair action. */
  readOnly?: boolean;
}

export function creditBatchSheetSections({
  creditBatch,
  productionRuns,
  isLoadingRuns,
  runsError,
  isRetryingRuns,
  onRetryRuns,
  healthSummary,
  isHealthLoading,
  canManage = false,
  activeFocusTarget,
  inRemoval = false,
  appliedDryKg,
  missingRuns = [],
  lateRuns = [],
  onEditMissingRuns,
  readOnly = false,
  failedContributorRuns,
}: CreditBatchSheetSectionsOptions): DetailPanelSection[] {
  const removalId = creditBatch.productionEmissionsClaimedByRemovalId ?? healthSummary?.removalId ?? null;
  const removalCode = creditBatch.productionEmissionsClaimedByRemovalId
    ? healthSummary?.productionEmissionsClaimedByRemovalCode
    : healthSummary?.removalCode;
  const preview = creditBatch.co2eStoredPreview;
  const durabilityResult = preview?.applicationResults.find(
    (result) => result.fDurable != null,
  );
  return [
    {
      title: "Certification progress",
      fields: [],
      content: (
        <>
          {creditBatch.certifiedAt != null ? (
            // The batch's own mark answers before any readiness read.
            <CertifiedState />
          ) : healthSummary ? (
            <CreditBatchLifecycleSteps summary={healthSummary} />
          ) : (
            <span
              className="body-caption text-[var(--color-text-tertiary)]"
              aria-busy={isHealthLoading || undefined}
            >
              {isHealthLoading
                ? "Loading certification progress…"
                : "Certification progress unavailable"}
            </span>
          )}
          {removalId && <Link href={recordHref("removal", removalId, { facilityId: creditBatch.facilityId })} className="body-small underline">{removalCode ? `Production emissions included in Removal ${removalCode}` : "Production emissions included in a Removal"}</Link>}
          {/* Anchor for the checklist's `#batch-details` fix link — sits just
              above the Batch definition section so the jump lands on top of
              those fields rather than past them. */}
          <span id="batch-details" className="scroll-mt-24" aria-hidden />
        </>
      ),
    },
    {
      // Read and switched here, never in the edit form: a switch is its own
      // audited action with its own lock and version checks.
      title: "Removal template",
      fields: [],
      content: (
        <CreditBatchRemovalTemplate
          creditBatch={creditBatch}
          canManage={canManage}
          activeFocusTarget={activeFocusTarget}
          linesToDecide={healthSummary?.linesToDecide ?? 0}
          inRemoval={inRemoval}
          readOnly={readOnly || creditBatch.certifiedAt != null}
        />
      ),
    },
    {
      // Mirrors the edit form's "Batch definition" section.
      title: "Batch definition",
      fields: [
        // The title is the code for an unnamed batch, so the row only adds the code beside a name.
        ...(creditBatchName(creditBatch) ? [{ label: "Code", value: creditBatch.code }] : []),
        { label: "Feedstock type", value: creditBatch.feedstockTypeName },
        { label: "Durability", value: durabilityLabel(creditBatch.durabilityOption) },
        { label: "Start date", value: formatDate(creditBatch.startDate) },
        { label: "End date", value: formatDate(creditBatch.endDate) },
        {
          // Dry, from the page model's slices, as on the batch page.
          label: APPLIED_DRY_LABEL,
          // Null is a failed page model read, so the field says so instead of a token.
          value: appliedDryKg === null ? LOAD_FAILED : appliedDryKg === undefined ? null : formatTonnes(kgToTonnes(appliedDryKg)),
          pending: appliedDryKg === undefined,
          ...(appliedDryKg === null ? { valuePresent: false } : {}),
        },
        ...(durabilityResult?.fDurable != null
          ? [{
              label: "Durability estimate (capped)",
              value: formatDurabilityPercent(durabilityResult.fDurable),
              // How the estimate was reached: the raw figure, the cap and the
              // preview's provenance. Explanation, so it opens from an (i).
              explanationTitle: "Durability estimate",
              explanation: durabilityResult.rawFDurable != null ? (
                <StockRows
                  label="Durability estimate basis"
                  rows={[
                    { label: "Raw durability estimate", value: formatDurabilityPercent(durabilityResult.rawFDurable) },
                    { label: "Durability cap applied", value: durabilityResult.durabilityCapped ? "Yes" : "No" },
                    // Provenance rows: one the preview does not carry is left out.
                    ...(preview?.componentKey ? [{ label: "Preview component", value: preview.componentKey }] : []),
                    ...(preview?.formulaVersion ? [{ label: "Preview formula", value: preview.formulaVersion }] : []),
                  ]}
                />
              ) : undefined,
            }]
          : []),
      ],
    },
    {
      title: "Production runs",
      fields: [],
      content: (
        <div className="flex flex-col gap-16">
          <CreditBatchRunsContent
            creditBatch={creditBatch}
            productionRuns={productionRuns}
            isLoadingRuns={isLoadingRuns}
            runsError={runsError}
            isRetryingRuns={isRetryingRuns}
            onRetryRuns={onRetryRuns}
          />
          <CreditBatchMissingRunsNotice
            runs={missingRuns}
            facilityId={creditBatch.facilityId}
            canManage={canManage}
            onEdit={onEditMissingRuns}
            readOnly={readOnly}
          />
          <CreditBatchLateRunsNotice
            runs={lateRuns}
            creditBatchId={creditBatch.id}
            facilityId={creditBatch.facilityId}
            readOnly={readOnly}
          />
          <CreditBatchCarbonEstimate
            creditBatch={creditBatch}
            productionRuns={productionRuns}
            isLoadingRuns={isLoadingRuns}
            runsError={runsError}
            failedRuns={failedContributorRuns}
          />
        </div>
      ),
    },
    {
      id: "emissions",
      fields: [],
      content: (
        <CreditBatchEmissionsPanel
          creditBatchId={creditBatch.id}
          facilityId={creditBatch.facilityId}
          readOnly={readOnly}
          certified={creditBatch.certifiedAt != null}
        />
      ),
    },
    {
      id: "notes",
      fields: [{ label: "Notes", value: creditBatch.siteManagementNotes }],
    },
  ];
}
