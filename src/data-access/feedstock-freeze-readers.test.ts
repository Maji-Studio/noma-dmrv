import { expect, it, vi } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import type { DbTransaction } from '@/db';
import type { OrgContext } from '@/lib/auth/server';
const mocks = vi.hoisted(() => ({ locks: vi.fn(), lineage: vi.fn() }));
vi.mock('@/db', () => ({ db: {} }));
vi.mock('./certification-lineage-guards', () => ({ getRecordLocks: mocks.locks,
  tryLockCertifiedLineageArtifacts: vi.fn(async () => new Set()),
  getLineageUnderLockedArtifacts: mocks.lineage, isSubmittedLineageRow: () => true }));
import { readRecordDependentsBatch } from './record-lock-dependents';
import { getFeedstockTypeLinkLock, getLockedFeedstockTypeLinkLock } from './feedstock-type-link-lock';
const ctx = { organizationId: 'org', userId: 'user' } as OrgContext;
function reader(results: unknown[][]) {
  const clauses: SQL[] = [];
  const select = () => {
    const rows = results.shift();
    const query = { from: () => query, orderBy: () => query,
      innerJoin: (_table: unknown, clause: SQL) => { clauses.push(clause); return query; },
      where: (clause: SQL) => { clauses.push(clause); return query; },
      then: (resolve: (value: unknown) => unknown) => Promise.resolve(rows).then(resolve) };
    return query;
  };
  return { tx: { select, selectDistinct: select } as unknown as DbTransaction, clauses };
}
function expectNoMassFilter(clauses: SQL[]) {
  const sql = clauses.map(clause => new PgDialect().sqlToQuery(clause).sql).join(' ');
  expect(sql).not.toContain('wet_mass_used_kg');
  expect(sql).toContain('organization_id');
}
it('keeps share links in record freeze dependencies', async () => {
  const { tx, clauses } = reader([[{ feedstockId: 'intake', id: 'saved-run' }]]);
  expect((await readRecordDependentsBatch(ctx, tx, 'feedstock', ['intake'])).get('intake'))
    .toEqual([{ kind: 'productionRun', id: 'saved-run' }]);
  expectNoMassFilter(clauses);
});
it('keeps share links in advisory and write feedstock-type freezes', async () => {
  mocks.locks.mockResolvedValue([{ level: 'sent', heldBy: [{ kind: 'removal', id: 'removal' }] }]);
  mocks.lineage.mockResolvedValue([{ removalId: 'removal' }]);
  const removal = { id: 'removal', code: 'RM1', facilityId: 'facility' };
  const advisory = reader([[{ id: 'type' }], [{ id: 'saved-run' }], [removal]]);
  expect(await getFeedstockTypeLinkLock(ctx, advisory.tx, 'type')).toEqual({ locked: true, removals: [removal] });
  expectNoMassFilter(advisory.clauses);
  const write = reader([[{ id: 'batch' }], [], [removal]]);
  expect(await getLockedFeedstockTypeLinkLock(ctx, write.tx, 'type')).toEqual({ locked: true, removals: [removal] });
  expectNoMassFilter(write.clauses);
});
it('leaves the Isometric link unlocked when only a marked credit batch holds the run', async () => {
  mocks.locks.mockResolvedValue([{ level: 'sent', heldBy: [{ kind: 'creditBatch', id: 'batch' }] }]);
  const { tx } = reader([[{ id: 'type' }], [{ id: 'saved-run' }]]);
  expect(await getFeedstockTypeLinkLock(ctx, tx, 'type')).toEqual({ locked: false, removals: [] });
});
