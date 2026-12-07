import { estimateStock } from './moisture-estimate';
import { describe, expect, it } from 'vitest';
import { rational, storeRational } from './exact';
import { BEFORE_LEDGER_SEQUENCE, outputStockBalance, preLedgerWetRemovals, projectBiocharLayers, projectMoistureBases, projectProductLayers, UNRESOLVED_STOCK_REASONS, UNRESOLVED_STOCK_SENTENCES, UnresolvedOutputStockError, type AllocationEffectRow, type CompletedRunRow } from './layer-projection';

const run: CompletedRunRow = { id: 'run', code: 'PR-0042', dryKg: '100.000', endTime: new Date('2026-09-01T12:00:00.000Z'), postingSequence: BigInt(1) };
const noRows = { sources: [], effects: [] };

/** A saved draw of `dryKg` from a layer, with the solids it took. */
function effect(id: string, layer: { productionRunId?: string; biocharProductId?: string }, dryKg: string, solidsKg: bigint, extra: Partial<AllocationEffectRow['allocation']> = {}): AllocationEffectRow {
  return {
    allocation: { id, productionRunId: layer.productionRunId ?? null, biocharProductId: layer.biocharProductId ?? null, targetBiocharProductId: null,
      dryMassKg: dryKg, basisSnapshot: { solidsKg: storeRational(rational(solidsKg)) }, ...extra },
    run: null,
  };
}

describe('biochar layers', () => {
  it('names the production run to repair when output dry mass is missing', () => {
    const unresolved = { ...run, dryKg: null };
    expect(() => projectBiocharLayers({ runs: [unresolved], ...noRows })).toThrow(
      'Production run PR-0042 has no output dry mass. Add the output wet mass and output moisture to that run, then try again.',
    );
  });

  it('says the output dry mass is zero rather than missing', () => {
    expect(() => projectBiocharLayers({ runs: [{ ...run, dryKg: '0.000' }], ...noRows })).toThrow(
      'Production run PR-0042 has zero output dry mass. Check its output wet mass and output moisture, then try again.',
    );
  });

  it.each([null, 'NaN', 'Infinity', '0'])('treats run dry mass %s as unresolved', dryKg => {
    expect(() => projectBiocharLayers({ runs: [{ ...run, dryKg }], ...noRows })).toThrow(UnresolvedOutputStockError);
  });

  it('treats a run with no end time as unresolved', () => {
    expect(() => projectBiocharLayers({ runs: [{ ...run, endTime: null }], ...noRows })).toThrow(UnresolvedOutputStockError);
    expect(() => projectBiocharLayers({ runs: [{ ...run, endTime: null }], ...noRows })).toThrow(
      'Production run PR-0042 has no end time. Add the end time to that run, then try again.',
    );
  });

  it('names both facts to repair when output dry mass and end time are missing', () => {
    expect(() => projectBiocharLayers({ runs: [{ ...run, dryKg: null, endTime: null }], ...noRows })).toThrow(
      'Production run PR-0042 has no output dry mass and no end time. Add the output wet mass, output moisture and end time to that run, then try again.',
    );
  });

  it('counts a product draw once when both its source snapshot and ledger allocation exist', () => {
    const [layer] = projectBiocharLayers({
      runs: [run],
      sources: [{ productId: 'posted', runId: run.id, dryKg: '30.000' }, { productId: 'legacy', runId: run.id, dryKg: '10.000' }],
      effects: [effect('a1', { productionRunId: run.id }, '30.000', BigInt(30), { targetBiocharProductId: 'posted' })],
    });
    expect(layer).toMatchObject({ remainingDryBiocharKg: '60.000', establishedDryBiocharKg: '100.000' });
    expect(layer.remainingSolidsKg).toEqual(rational(BigInt(60)));
  });

  it('takes the wet mass of the same pre-ledger draws the dry layer subtracts, before every posted movement', () => {
    const posted = effect('a1', { productionRunId: run.id }, '30.000', BigInt(30), { targetBiocharProductId: 'posted' });
    const sources = [{ productId: 'posted', runId: run.id, wetMassKg: '40.000' }, { productId: 'legacy', runId: run.id, wetMassKg: '12.500' }];
    expect(preLedgerWetRemovals(sources, [posted.allocation])).toEqual([
      { layerId: run.id, movementId: 'product:legacy', wetMassKg: '12.500', reversesAllocationId: null, sequence: BEFORE_LEDGER_SEQUENCE },
    ]);
  });

  describe('repair exclusion', () => {
    const unresolved = { ...run, dryKg: null };
    const options = { excludeUnresolvedRunId: run.id };

    it('drops only the unresolved run being repaired', () => {
      const other = { ...run, id: 'other' };
      expect(projectBiocharLayers({ runs: [unresolved, other], ...noRows }, options).map(layer => layer.id)).toEqual(['other']);
    });

    it('refuses to drop resolved stock', () => {
      expect(() => projectBiocharLayers({ runs: [run], ...noRows }, options)).toThrow('Only unresolved');
    });

    it('still fails on another unresolved run', () => {
      expect(() => projectBiocharLayers({ runs: [{ ...unresolved, id: 'other' }], ...noRows }, options)).toThrow(UnresolvedOutputStockError);
    });

    it('refuses to drop a run something already drew from', () => {
      expect(() => projectBiocharLayers({ runs: [unresolved], sources: [{ productId: 'p', runId: run.id, dryKg: '1.000' }], effects: [] }, options)).toThrow('downstream allocations');
      expect(() => projectBiocharLayers({ runs: [unresolved], sources: [], effects: [effect('a1', { productionRunId: run.id }, '1.000', BigInt(1))] }, options)).toThrow('downstream allocations');
    });
  });
});

describe('product layers', () => {
  const product = { id: 'product', placedAt: new Date('2026-09-01T12:00:00.000Z'), postingSequence: BigInt(1) };
  const zeroLine = { formulationIngredientId: 'zero', massKg: 0 };
  const positiveLine = { formulationIngredientId: 'positive', massKg: 50 };
  const snapshot = { biocharProductId: 'product', formulationIngredientId: 'positive', drySolidsKg: '40.000' };
  const project = (lines: unknown[], ingredients: typeof snapshot[]) => projectProductLayers({
    products: [{ ...product, composition: { ingredients: lines } }],
    sources: [{ productId: 'product', runId: 'run', dryKg: '100.000' }], ingredients, effects: [] });

  it('requires no snapshot for zero lines and sums only frozen positive solids', () => {
    expect(project([zeroLine], [])[0].ingredientDrySolidsKg).toBe('0.000');
    const [mixed] = project([zeroLine, positiveLine], [snapshot]);
    expect(mixed).toMatchObject({ ingredientDrySolidsKg: '40.000', establishedDryBiocharKg: '100.000' });
    expect(mixed.remainingSolidsKg).toEqual(rational(BigInt(140)));
  });

  it('rejects missing positive snapshots even when a zero-line snapshot fills the count', () => {
    expect(() => project([zeroLine, positiveLine], [])).toThrow('Ingredient dry solids are unresolved');
    expect(() => project([zeroLine, positiveLine], [{ ...snapshot, formulationIngredientId: 'zero' }])).toThrow('Ingredient dry solids are unresolved');
  });

  it('treats a product with no placement time as unresolved', () => {
    expect(() => projectProductLayers({ products: [{ ...product, placedAt: null, composition: {} }], sources: [], ingredients: [], effects: [] })).toThrow(UnresolvedOutputStockError);
  });

  it('reduces each source run by its share of saved draws, counting the split allocation once', () => {
    // The saved-row join fans one allocation out into one row per run it drew from: same
    // allocation (id 'a1', total dryMassKg 25) paired with a different run.productionRunId
    // each time, never a null run paired with a real one. Without uniqueAllocations dedup,
    // the total below would double-count to 50.000 (100 - 25 - 25) instead of 75.000.
    const draw = effect('a1', { biocharProductId: 'product' }, '25.000', BigInt(25));
    const [layer] = projectProductLayers({ products: [{ ...product, composition: {} }], ingredients: [],
      sources: [{ productId: 'product', runId: 'r1', dryKg: '60.000' }, { productId: 'product', runId: 'r2', dryKg: '40.000' }],
      effects: [{ ...draw, run: { productionRunId: 'r1', dryMassKg: '15.000' } }, { ...draw, run: { productionRunId: 'r2', dryMassKg: '10.000' } }] });
    expect(layer.remainingDryBiocharKg).toBe('75.000');
    expect(layer.runs.map(r => r.remainingDryKg)).toEqual(['45.000', '30.000']);
  });
});

describe('balance at an instant', () => {
  const later = { ...run, id: 'later', endTime: new Date('2026-09-16T12:00:00.000Z'), postingSequence: BigInt(2) };
  const layers = projectBiocharLayers({ runs: [run, later], ...noRows });

  it('keeps later receipts in the all-layers balance but out of availability', () => {
    expect(outputStockBalance(layers, '2026-09-15T12:00:00.000Z')).toMatchObject({ allLayersDryKg: '200.000', availableDryKg: '100.000' });
  });

  it.each([['2026-09-16T11:59:00.000Z', '100.000'], ['2026-09-16T12:00:00.000Z', '200.000']])('counts a layer from the instant it was placed (%s)', (at, availableDryKg) => {
    expect(outputStockBalance(layers, at).availableDryKg).toBe(availableDryKg);
  });
});

describe('moisture bases', () => {
  const [layer] = projectBiocharLayers({ runs: [run], ...noRows });
  const occurredAt = new Date('2026-09-02T12:00:00.000Z');
  const reading = (movementId: string, moisturePercent: number) => ({ layerId: run.id, movementId, moisturePercent, solidsBasisKg: { numerator: '100', denominator: '1' }, occurredAt, sequence: BigInt(1) });
  const removal = (movementId: string, wetMassKg: string | null, reversesAllocationId: string | null = null) => ({ layerId: run.id, movementId, wetMassKg, reversesAllocationId, sequence: BigInt(2) });
  const none = { readings: [], removals: [], reversedMovementIds: new Set<string>() };

  it('uses the recorded wet mass and drops readings and removals a correction reversed', () => {
    const [basis] = projectMoistureBases([layer], { recordedWetKg: new Map([[run.id, '125.000']]), readings: [reading('kept', 10), reading('reversed', 30)],
      removals: [removal('kept', '20.000'), removal('reversed', '30.000'), removal('reversal', '-30.000', 'allocation'), removal('count', null)], reversedMovementIds: new Set(['reversed']) });
    expect(basis.recorded).toEqual({ solidsKg: rational(BigInt(100)), wetKg: rational(BigInt(125)) });
    expect(basis.readings.map(r => [r.moisturePercent, r.solidsKg])).toEqual([[10, rational(BigInt(100))]]);
    expect(basis.removals.map(r => r.wetKg)).toEqual([rational(BigInt(20))]);
  });

  it.each([null, 'NaN', '-1'])('has no recorded basis for wet mass %s', wet => {
    expect(projectMoistureBases([layer], { recordedWetKg: new Map([[run.id, wet]]), ...none })[0].recorded).toBeNull();
  });
});

describe('unresolved stock reasons', () => {
  const product = { id: 'product', placedAt: new Date('2026-09-01T12:00:00.000Z'), postingSequence: BigInt(1) };
  const products = (composition: unknown, placedAt: Date | null = product.placedAt) => () => projectProductLayers({ products: [{ ...product, placedAt, composition }],
    sources: [{ productId: 'product', runId: 'run', dryKg: '100.000' }], ingredients: [], effects: [] });
  const reasonOf = (project: () => unknown) => {
    try {
      project();
    } catch (error) {
      if (error instanceof UnresolvedOutputStockError) return error;
      throw error;
    }
    throw new Error('Expected unresolved stock');
  };

  it.each([
    ['run_incomplete', () => projectBiocharLayers({ runs: [{ ...run, endTime: null }], ...noRows })],
    ['product_placement_missing', products({}, null)],
    ['ingredient_mass_invalid', products({ ingredients: [{ formulationIngredientId: 'i', massKg: -1 }] })],
    ['ingredient_snapshot_mismatch', products({ ingredients: [{ formulationIngredientId: 'i', massKg: 5 }] })],
  ] as const)('names %s at its throw site', (reason, project) => {
    const error = reasonOf(project);
    expect(error.reason).toBe(reason);
    expect(UNRESOLVED_STOCK_REASONS).toContain(reason);
  });

  it('keeps the operator message each throw site had', () => {
    expect(reasonOf(() => projectBiocharLayers({ runs: [{ ...run, dryKg: null }], ...noRows })).message).toBe(`Production run ${run.code} has no output dry mass. Add the output wet mass and output moisture to that run, then try again.`);
    expect(reasonOf(products({ ingredients: [{ formulationIngredientId: 'i', massKg: 5 }] })).message).toBe('Ingredient dry solids are unresolved');
  });

  it('gives every reason one fixed public sentence without dashes', () => {
    for (const reason of UNRESOLVED_STOCK_REASONS) {
      const sentence = UNRESOLVED_STOCK_SENTENCES[reason];
      expect(sentence).toMatch(/^[A-Z].*\.$/);
      expect(sentence).not.toMatch(/[–—]/);
    }
    expect(new Set(Object.values(UNRESOLVED_STOCK_SENTENCES)).size).toBe(UNRESOLVED_STOCK_REASONS.length);
  });
});


it('reconstructs exact solids after each live draw, including counts, without replaying allocation policy', () => {
  const at = '2026-10-20T12:00:00.000Z';
  const layer = { id: 'run', placedAt: '2026-10-19T12:00:00.000Z', postingSequence: BigInt(1),
    establishedDryBiocharKg: '80', ingredientDrySolidsKg: '0', remainingDryBiocharKg: '40', remainingSolidsKg: rational(BigInt(40)),
    runs: [{ productionRunId: 'run', establishedDryKg: '80', remainingDryKg: '40' }] };
  const row = (movementId: string, sequence: number, solids: string, wetMassKg: string | null) => ({ layerId: 'run', movementId,
    sequence: BigInt(sequence), solidsKg: { numerator: solids, denominator: '1' }, wetMassKg, reversesAllocationId: null,
    moisturePercent: 50, occurredAt: new Date(at), kind: 'loss' });
  const [basis] = projectMoistureBases([layer], { recordedWetKg: new Map([['run', '100']]), readings: [],
    removals: [row('next', 3, '10', '20'), row('loss', 2, '25', '50'), { ...row('count', 4, '5', null), kind: 'count' },
      row('corrected', 1, '8', '10'), { ...row('reversal', 5, '-8', '-10'), reversesAllocationId: 'old-allocation' }],
    reversedMovementIds: new Set(['corrected']) });
  expect(basis.removals.map(r => [r.sequence, r.solidsKg])).toEqual([
    [BigInt(4), rational(BigInt(40))], [BigInt(3), rational(BigInt(45))], [BigInt(2), rational(BigInt(55))],
  ]);
  expect(basis.removals[0].wetKg).toEqual(rational(BigInt(0)));
  // Without a count reading, the later wet draw subtracts from the 110 kg re-estimate.
  expect(estimateStock([basis], at)).toMatchObject({ wetKg: 90, solidsKg: 40, moisturePercent: 50, basis: { source: 'draw', at, kind: 'loss' } });
});

it('uses the frozen exact wet share rather than its rounded storage grams at the strict boundary', () => {
  const at = '2026-10-20T12:00:00.000Z';
  const layer = { id: 'run', placedAt: at, postingSequence: BigInt(1), establishedDryBiocharKg: '80', ingredientDrySolidsKg: '0',
    remainingDryBiocharKg: '60', remainingSolidsKg: rational(BigInt(60)), runs: [] };
  const [basis] = projectMoistureBases([layer], { recordedWetKg: new Map([['run', '100']]), readings: [], reversedMovementIds: new Set(),
    removals: [{ layerId: 'run', movementId: 'draw', wetMassKg: '40.000', wetShareKg: { numerator: '400001', denominator: '10000' },
      solidsKg: { numerator: '20', denominator: '1' }, sequence: BigInt(2), reversesAllocationId: null,
      moisturePercent: 50, occurredAt: new Date(at), kind: 'delivery' }] });
  expect(estimateStock([basis], at)).toMatchObject({ wetKg: 120, moisturePercent: 50, basis: { source: 'draw', at, kind: 'delivery' } });
});
