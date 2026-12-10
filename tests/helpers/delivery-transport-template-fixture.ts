import { tonnesToKg } from "@/lib/calculations/unit-conversions";
import { insertRemovalFixture } from "./removal-fixture";
import type { LineageFixture } from "./certification-lineage-fixture";
import { insertOutputApplicationFixture, deleteOutputApplicationFixtures } from "./output-contract-fixtures";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { applications, certificationSubmissions, certifierRemovals, creditBatchApplications, creditBatches, removalTemplateObservations } from "@/db/schema";
import { deliveryTransportTemplate } from "./template-line-sources";
import { TEST_ORG_ID } from "./test-org";

export const tripTemplate = deliveryTransportTemplate({
  transport: { scope: "operating", origin: "reviewed", entryPolicy: "additive", automaticSource: "delivery-transport" },
});

export async function pinDeliveryTransportTemplate(batchId: string, externalTemplateId: string = crypto.randomUUID(), template = tripTemplate) {
  const observation = await db.transaction(async tx => {
    const [batch] = await tx.update(creditBatches).set({ removalTemplateId: externalTemplateId })
      .where(eq(creditBatches.id, batchId)).returning({ id: creditBatches.id });
    if (!batch) throw new Error("Cannot pin the template for a missing fixture batch.");
    const [saved] = await tx.insert(removalTemplateObservations).values({
      organizationId: TEST_ORG_ID, provider: "isometric", externalProjectId: "transport-fixture", externalTemplateId,
      semanticFingerprint: externalTemplateId, fullFingerprint: externalTemplateId, enrichment: {}, ...template,
    }).returning();
    return saved;
  });
  return () => db.delete(removalTemplateObservations).where(eq(removalTemplateObservations.id, observation.id));
}

const MEMBER_WET_TONNES = 0.05;
const MEMBER_DRY_TONNES = 0.0475;

export async function withTripMember(fixture: LineageFixture, run: (member: { id: string; code: string }) => Promise<void>) {
  const org = { organizationId: TEST_ORG_ID };
  const { other, application } = await db.transaction(async tx => {
    const [other] = await insertRemovalFixture(tx, { ...org, facilityId: fixture.facilityId });
    const [application] = await insertOutputApplicationFixture(tx, { ...org, code: `AP-TRIP-${crypto.randomUUID()}`,
      deliveryId: fixture.deliveryId, applicationDate: new Date("2026-06-17T00:00:00Z"),
      biocharAppliedTons: MEMBER_WET_TONNES, biocharAppliedDryTons: MEMBER_DRY_TONNES, fieldSizeHa: 1,
    }, row => ({ id: row.id }), true);
    await tx.insert(creditBatchApplications).values({ ...org, creditBatchId: fixture.batchId,
      applicationId: application.id, removalId: other.id, allocatedWetMassKg: tonnesToKg(MEMBER_WET_TONNES), allocatedDryMassKg: tonnesToKg(MEMBER_DRY_TONNES) });
    return { other, application };
  });
  try {
    await run(other);
  } finally {
    await db.delete(creditBatchApplications).where(eq(creditBatchApplications.applicationId, application.id));
    await deleteOutputApplicationFixtures(db, eq(applications.id, application.id));
    await db.delete(certificationSubmissions).where(eq(certificationSubmissions.localEntityId, other.id));
    await db.delete(certifierRemovals).where(eq(certifierRemovals.id, other.id));
  }
}
