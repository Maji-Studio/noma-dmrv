import { and, eq, isNotNull, isNull, or } from "drizzle-orm";
import { db } from "@/db";
import { applications, certifierProjects, creditBatchApplications, deliveries, facilities } from "@/db/schema";
import { updateFacilityFn } from "@/fn/facilities";
import { updateFacilitySchema } from "@/schemas/facilities";
import { CliBootstrapError, resolveCliAdminIdentity, runWithCliOrgContext } from "@/lib/cli/org-context";
import { DEC_ORG_ID } from "@/db/org-defaults";
import { APPLICATION, FACILITY, MAFINGA_CODE } from "./constants";
import { SeedError, SeedCounts, unwrap } from "./actions";
import { seedApplications } from "./applications";
import { seedCertification } from "./certification";
import { seedEvidence } from "./evidence";
import { registryEnvironment } from "./registry";
import { seedInfrastructure } from "./infrastructure";
import { seedProduction } from "./production";
import { seedDistribution } from "./distribution";

/**
 * The facility name identifies an interrupted run even before the completion
 * code is set. Match either identifier, including older seeds.
 */
async function findSeededFacility() {
  const [existing] = await db.select({ id: facilities.id, code: facilities.code }).from(facilities)
    .where(and(
      eq(facilities.organizationId, DEC_ORG_ID),
      or(eq(facilities.code, MAFINGA_CODE), eq(facilities.name, FACILITY.name)),
    )).limit(1);
  return existing ?? null;
}

/**
 * The code is assigned only after every step succeeds, including evidence and
 * recorded zeros. Require the final business record too, since older seeds
 * stamped the code as soon as the facility was created.
 */
async function hasCompletedSeed(facilityId: string): Promise<boolean> {
  const [application] = await db.select({ id: applications.id }).from(applications)
    .innerJoin(deliveries, and(eq(deliveries.id, applications.deliveryId), eq(deliveries.organizationId, DEC_ORG_ID)))
    .where(and(
      eq(applications.organizationId, DEC_ORG_ID),
      eq(deliveries.facilityId, facilityId),
      isNull(deliveries.archivedAt),
      eq(applications.applicationDate, new Date(APPLICATION.date)),
      eq(applications.fieldIdentifier, APPLICATION.fieldIdentifier),
    )).limit(1);
  if (!application) return false;

  const [mapping] = await db.select({ id: certifierProjects.id }).from(certifierProjects)
    .where(and(eq(certifierProjects.organizationId, DEC_ORG_ID), eq(certifierProjects.facilityId, facilityId),
      eq(certifierProjects.provider, "isometric"), isNotNull(certifierProjects.externalFacilityId))).limit(1);
  if (!mapping) return true;

  const [assigned] = await db.select({ removalId: creditBatchApplications.removalId }).from(creditBatchApplications)
    .where(and(eq(creditBatchApplications.organizationId, DEC_ORG_ID),
      eq(creditBatchApplications.applicationId, application.id), isNotNull(creditBatchApplications.removalId))).limit(1);
  return Boolean(assigned);
}

export async function seedMafinga() {
  // The only direct reads here: facility idempotency. The bootstrap identities
  // are resolved and verified by the CLI org-context seam.
  const existing = await findSeededFacility();
  if (existing) {
    if (existing.code === MAFINGA_CODE && await hasCompletedSeed(existing.id)) {
      console.log(`Mafinga seed already present (${MAFINGA_CODE}); skipping.`);
      return;
    }
    throw new SeedError("bootstrap: a partial Mafinga seed exists in this database. Run pnpm db:reset before reseeding; reseeding on top of it would duplicate rows.");
  }
  let identity;
  try {
    identity = await resolveCliAdminIdentity(DEC_ORG_ID);
  } catch (error) {
    // The seam authors these messages, so they are safe to surface.
    if (error instanceof CliBootstrapError) throw new SeedError(`bootstrap: ${error.message}`);
    throw error;
  }
  // Fail configuration checks before creating the facility idempotency marker.
  registryEnvironment();
  const counts = new SeedCounts();
  await runWithCliOrgContext(identity, async () => {
    try {
      const infra = await seedInfrastructure(counts);
      const production = await seedProduction(infra, counts);
      const delivery = await seedDistribution(infra, counts);
      await seedApplications(infra.facility.id, delivery.id, counts);
      await seedEvidence(production, delivery.id, infra.operator.id, counts);
      const skipReason = infra.certificationSkipReason;
      if (!skipReason) await seedCertification(infra.facility.id, production, counts);
      await unwrap("set facility completion code", updateFacilityFn(updateFacilitySchema.parse({
        facilityId: infra.facility.id, expectedVersion: infra.facility.version, code: MAFINGA_CODE,
      })));
      console.log("Mafinga seed entity counts:");
      counts.print();
      console.log(`Isometric: ${infra.registryStatus}`);
      console.log(skipReason
        ? `Mafinga seed completed through applications (certification skipped: ${skipReason}).`
        : "Mafinga seed completed through draft Removal.");
    } catch (error) {
      console.error("Mafinga seed stopped. Created entity counts (partial dataset):");
      counts.print();
      throw error;
    }
  });
}
