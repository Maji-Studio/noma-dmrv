import { createRemovalWithBatchesAction } from "@/fn/certification/create-removal-with-batches";
import { loadCreditBatchTodosFn } from "@/fn/certification/credit-batch-todos";
import { createRemovalWithBatchesSchema } from "@/schemas/certification";
import { SeedError, unwrap, type SeedCounts } from "./actions";
import { seedEmissions, seedRecordedZeros } from "./emissions";
import type { SeededProduction } from "./production";
import { seedRemovalTemplate } from "./removal-template";

export async function seedCertification(facilityId: string, production: SeededProduction, counts: SeedCounts) {
  const creditBatchId = production.batchId;
  await seedRemovalTemplate(facilityId, counts);
  const pendingZeros = await seedEmissions(facilityId, production, counts);

  const step = "create draft Removal";
  const todos = await unwrap("check credit batch readiness", loadCreditBatchTodosFn(facilityId, creditBatchId));
  if (todos.state !== "ready") {
    const messages = [...todos.blocking, ...todos.check].map(({ title, detail, instruction }) =>
      [title, detail, instruction].filter(Boolean).join(". "));
    throw new SeedError(`${step}: the seeded credit batch is incomplete.\n${messages.map((message) => `  - ${message}`).join("\n")}`);
  }
  const { removalId } = await unwrap(step, createRemovalWithBatchesAction(createRemovalWithBatchesSchema.parse({
    facilityId, creditBatchIds: [creditBatchId],
  })));
  counts.add("draft Removals");
  // Recorded zeros are Removal-owned. The UI can save them only after grouping the batch.
  await seedRecordedZeros(removalId, creditBatchId, pendingZeros, counts);
}
