import { createElement } from "react";
import { Document, Page, Text, renderToBuffer } from "@react-pdf/renderer";
import { createProductionSampleFn } from "@/fn/production-samples";
import { combineDateAndTime } from "@/lib/date-utils";
import { createProductionSampleSchema } from "@/schemas/production-samples";
import { unwrap, type SeedCounts } from "./actions";
import { CUSTOMER_LOCATION, IN_PROCESS_SAMPLE, SAMPLE, SAMPLE_REFLECTANCE, SHIPMENT, TIME_ZONE } from "./constants";
import type { SeededProduction } from "./production";
import { uploadSeedDocument } from "./uploads";

export function demoEvidencePdf(title: string, lines: string[]) {
  return renderToBuffer(createElement(Document, {}, createElement(Page, {},
    ...[title, "Mafinga demo data. Synthetic evidence.", ...lines]
      .map((line) => createElement(Text, { key: line }, line)),
  )));
}

export async function seedEvidence(production: SeededProduction, deliveryId: string, operatorId: string, counts: SeedCounts) {
  const { time, ...measurements } = IN_PROCESS_SAMPLE;
  for (const run of production.runs) {
    await unwrap(`create in-process measurement ${run.date}`, createProductionSampleFn(createProductionSampleSchema.parse({
      ...measurements, productionRunId: run.id, sampledById: operatorId,
      timestamp: combineDateAndTime(run.date, time, TIME_ZONE),
    })));
    counts.add("in-process measurements");
  }

  for (const sample of production.samples) {
    const report = [
      "dataset,sampling_date,total_carbon_pct,organic_carbon_pct,inorganic_carbon_pct,hydrogen_pct,oxygen_pct,moisture_pct",
      ["Mafinga synthetic demo", sample.date, SAMPLE.totalCarbonPercent, SAMPLE.organicCarbonPercent,
        SAMPLE.inorganicCarbonPercent, SAMPLE.totalHydrogenPercent, SAMPLE.totalOxygenPercent, SAMPLE.moistureContentPercent].join(","),
    ];
    const aboveThreshold = Math.round(SAMPLE.r0MeasurementCount * SAMPLE.sReflectanceFraction);
    const histogram = [
      "dataset,reflectance_pct,count",
      `Mafinga synthetic demo,${SAMPLE_REFLECTANCE.lowerBinPercent},${SAMPLE.r0MeasurementCount - aboveThreshold}`,
      `Mafinga synthetic demo,${SAMPLE_REFLECTANCE.upperBinPercent},${aboveThreshold}`,
    ];
    for (const [documentType, rows] of [["lab_report", report], ["reflectance_histogram", histogram]] as const) {
      await uploadSeedDocument({
        label: `Sample ${documentType.replaceAll("_", " ")} ${sample.date}`,
        body: Buffer.from(`${rows.join("\n")}\n`), contentType: "text/csv", fileName: `demo-${documentType}-${sample.date}.csv`,
        entityType: "sample", entityId: sample.id, documentType,
      });
      counts.add("Sample evidence documents");
    }
  }

  await uploadSeedDocument({
    label: "delivery receipt", contentType: "application/pdf", fileName: "demo-delivery-receipt.pdf",
    body: await demoEvidencePdf("Delivery receipt", [
      `Received in ${CUSTOMER_LOCATION.city} on ${SHIPMENT.date}.`,
      `Biochar product received: ${SHIPMENT.wetMassKg} kg wet at ${SHIPMENT.moisturePercent}% moisture.`,
    ]),
    entityType: "delivery", entityId: deliveryId, documentType: "delivery_receipt",
  });
  counts.add("delivery evidence documents");
}
