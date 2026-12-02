import { getRemovalEmptyLinesFn, recordEmissionZerosFn } from "@/fn/certification/emission-zeros";
import { createEmissionEntryFn, getBatchEmissionLinesFn } from "@/fn/emission-entries";
import { attachEmissionLineFileFn } from "@/fn/emission-line-files";
import { entriesNeedFiles } from "@/lib/isometric/template-observations/file-policies";
import { canonicalDecimal, canonicalProductScale } from "@/lib/isometric/template-observations/units";
import { createEmissionEntrySchema, type CreateEmissionEntryInput } from "@/schemas/emission-entries";
import { attachEmissionLineFileSchema } from "@/schemas/emission-line-files";
import { recordEmissionZerosSchema } from "@/schemas/emission-zeros";
import { SeedError, unwrap, type SeedCounts } from "./actions";
import { CSV, STACK_TEST } from "./constants";
import { demoEvidencePdf } from "./evidence";
import type { SeededProduction } from "./production";
import { uploadSeedDocument, uploadSeedFile } from "./uploads";

type BatchLines = Extract<Awaited<ReturnType<typeof getBatchEmissionLinesFn>>, { success: true }>["data"];
type Line = Extract<BatchLines, { status: "ready" }>["lines"][number];
type EntryValue = CreateEmissionEntryInput["values"][number];

const PDF_TYPE = "application/pdf";

function directEmissionValues(line: Line, lines: readonly Line[], operatingHours: number): EntryValue[] {
  const step = `record emissions for ${line.displayName}`;
  const value = (input: Line["inputShape"][number], amount: number) => {
    const magnitude = canonicalDecimal(amount);
    if (!magnitude || !input.unit) throw new SeedError(`${step}: unsupported measurement unit`);
    return { inputKey: input.key, quantityKind: input.quantityKind, unit: input.unit, magnitude };
  };
  if (line.blueprintKey === "time_based_emissions" && line.inputShape.length === 1 && line.inputShape[0].unit === "h") {
    return [value(line.inputShape[0], operatingHours)];
  }
  const concentration = Object.entries(STACK_TEST.concentrationPpmByComponent).find(([name]) => name === line.displayName)?.[1];
  if (line.blueprintKey !== "ghg_direct_emissions" || concentration === undefined) {
    throw new SeedError(`${step}: no matching demo stack measurement`);
  }
  const timeComponentName = line.displayName.replace(/ emissions$/, " time emissions");
  if (lines.some((candidate) => candidate.blueprintKey === "time_based_emissions" && candidate.displayName === timeComponentName && candidate.entryPolicy !== "none")) {
    // The time-based component already accounts for this gas.
    return [];
  }
  return line.inputShape.map((input) => {
    if (input.quantityKind === "mass" && input.unit) {
      const scale = canonicalProductScale(input.unit);
      if (scale) return value(input, STACK_TEST.flueGasKgPerHour * operatingHours / scale);
    }
    const denominator = Object.entries(STACK_TEST.fractionDenominator).find(([unit]) => unit === input.unit)?.[1];
    if (input.quantityKind === "mass_fraction" && denominator) return value(input, concentration / denominator);
    throw new SeedError(`${step}: unsupported stack measurement input`);
  });
}

export async function seedEmissions(facilityId: string, production: SeededProduction, counts: SeedCounts) {
  const creditBatchId = production.batchId;
  const result = await unwrap("load credit batch emissions", getBatchEmissionLinesFn({ facilityId, creditBatchId }));
  if (result.status === "blocked") throw new SeedError("load credit batch emissions: the Removal template has no readable component data");
  const pendingZeros = new Map<string, string>();
  const operatingHours = production.runs.length * CSV.hours;
  const runDates = production.runs.map(({ date }) => date).join(", ");
  for (const line of result.lines) {
    const label = `emissions evidence for ${line.displayName}`;
    if (line.blocker?.code === "lineMissingEvidence" && line.automaticFigure) {
      const { magnitude, unit } = line.automaticFigure;
      const body = await demoEvidencePdf(line.displayName, [`Production runs: ${runDates}.`, `Total from records: ${magnitude} ${unit}.`]);
      await uploadSeedFile(label, body, PDF_TYPE, attachEmissionLineFileFn(attachEmissionLineFileSchema.parse({
        creditBatchId, componentId: line.componentId,
        upload: { fileName: "demo-production-meter-log.pdf", contentType: PDF_TYPE, documentType: "pdf", sizeBytes: body.byteLength },
      })));
      counts.add("emissions evidence documents");
    }
    if (line.state !== "empty" || line.contract?.scope !== "operating" || line.entryPolicy === "none") continue;
    if (line.contract.automaticSource) {
      throw new SeedError(`record emissions for ${line.displayName}: the automatic records have no amount`);
    }
    const values = line.groupKey === "direct-emissions" ? directEmissionValues(line, result.lines, operatingHours) : [];
    if (!values.length) {
      pendingZeros.set(line.componentId, line.displayName);
      continue;
    }
    const entry = await unwrap(`record emissions for ${line.displayName}`, createEmissionEntryFn(createEmissionEntrySchema.parse({
      creditBatchId, componentId: line.componentId, occurredOn: production.runs.at(-1)?.date,
      note: "Mafinga demo stack measurements for the seeded production runs.", values,
    })));
    counts.add("emissions entries");
    if (entriesNeedFiles(line.filePolicy)) {
      await uploadSeedDocument({
        label, contentType: PDF_TYPE, fileName: "demo-stack-measurements.pdf",
        body: await demoEvidencePdf(line.displayName, [`Production runs: ${runDates}.`, ...values.map(({ inputKey, magnitude, unit }) => `${inputKey}: ${magnitude} ${unit}.`)]),
        entityType: "emission_entry", entityId: entry.id, documentType: "pdf",
      });
      counts.add("emissions evidence documents");
    }
  }
  return pendingZeros;
}

export async function seedRecordedZeros(removalId: string, creditBatchId: string, pendingZeros: ReadonlyMap<string, string>, counts: SeedCounts) {
  const step = "record draft Removal emissions zeros";
  const review = await unwrap("load draft Removal empty components", getRemovalEmptyLinesFn({ removalId }));
  const batch = review.batches.find((candidate) => candidate.creditBatchId === creditBatchId);
  if (!review.editable || review.removalVersion === null || !batch) throw new SeedError(`${step}: the seeded credit batch is missing from the editable draft`);
  const empty = new Map(batch.lines.map((line) => [line.componentId, line.displayName]));
  const unexpected = [...empty].filter(([id]) => !pendingZeros.has(id)).map(([, name]) => name);
  const missing = [...pendingZeros].filter(([id]) => !empty.has(id)).map(([, name]) => name);
  if (unexpected.length || missing.length) {
    throw new SeedError(`${step}: the empty components changed after grouping. Review ${[...unexpected, ...missing].join(", ")}.`);
  }
  const componentIds = [...empty.keys()];
  if (!componentIds.length) return;
  await unwrap(step, recordEmissionZerosFn(recordEmissionZerosSchema.parse({
    removalId, creditBatchId, expectedRemovalVersion: review.removalVersion, componentIds,
    note: "No separate emissions to report for the seeded demo activities.",
  })));
  counts.add("recorded emissions zeros", componentIds.length);
}
