import { certifierStorageSiteLockKey } from "@/lib/certification/certifier-storage-site-lock";
import { and, eq, sql } from "drizzle-orm";
import { db, withDedicatedSessionAdvisoryLock, type DbTransaction } from "@/db";
import { certifierBiocharApplications } from "@/db/schema/certifier-biochar-applications";
import { applications } from "@/db/schema/application";
import { certifierProjects } from "@/db/schema/certification";
import {
  certifierStorageLocations,
  type CertifierStorageLocation,
} from "@/db/schema/certifier-storage-locations";
import { deliveries, deliveryLines } from "@/db/schema/logistics";
import { customerLocations } from "@/db/schema/parties";
import type { OrgContext } from "@/lib/auth/server";
import {
  certifierExternalProjectLockKey,
  certifierProjectLockKey,
} from "@/lib/certification/certifier-project-lock";
import type { CreateStorageLocationRequest } from "@/lib/isometric/storage-locations";
import { assertSameOrg, requireOrgScope } from "./utils";

type CertifierProvider = CertifierStorageLocation["provider"];
const DEFAULT_PROVIDER: CertifierProvider = "isometric";

const STORAGE_LOCATION_LOCK_SCOPE = "certifier-storage-location:isometric";

/**
 * Serializes registration: organization/site fence first, then project/site lock,
 * then the facility-project lock, then the external-project lock. Lock order
 * matches withCertifierProjectMappingLocks (facility-project lock before
 * external-project lock) — taking them in the opposite order would deadlock
 * against a concurrent project remap/unlink.
 */
export async function withStorageLocationRegistrationLocks<T>(
  ctx: OrgContext,
  input: {
    facilityId: string;
    externalProjectId: string;
    customerLocationId: string;
    provider: CertifierProvider;
  },
  fn: () => Promise<T>,
): Promise<T> {
  requireOrgScope(ctx);
  return withDedicatedSessionAdvisoryLock(
    certifierStorageSiteLockKey(ctx.organizationId, input.customerLocationId),
    () => withDedicatedSessionAdvisoryLock(
      `${STORAGE_LOCATION_LOCK_SCOPE}:${input.externalProjectId}:${input.customerLocationId}`,
      () =>
        withDedicatedSessionAdvisoryLock(
          certifierProjectLockKey({
            organizationId: ctx.organizationId,
            facilityId: input.facilityId,
            provider: input.provider,
          }),
          () =>
            withDedicatedSessionAdvisoryLock(
              certifierExternalProjectLockKey({
                organizationId: ctx.organizationId,
                externalProjectId: input.externalProjectId,
                provider: input.provider,
              }),
              fn,
            ),
        ),
    ),
  );
}

export async function withCertifierExternalProjectLocks<T>(
  ctx: OrgContext,
  provider: CertifierProvider,
  externalProjectIds: string[],
  fn: () => Promise<T>,
): Promise<T> {
  requireOrgScope(ctx);
  const keys = [...new Set(externalProjectIds)]
    .sort()
    .map((externalProjectId) =>
      certifierExternalProjectLockKey({
        organizationId: ctx.organizationId,
        provider,
        externalProjectId,
      }),
    );
  const acquire = (index: number): Promise<T> =>
    index >= keys.length
      ? fn()
      : withDedicatedSessionAdvisoryLock(keys[index], () => acquire(index + 1));
  return acquire(0);
}

export interface StorageLocationRegistryInput {
  applicationId: string;
  facilityId: string;
  customerLocationId: string | null;
  certifierProjectId: string | null;
  externalProjectId: string | null;
  name: string | null;
  latitude: number | null;
  longitude: number | null;
}

/**
 * Resolve an application's canonical reusable site through
 * application → delivery → order/delivery destination and its facility project.
 * Every joined branch is independently constrained to the active organization.
 */
export async function getStorageLocationRegistryInput(
  ctx: OrgContext,
  applicationId: string,
  provider: CertifierProvider = DEFAULT_PROVIDER,
): Promise<StorageLocationRegistryInput | null> {
  requireOrgScope(ctx);
  const [row] = await db
    .select({
      applicationId: applications.id,
      facilityId: deliveries.facilityId,
      customerLocationId: customerLocations.id,
      certifierProjectId: certifierProjects.id,
      externalProjectId: certifierProjects.externalProjectId,
      name: customerLocations.name,
      latitude: customerLocations.gpsLatitude,
      longitude: customerLocations.gpsLongitude,
    })
    .from(applications)
    .innerJoin(deliveryLines, and(eq(deliveryLines.id, applications.deliveryLineId), eq(deliveryLines.organizationId, ctx.organizationId)))
    .innerJoin(
      deliveries,
      and(
        eq(deliveryLines.deliveryId, deliveries.id),
        eq(deliveries.organizationId, ctx.organizationId),
      ),
    )
    .leftJoin(
      customerLocations,
      and(
        eq(
          customerLocations.id,
          // Resolve the delivery destination within this organization, failing
          // closed if an inconsistent row references another organization's location.
          deliveries.customerLocationId,
        ),
        eq(customerLocations.organizationId, ctx.organizationId),
      ),
    )
    .leftJoin(
      certifierProjects,
      and(
        eq(certifierProjects.facilityId, deliveries.facilityId),
        eq(certifierProjects.provider, provider),
        eq(certifierProjects.organizationId, ctx.organizationId),
      ),
    )
    .where(
      and(
        eq(applications.id, applicationId),
        eq(applications.organizationId, ctx.organizationId),
      ),
    )
    .limit(1);

  return row ?? null;
}

export async function getStorageLocationRegistration(
  ctx: OrgContext,
  customerLocationId: string,
  externalProjectId: string,
  provider: CertifierProvider = DEFAULT_PROVIDER,
): Promise<CertifierStorageLocation | null> {
  requireOrgScope(ctx);
  const [row] = await db
    .select()
    .from(certifierStorageLocations)
    .where(
      and(
        eq(certifierStorageLocations.organizationId, ctx.organizationId),
        eq(certifierStorageLocations.provider, provider),
        eq(certifierStorageLocations.externalProjectId, externalProjectId),
        eq(certifierStorageLocations.customerLocationId, customerLocationId),
      ),
    )
    .limit(1);
  return row ?? null;
}

export async function hasStorageLocationRegistrationForExternalProject(
  ctx: OrgContext,
  executor: typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0],
  provider: CertifierProvider,
  externalProjectId: string,
): Promise<boolean> {
  requireOrgScope(ctx);
  const rows = await executor
    .select({ id: certifierStorageLocations.id })
    .from(certifierStorageLocations)
    .where(
      and(
        eq(certifierStorageLocations.organizationId, ctx.organizationId),
        eq(certifierStorageLocations.provider, provider),
        eq(certifierStorageLocations.externalProjectId, externalProjectId),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

export interface PersistStorageLocationRegistrationInput {
  customerLocationId: string;
  certifierProjectId: string;
  externalProjectId: string;
  externalStorageLocationId: string;
  supplierReference: string;
  submittedPayload: CreateStorageLocationRequest;
  payloadHash: string;
  provider?: CertifierProvider;
}

/**
 * First writer fixes the external identity and submitted snapshot permanently.
 * Concurrent losers read and return that winner without overwriting it.
 */
export async function persistStorageLocationRegistration(
  ctx: OrgContext,
  input: PersistStorageLocationRegistrationInput,
): Promise<CertifierStorageLocation> {
  requireOrgScope(ctx);
  await assertSameOrg(ctx, customerLocations, input.customerLocationId);
  const [project] = await db
    .select({ id: certifierProjects.id })
    .from(certifierProjects)
    .where(
      and(
        eq(certifierProjects.id, input.certifierProjectId),
        eq(certifierProjects.provider, input.provider ?? DEFAULT_PROVIDER),
        eq(certifierProjects.externalProjectId, input.externalProjectId),
        eq(certifierProjects.organizationId, ctx.organizationId),
      ),
    )
    .limit(1);
  if (!project) {
    throw new Error(
      "Storage Location registration project no longer matches its certifier mapping",
    );
  }
  if (
    input.submittedPayload.project_id !== input.externalProjectId ||
    input.submittedPayload.supplier_reference_id !== input.supplierReference
  ) {
    throw new Error(
      "Storage Location registration identity does not match its submitted payload",
    );
  }
  const provider = input.provider ?? DEFAULT_PROVIDER;
  const [inserted] = await db
    .insert(certifierStorageLocations)
    .values({
      organizationId: ctx.organizationId,
      provider,
      customerLocationId: input.customerLocationId,
      certifierProjectId: input.certifierProjectId,
      externalProjectId: input.externalProjectId,
      externalStorageLocationId: input.externalStorageLocationId,
      supplierReference: input.supplierReference,
      submittedPayload: input.submittedPayload,
      payloadHash: input.payloadHash,
    })
    .onConflictDoNothing({
      target: [
        certifierStorageLocations.provider,
        certifierStorageLocations.externalProjectId,
        certifierStorageLocations.customerLocationId,
      ],
    })
    .returning();
  if (inserted) return inserted;

  const winner = await getStorageLocationRegistration(
    ctx,
    input.customerLocationId,
    input.externalProjectId,
    provider,
  );
  if (!winner) {
    throw new Error(
      `Storage Location registration race for customer location ${input.customerLocationId} produced no winner`,
    );
  }
  return winner;
}

export async function setStorageLocationDrift(
  ctx: OrgContext,
  registrationId: string,
  input:
    | { status: "in_sync" }
    | { status: "drifted"; details: Record<string, unknown> },
): Promise<void> {
  requireOrgScope(ctx);
  await db
    .update(certifierStorageLocations)
    .set(
      input.status === "drifted"
        ? {
            driftStatus: "drifted",
            driftDetails: input.details,
            driftDetectedAt: new Date(),
            updatedAt: sql`now()`,
          }
        : {
            driftStatus: "in_sync",
            driftDetails: null,
            driftDetectedAt: null,
            updatedAt: sql`now()`,
          },
    )
    .where(
      and(
        eq(certifierStorageLocations.id, registrationId),
        eq(certifierStorageLocations.organizationId, ctx.organizationId),
      ),
    );
}

/**
 * Called only after a locked GET confirmed absence and reference reconciliation
 * confirmed a replacement. Keep the site snapshot and dependent claim history.
 */
export async function replaceMissingStorageLocationRegistration(
  ctx: OrgContext,
  expected: CertifierStorageLocation,
  externalStorageLocationId: string,
): Promise<CertifierStorageLocation | null> {
  requireOrgScope(ctx);
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(certifierStorageLocations)
      .set({
        externalStorageLocationId,
        driftStatus: "in_sync",
        driftDetails: null,
        driftDetectedAt: null,
        updatedAt: sql`now()`,
      })
      .where(and(
        eq(certifierStorageLocations.organizationId, ctx.organizationId),
        eq(certifierStorageLocations.id, expected.id),
        eq(certifierStorageLocations.provider, expected.provider),
        eq(certifierStorageLocations.customerLocationId, expected.customerLocationId),
        eq(certifierStorageLocations.certifierProjectId, expected.certifierProjectId),
        eq(certifierStorageLocations.externalProjectId, expected.externalProjectId),
        eq(certifierStorageLocations.externalStorageLocationId, expected.externalStorageLocationId),
        eq(certifierStorageLocations.supplierReference, expected.supplierReference),
        eq(certifierStorageLocations.payloadHash, expected.payloadHash),
      ))
      .returning();
    if (!row) return null;
    // Never rewrite a confirmed or ambiguous in-flight Biochar Application's
    // payload/IDs. It may already exist remotely with the old dependency.
    await tx
      .update(certifierBiocharApplications)
      .set({
        correctionStatus: "review_required",
        driftReason: "storage_location_replaced",
        updatedAt: sql`now()`,
      })
      .where(and(
        eq(certifierBiocharApplications.organizationId, ctx.organizationId),
        eq(certifierBiocharApplications.provider, expected.provider),
        eq(certifierBiocharApplications.storageLocationRegistrationId, expected.id),
        eq(certifierBiocharApplications.externalStorageLocationId, expected.externalStorageLocationId),
      ));
    return row;
  });
}

/** Transaction-local reference lookup for customer cascade and location deletes. */
export async function findRegisteredCustomerLocationIds(
  ctx: OrgContext,
  tx: DbTransaction,
  locationId: string,
): Promise<string[]> {
  requireOrgScope(ctx);
  const rows = await tx.select({ locationId: certifierStorageLocations.customerLocationId })
    .from(certifierStorageLocations).where(and(
      eq(certifierStorageLocations.organizationId, ctx.organizationId),
      eq(certifierStorageLocations.customerLocationId, locationId),
    )).limit(1);
  return rows.map(row => row.locationId);
}

/** All mappings, independent of project, read on the runner connection. */
export async function findCustomerLocationRegistrations(ctx: OrgContext, tx: DbTransaction, locationId: string) {
  requireOrgScope(ctx);
  return tx.select({ submittedPayload: certifierStorageLocations.submittedPayload, payloadHash: certifierStorageLocations.payloadHash }).from(certifierStorageLocations)
    .where(and(eq(certifierStorageLocations.organizationId, ctx.organizationId), eq(certifierStorageLocations.customerLocationId, locationId)));
}
