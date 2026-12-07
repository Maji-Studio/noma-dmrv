import { and, eq } from "drizzle-orm";
import type { SubmissionKey } from "@/data-access/certification-submissions";
import { db } from "@/db";
import { certificationSubmissions } from "@/db/schema/certification";
import { TEST_ORG_ID } from "./test-org";

export async function listRows(key: SubmissionKey) {
  return db
    .select()
    .from(certificationSubmissions)
    .where(
      and(
        eq(certificationSubmissions.provider, key.provider),
        eq(certificationSubmissions.submissionType, key.submissionType),
        eq(certificationSubmissions.localEntityType, key.localEntityType),
        eq(certificationSubmissions.localEntityId, key.localEntityId),
      ),
    )
    .orderBy(certificationSubmissions.version);
}

export async function seedRow(
  key: SubmissionKey,
  args: {
    version: number;
    status: "draft" | "submitted" | "accepted" | "rejected" | "superseded";
    payloadHash: string;
    externalId?: string | null;
    lockedAt?: Date | null;
    metadata?: Record<string, unknown> | null;
  },
) {
  const [row] = await db
    .insert(certificationSubmissions)
    .values({
      organizationId: TEST_ORG_ID,
      ...key,
      version: args.version,
      status: args.status,
      payloadHash: args.payloadHash,
      externalId: args.externalId ?? null,
      lockedAt: args.lockedAt ?? null,
      payloadSnapshot: { semantic: { seeded: true } },
      metadata: args.metadata ?? null,
    })
    .returning();
  return row;
}
