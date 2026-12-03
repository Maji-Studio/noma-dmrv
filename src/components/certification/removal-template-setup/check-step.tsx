/**
 * The Check step of Removal template setup: what changes (now → After, the
 * credit batches that switch) under the choices noma cannot make. The choices
 * are blocks by source ("Delivery transport legs", "Diesel from production
 * runs"): what noma records on the left, an arrow, the Isometric component it
 * fills on the right. Nothing here blocks Set template except an unanswered
 * source or clash; a vehicle type with no component waits.
 */
"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { ArrowRightIcon, TruckIcon } from "@phosphor-icons/react/dist/ssr";
import { FormSelect } from "@/components/forms/form-select";
import { EmptyState } from "@/components/ui/empty-state";
import { buttonVariants } from "@/components/ui/button";
import { CENTRED_HIT_AREA } from "@/components/ui/touch-target";
import { cn } from "@/lib/utils";
import { LedgerBeforeAfter } from "@/components/storage-locations/stock-ledger";
import { Notice } from "@/components/ui/notice";
import { InfoHint } from "@/components/ui/tooltip";
import { formatCount, MISSING_VALUE } from "@/lib/copy-utils";
import { ADDED_TITLE, checkGroups, joinWords, MASS_DISTANCE_WARNING, needsMassDistance, NO_SOURCE_COMPONENT, blankSources, ownedOutside, pickKey, shortSource, sourcePicks, type CheckGroup } from "@/lib/certification/removal-template-setup-check-groups";
import { type Answers, decisionSituation, entryCount, optionLabel } from "@/lib/certification/removal-template-setup-copy";
import { vehicleAssignments, type RemovalTemplateSetupPlan, type SetupDecision } from "@/lib/certification/removal-template-setup-plan";
import { DELIVERY_HINT, NO_COMPONENT_HINT, NO_COMPONENT_LABEL, VEHICLE_UNSET_OPTION_ID } from "@/lib/certification/removal-template-setup-vehicles";
import { VEHICLES_HREF } from "@/lib/settings/links";
import { formatVehicleType } from "@/schemas/vehicles";
import { ImpactLines, type SetupData, type SetupTemplate } from "./setup-steps";

// Phones stack the label over the select, so long component names keep their width.
const COLUMNS = "sm:grid-cols-[minmax(0,1fr)_16px_minmax(0,2fr)]";
const ROW = `grid grid-cols-1 gap-4 py-8 sm:items-center sm:gap-12 ${COLUMNS}`;
const QUIET = "body-small text-[var(--color-text-secondary)]";
const NONE = NO_SOURCE_COMPONENT;

const ISOMETRIC_COMPONENT = "Isometric component";
const FROM_NOMA = "From noma";
const FILLED_BY = "Filled by";
const PICK_COMPONENT = "Pick a component";
const entryLine = (names: string[]) => `${joinWords(names)} ${names.length === 1 ? "takes" : "take"} a manual entry.`;

const idFor = (id: string) => `check-${id.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
const componentName = (decision: SetupDecision) => decision.components[0].component.displayName;

export type AnswerChange = Record<string, string | undefined>;

function WireRow({ id, label, quiet, hint, arrow = true, labelFor = true, children, below }: { id: string; label?: string; /** False when the right side is plain text, not a control: the label is then plain text too. */ labelFor?: boolean; quiet?: boolean; hint?: string; /** Only a row whose left side fills the right side has one; the Added block reads the other way round. */ arrow?: boolean; children: ReactNode; below?: ReactNode }) {
  const labelClass = `body-small ${quiet ? "text-[var(--color-text-secondary)]" : "text-[var(--color-text-primary)]"}`;
  return (
    <li>
      <div className={ROW}>
        {label ? (
          <div className="flex items-center gap-4">
            {labelFor
              ? <label htmlFor={id} className={labelClass}>{label}</label>
              : <span className={labelClass}>{label}</span>}
            {hint && <InfoHint label={`About ${label}`}>{hint}</InfoHint>}
          </div>
        ) : <span aria-hidden className="hidden sm:block" />}
        {label && arrow ? <ArrowRightIcon size={16} aria-hidden className="hidden text-[var(--color-text-tertiary)] sm:block" /> : <span aria-hidden className="hidden sm:block" />}
        {children}
      </div>
      {below}
    </li>
  );
}

function Block({ title, hint, left, right, columns = true, children }: { title: string; hint?: string; left: string; right: string; columns?: boolean; children: ReactNode }) {
  return (
    <section aria-labelledby={`${idFor(title)}-title`} className="flex flex-col gap-4">
      <h3 id={`${idFor(title)}-title`} className="body-lead font-medium text-[var(--color-text-primary)]">
        <span id={`${idFor(title)}-name`}>{title}</span>
        {hint && <InfoHint label={`About ${title}`} className="ml-4">{hint}</InfoHint>}
      </h3>
      {columns && (
        <div aria-hidden className={`hidden gap-12 pt-4 text-[var(--color-text-tertiary)] body-small sm:grid ${COLUMNS}`}>
          <span>{left}</span>
          <span />
          <span>{right}</span>
        </div>
      )}
      <ul className="flex flex-col">{children}</ul>
    </section>
  );
}

/** Sits under the select, in the select's column. */
const WarningLine = ({ bare }: { bare?: boolean }) => bare ? (
  <div className="pb-8"><Notice tone="warning">{MASS_DISTANCE_WARNING}</Notice></div>
) : (
  <div className={`grid pb-8 sm:gap-12 ${COLUMNS}`}>
    <Notice tone="warning" className="sm:col-start-3">{MASS_DISTANCE_WARNING}</Notice>
  </div>
);

/** One row per vehicle type in the fleet. A row with no component is allowed: its Removals wait until it is mapped. */
function VehicleBlock({ title, decision, answers, onAnswers }: { title: string; decision: SetupDecision; answers: Answers; onAnswers: (next: AnswerChange) => void }) {
  const rows = decision.vehicleRows ?? [];
  const valueOf = (row: (typeof rows)[number]) => Object.hasOwn(answers, row.id) ? answers[row.id] : (row.currentComponentId ?? VEHICLE_UNSET_OPTION_ID);
  const allSet = rows.every((row) => valueOf(row) !== VEHICLE_UNSET_OPTION_ID);
  // The same rule as the total and the save: a historic mapping a component keeps still feeds it.
  const assignments = allSet && rows.length > 0 ? vehicleAssignments(decision, answers) : {};
  const unfed = decision.components.filter((line) => assignments[line.component.id]?.vehicleMappingEntry);
  // One component on the old blueprint can be picked by several rows; its warning shows once, on the first.
  const warned = new Set<string>();
  const warnRows = new Set<string>();
  for (const row of rows) {
    const line = decision.components.find((candidate) => candidate.component.id === valueOf(row));
    if (line && needsMassDistance(line) && !warned.has(line.component.id)) {
      warned.add(line.component.id);
      warnRows.add(row.id);
    }
  }
  return (
    <Block title={title} hint={DELIVERY_HINT} left={FROM_NOMA} right={ISOMETRIC_COMPONENT} columns={rows.length > 0}>
      {rows.length === 0 && (
        <li>
          <EmptyState
            padding="sm"
            icon={<TruckIcon size={32} aria-hidden />}
            title="Add a vehicle and its type appears here."
            action={<Link href={VEHICLES_HREF} className={cn(buttonVariants({ variant: "default" }), CENTRED_HIT_AREA)}>Vehicles page</Link>}
          />
        </li>
      )}
      {rows.map((row) => {
        const id = idFor(row.id);
        const value = valueOf(row);
        const unset = value === VEHICLE_UNSET_OPTION_ID;
        return (
          <WireRow key={row.id} id={id} label={formatVehicleType(row.vehicleType)} quiet={unset} hint={unset ? NO_COMPONENT_HINT : undefined}
            below={warnRows.has(row.id) ? <WarningLine /> : undefined}>
            <FormSelect
              id={id}
              value={value}
              onChange={(event) => onAnswers({ [row.id]: event.target.value })}
              options={[
                ...decision.options.map((option) => ({ value: option.id, label: option.label })),
                { value: VEHICLE_UNSET_OPTION_ID, label: NO_COMPONENT_LABEL },
              ]}
            />
          </WireRow>
        );
      })}
      {unfed.length > 0 && <li className={`${QUIET} pt-4`}>{entryLine(unfed.map((line) => line.component.displayName))}</li>}
    </Block>
  );
}

/** A figure several components ask for: one row, the winner is the component. */
function ClashBlock({ title, decision, answers, showMissing, onAnswers }: { title: string; decision: SetupDecision; answers: Answers; showMissing: boolean; onAnswers: (next: AnswerChange) => void }) {
  const id = idFor(decision.id);
  const line = decision.components.find((candidate) => candidate.component.id === answers[decision.id]);
  const losers = line ? decision.components.filter((candidate) => candidate !== line) : [];
  return (
    <Block title={title} hint={decisionSituation(decision)} left={FROM_NOMA} right={ISOMETRIC_COMPONENT} columns={false}>
      {/* One row has nothing to put in a left column: the select sits full width under the heading. */}
      <li className="py-8">
        <FormSelect
          id={id}
          aria-labelledby={`${idFor(title)}-name`}
          value={answers[decision.id] ?? ""}
          onChange={(event) => onAnswers({ [decision.id]: event.target.value || undefined })}
          placeholder={PICK_COMPONENT}
          error={showMissing && !answers[decision.id]}
          options={decision.options.map((option) => ({ value: option.id, label: option.label }))}
        />
        {line && needsMassDistance(line) && <div className="pt-8"><WarningLine bare /></div>}
      </li>
      {losers.length > 0 && <li className={`${QUIET} pt-4`}>{entryLine(losers.map((candidate) => candidate.component.displayName))}</li>}
    </Block>
  );
}

/** Sources that share the same components: each source picks one component, a component takes one source. A source another component already owns is shown as taken, never offered. The picks live in the flow's answers (`pickKey`), so the notice names the same rows that turn red. */
function SourceBlock({ title, plan, sources, decisions, answers, showMissing, onAnswers }: { title: string; plan: RemovalTemplateSetupPlan; sources: string[]; decisions: SetupDecision[]; answers: Answers; showMissing: boolean; onAnswers: (next: AnswerChange) => void }) {
  const owners = ownedOutside(plan, answers, decisions);
  const { free, picks } = sourcePicks(plan, answers, sources, decisions);
  const blank = blankSources(free, picks);
  const complete = blank.length === 0;
  const unfed = complete ? decisions.filter((decision) => !free.some((source) => picks[source] === decision.id)) : [];
  const hint = `noma keeps ${joinWords(sources.map((source) => shortSource(source).toLowerCase()))} separately. Each fills at most one component.`;

  const pick = (source: string, value: string) => {
    const next: Record<string, string | undefined> = { ...picks, [source]: value || undefined };
    // A component takes one source, so picking it here frees it from the other.
    for (const other of free) if (other !== source && value && value !== NONE && next[other] === value) next[other] = undefined;
    const done = free.every((candidate) => next[candidate]);
    onAnswers({
      ...Object.fromEntries(free.map((candidate) => [pickKey(candidate), next[candidate] ?? ""])),
      ...Object.fromEntries(decisions.map((decision) => [decision.id, free.find((candidate) => next[candidate] === decision.id) ?? (done ? "entry" : undefined)])),
    });
  };

  return (
    <Block title={title} hint={hint} left={FROM_NOMA} right={ISOMETRIC_COMPONENT}>
      {sources.map((source) => {
        const id = idFor(`source-${source}`);
        const owner = owners.get(source);
        if (owner) {
          return (
            <WireRow key={source} id={id} label={shortSource(source)} quiet labelFor={false}>
              <span className={QUIET}><span className="sr-only">fills </span>{owner}</span>
            </WireRow>
          );
        }
        return (
          <WireRow key={source} id={id} label={shortSource(source)}>
            <FormSelect
              id={id}
              value={picks[source] ?? ""}
              onChange={(event) => pick(source, event.target.value)}
              placeholder={PICK_COMPONENT}
              error={showMissing && blank.includes(source)}
              options={[...decisions.map((decision) => ({ value: decision.id, label: componentName(decision) })), { value: NONE, label: NO_COMPONENT_LABEL }]}
            />
          </WireRow>
        );
      })}
      {unfed.length > 0 && <li className={`${QUIET} pt-4`}>{entryLine(unfed.map(componentName))}</li>}
    </Block>
  );
}

/** A component added since the last setup has no source yet: the component leads, noma's figure fills it. */
function AddedBlock({ decisions, answers, showMissing, onAnswers }: { decisions: SetupDecision[]; answers: Answers; showMissing: boolean; onAnswers: (next: AnswerChange) => void }) {
  return (
    <Block title={ADDED_TITLE} left={ISOMETRIC_COMPONENT} right={FILLED_BY}>
      {decisions.map((decision) => {
        const id = idFor(decision.id);
        return (
          <WireRow key={decision.id} id={id} label={componentName(decision)} hint={decisionSituation(decision)} arrow={false}>
            <FormSelect
              id={id}
              value={answers[decision.id] ?? ""}
              onChange={(event) => onAnswers({ [decision.id]: event.target.value || undefined })}
              placeholder="Pick what fills it"
              error={showMissing && !answers[decision.id]}
              options={decision.options.map((option) => ({ value: option.id, label: optionLabel(option) }))}
            />
          </WireRow>
        );
      })}
    </Block>
  );
}

function GroupBlock({ plan, group, answers, showMissing, onAnswers }: { plan: RemovalTemplateSetupPlan; group: CheckGroup; answers: Answers; showMissing: boolean; onAnswers: (next: AnswerChange) => void }) {
  switch (group.kind) {
    case "vehicles": return <VehicleBlock title={group.title} decision={group.decision} answers={answers} onAnswers={onAnswers} />;
    case "clash": return <ClashBlock title={group.title} decision={group.decision} answers={answers} showMissing={showMissing} onAnswers={onAnswers} />;
    case "sources": return <SourceBlock title={group.title} plan={plan} sources={group.sources} decisions={group.decisions} answers={answers} showMissing={showMissing} onAnswers={onAnswers} />;
    case "added": return <AddedBlock decisions={group.decisions} answers={answers} showMissing={showMissing} onAnswers={onAnswers} />;
  }
}

export function CheckStep({ data, template, answers, showMissing, onAnswers, facilityId }: {
  data: SetupData;
  template: SetupTemplate;
  answers: Answers;
  showMissing: boolean;
  onAnswers: (next: AnswerChange) => void;
  facilityId: string;
}) {
  const { plan } = template;
  const entries = entryCount(plan, answers, {});
  return (
    <div className="flex flex-col gap-24">
      {checkGroups(plan).map((group) => <GroupBlock key={group.key} plan={plan} group={group} answers={answers} showMissing={showMissing} onAnswers={onAnswers} />)}
      <LedgerBeforeAfter
        labels={["Removal template now", "After"]}
        before={data.currentTemplateName ?? MISSING_VALUE.notSet}
        after={template.name}
      />
      <ImpactLines template={template} facilityId={facilityId} />
      <p className="body-small text-[var(--color-text-secondary)]">
        {`${formatCount(entries, "component")} ${entries === 1 ? "needs" : "need"} a manual entry on each credit batch.`}
        <InfoHint label="What changes" className="ml-4">
          Emissions lists them as Not recorded until someone records a value or a zero.
        </InfoHint>
      </p>
    </div>
  );
}
