import { importProductionRunReadingsFromDocumentFn } from "@/fn/production-run-reading-imports";
import { buildReadingsCsv, READINGS_PER_RUN } from "./readings-csv";
import { SeedError, unwrap, type SeedCounts } from "./actions";
import { uploadSeedDocument } from "./uploads";

export async function seedReadings(runId: string, start: Date, counts: SeedCounts) {
  const documentId = await uploadSeedDocument({
    label: `readings for production run ${runId}`, body: buildReadingsCsv(start), contentType: "text/csv",
    entityType: "production_run", entityId: runId, documentType: "sensor_data",
    fileName: `readings-${runId}.csv`,
  });
  counts.add("sensor CSV documents");
  const imported = await unwrap(`import readings ${runId}`, importProductionRunReadingsFromDocumentFn({ documentId }));
  if (imported.insertedRows !== READINGS_PER_RUN) {
    throw new SeedError(`import readings ${runId}: expected ${READINGS_PER_RUN} inserted rows, got ${imported.insertedRows}`);
  }
  counts.add("readings", imported.insertedRows);
}
