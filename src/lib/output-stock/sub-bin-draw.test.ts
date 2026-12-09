import { storeRational } from './exact';
import { planOutputStock } from './planner';
import { describe, expect, it } from 'vitest';
import { afterEarlierDraws, takesAtOneMoisture, moveSubBin, orderSubBins, planSubBinRows, subBinSources, type SubBinCapacity } from './sub-bin-draw';

// The plan's split example: B-0412 holds 843.2 kg solids, B-0419 637.0 kg.
const B0412: SubBinCapacity = { layerId: 'b0412', solidsKg: 843.2, estimatedMoisturePercent: 32 };
const B0419: SubBinCapacity = { layerId: 'b0419', solidsKg: 637, estimatedMoisturePercent: 35 };
const B0426: SubBinCapacity = { layerId: 'b0426', solidsKg: 900, estimatedMoisturePercent: 30 };

describe('planSubBinRows', () => {
  it('shows only the first sub-bin before a weight is entered', () => {
    const plan = planSubBinRows([B0412, B0419], {}, null);
    expect(plan.rows.map(r => r.layerId)).toEqual(['b0412']);
    expect(plan.complete).toBe(false);
  });

  it('keeps a load inside the first sub-bin to one row', () => {
    const plan = planSubBinRows([B0412, B0419], { b0412: 30 }, 900);
    expect(plan.rows).toEqual([{ layerId: 'b0412', emptied: false, wetKg: 900 }]);
    expect(plan.unreached).toEqual(['b0419']);
    expect(plan.complete).toBe(true);
  });

  it('reproduces the worked example: B-0412 is emptied, B-0419 takes the rest', () => {
    const plan = planSubBinRows([B0412, B0419], { b0412: 30, b0419: 33 }, 1500);
    expect(plan.rows.map(r => [r.layerId, r.emptied])).toEqual([['b0412', true], ['b0419', false]]);
    expect(plan.rows[0].wetKg).toBeCloseTo(1204.571, 3);
    expect(plan.rows[1].wetKg).toBeCloseTo(295.429, 3);
    expect(plan.shortfallWetKg).toBe(0);
  });

  it('reveals the next row from the estimate before the first reading is typed', () => {
    // 843.2 ÷ 0.68 = 1,240 kg wet at the 32% estimate.
    expect(planSubBinRows([B0412, B0419], {}, 1239).rows).toHaveLength(1);
    expect(planSubBinRows([B0412, B0419], {}, 1241).rows).toHaveLength(2);
  });

  it('lets a typed reading move the boundary', () => {
    // At 30% B-0412 holds 1,204.6 kg wet, so 1,220 kg now reaches B-0419.
    expect(planSubBinRows([B0412, B0419], { b0412: 30 }, 1220).rows).toHaveLength(2);
  });

  it('reaches the next sub-bin a gram past the boundary, as the planner does', () => {
    // At 30% B-0412 holds 843.2 ÷ 0.7 = 1,204.5714 kg wet.
    expect(planSubBinRows([B0412, B0419], { b0412: 30 }, 1204.572).rows).toHaveLength(2);
  });

  it('does not reach the next sub-bin when the load closes one exactly', () => {
    const plan = planSubBinRows([B0412, B0419], { b0412: 32 }, 1240);
    expect(plan.rows).toEqual([{ layerId: 'b0412', emptied: false, wetKg: 1240 }]);
    expect(plan.unreached).toEqual(['b0419']);
  });

  it('stops at a sub-bin whose moisture is unknown until it is read', () => {
    const unknown = { ...B0412, estimatedMoisturePercent: null };
    const plan = planSubBinRows([unknown, B0419], {}, 5000);
    expect(plan.rows).toEqual([{ layerId: 'b0412', emptied: false, wetKg: null }]);
    expect(plan.complete).toBe(false);
    expect(planSubBinRows([unknown, B0419], { b0412: 30 }, 5000).rows).toHaveLength(2);
  });

  it('reports the wet mass the chosen sub-bins cannot cover', () => {
    const plan = planSubBinRows([B0412, B0419], { b0412: 30, b0419: 33 }, 2500);
    expect(plan.rows.every(r => r.emptied)).toBe(true);
    // 1,204.571 + 950.746 = 2,155.318 kg wet.
    expect(plan.shortfallWetKg).toBeCloseTo(344.682, 3);
    expect(plan.complete).toBe(true);
  });

  it('ignores a reading that is not a usable percentage', () => {
    expect(planSubBinRows([B0412, B0419], { b0412: 100 }, 1239).rows).toHaveLength(1);
    expect(planSubBinRows([B0412, B0419], { b0412: Number.NaN }, 1241).rows).toHaveLength(2);
  });
});

describe('subBinSources', () => {
  it('sends the reached sub-bins in order once each has a reading', () => {
    const plan = planSubBinRows([B0412, B0419, B0426], { b0412: 30, b0419: 33 }, 1500);
    expect(subBinSources(plan, { b0412: 30, b0419: 33, b0426: 20 })).toEqual([
      { layerId: 'b0412', moisturePercent: 30 },
      { layerId: 'b0419', moisturePercent: 33 },
    ]);
  });

  it('sends nothing while a reached sub-bin has no reading', () => {
    const plan = planSubBinRows([B0412, B0419], { b0412: 30 }, 1500);
    expect(subBinSources(plan, { b0412: 30 })).toBeNull();
  });
});

describe('orderSubBins', () => {
  it('drains oldest first without an operator order', () => {
    expect(orderSubBins([B0412, B0419, B0426], null).map(s => s.layerId)).toEqual(['b0412', 'b0419', 'b0426']);
  });

  it('keeps only ticked sub-bins, in the operator order, that are still in the bin', () => {
    expect(orderSubBins([B0412, B0419, B0426], ['b0426', 'gone', 'b0412']).map(s => s.layerId)).toEqual(['b0426', 'b0412']);
  });
});

describe('moveSubBin', () => {
  it('moves one sub-bin up or down and leaves the ends in place', () => {
    expect(moveSubBin(['a', 'b', 'c'], 'c', -1)).toEqual(['a', 'c', 'b']);
    expect(moveSubBin(['a', 'b', 'c'], 'a', 1)).toEqual(['b', 'a', 'c']);
    expect(moveSubBin(['a', 'b', 'c'], 'a', -1)).toEqual(['a', 'b', 'c']);
    expect(moveSubBin(['a', 'b', 'c'], 'c', 1)).toEqual(['a', 'b', 'c']);
  });

  it('moves a sub-bin to a dropped position', () => {
    expect(moveSubBin(['a', 'b', 'c'], 'c', { to: 0 })).toEqual(['c', 'a', 'b']);
    expect(moveSubBin(['a', 'b', 'c'], 'a', { to: 2 })).toEqual(['b', 'c', 'a']);
  });
});

describe('afterEarlierDraws', () => {
  const layer = { layerId: 'p1', placedAt: '2026-09-12T12:00:00.000Z', solidsKg: 80, dryMassKg: 80, wetEstimateKg: 100, moisturePercent: 20 };
  it('takes the wet mass actually drawn off the wet stock, as the ledger does', () => {
    // 20 kg wet at 50% takes 10 kg of solids: 70 kg of solids stay in 80 kg wet, not the 87.5 kg a solids share gives.
    const [left] = afterEarlierDraws([layer], [{ p1: { solidsKg: 10, wetKg: 20, moisturePercent: 50 } }]);
    expect(left).toMatchObject({ solidsKg: 70, dryMassKg: 70, wetEstimateKg: 80 });
    // The ledger keeps the sub-bin's moisture until a re-estimate or a count.
    expect(left.moisturePercent).toBeCloseTo(20);
  });
  it('re-estimates what stays at the draw\'s reading when wet stock would drop below its solids', () => {
    // 100 kg wet at 80% takes 20 kg of solids; 0 kg wet would hold 60 kg: the ledger reads 60 kg at 80%, 300 kg wet.
    const [left] = afterEarlierDraws([layer], [{ p1: { solidsKg: 20, wetKg: 100, moisturePercent: 80 } }]);
    expect(left.wetEstimateKg).toBeCloseTo(300);
    expect(left.moisturePercent).toBeCloseTo(80);
  });
  it('replays earlier loads in list order, each at its own reading', () => {
    // The first load re-estimates at 80% (300 kg wet for 60 kg); the second takes 50 kg wet at 80%, 10 kg of solids.
    const [left] = afterEarlierDraws([layer], [
      { p1: { solidsKg: 20, wetKg: 100, moisturePercent: 80 } },
      { p1: { solidsKg: 10, wetKg: 50, moisturePercent: 80 } },
    ]);
    expect(left.solidsKg).toBe(50);
    expect(left.wetEstimateKg).toBeCloseTo(250);
  });
  it('keeps the sub-bin\'s own moisture basis apart from its wet balance', () => {
    // 80 kg of solids in 85 kg wet, estimated at 20%: a draw that does not re-estimate leaves 20%, not 5.9%.
    const held = { ...layer, wetEstimateKg: 85 };
    const [left] = afterEarlierDraws([held], [{ p1: { solidsKg: 4, wetKg: 5, moisturePercent: 20 } }]);
    expect(left.wetEstimateKg).toBeCloseTo(80);
    expect(left.moisturePercent).toBeCloseTo(20);
  });
  it('keeps a draft reading the ledger cannot store out of the replay instead of throwing', () => {
    const replay = () => afterEarlierDraws([layer], [{ p1: { solidsKg: 20, wetKg: 100, moisturePercent: 80.1234567890123 } }]);
    expect(replay).not.toThrow();
    expect(replay()[0].solidsKg).toBe(60);
  });
  it('drops a sub-bin the earlier loads emptied', () => {
    expect(afterEarlierDraws([layer], [{ p1: { solidsKg: 80, wetKg: 100, moisturePercent: 20 } }])).toEqual([]);
  });
});

describe('takesAtOneMoisture', () => {
  it('takes the sub-bins in the bin\'s order at the saved moisture, not at their estimates', () => {
    // 500 kg saved at 20% takes 400 kg of solids: 300 from P1 (all it holds), 100 from P2.
    const takes = takesAtOneMoisture([{ layerId: 'p1', solidsKg: 300 }, { layerId: 'p2', solidsKg: 1000 }], 500, 20);
    expect(takes?.p1.solidsKg).toBeCloseTo(300);
    expect(takes?.p2.solidsKg).toBeCloseTo(100);
    expect(takes?.p2.moisturePercent).toBe(20);
  });
});

describe('delivery replay against the save planner', () => {
  const at = '2026-12-01T12:00:00.000Z';
  const bins = ['p1', 'p2', 'p3'].map(layerId => ({ layerId, solidsKg: 1, dryMassKg: 1, wetEstimateKg: 1, moisturePercent: 0, placedAt: at }));
  const layers = bins.map((bin, i) => ({ id: bin.layerId, placedAt: at, postingSequence: BigInt(i), establishedDryBiocharKg: 1,
    remainingDryBiocharKg: 1, ingredientDrySolidsKg: 0, runs: [{ productionRunId: bin.layerId, establishedDryKg: 1, remainingDryKg: 1 }] }));

  it('reaches the second sub-bin even when the saved one-reading draw takes less than a milligram there', () => {
    const wetKg = 1.001;
    const moisturePercent = 0.0999;
    const saved = planOutputStock(layers, at, { kind: 'wet', wetKg, moisturePercent });
    const takes = takesAtOneMoisture(bins, wetKg, moisturePercent);
    expect(Object.keys(takes!)).toEqual(saved.allocations.map(a => a.layerId));
    for (const a of saved.allocations) expect(takes![a.layerId].exactSolidsKg).toEqual(storeRational(a.solidsKg));
    const remaining = afterEarlierDraws(bins, [takes!]);
    const next = planSubBinRows(remaining.map(bin => ({ ...bin, estimatedMoisturePercent: 0 })), {}, 1);
    const nextSave = planOutputStock(saved.remainingLayers, at, { kind: 'wet', wetKg: 1, moisturePercent: 0 });
    expect(next.rows.map(row => row.layerId)).toEqual(nextSave.allocations.map(a => a.layerId));
  });

  it('carries a positive sub-milligram remainder into the next order and asks for both readings', () => {
    const wetKg = 1;
    const sources = [{ layerId: 'p1', moisturePercent: 0.00005 }];
    const saved = planOutputStock(layers, at, { kind: 'ordered', wetKg, sources });
    const capacities = bins.map(bin => ({ ...bin, estimatedMoisturePercent: 0 }));
    const first = planSubBinRows(capacities, { p1: sources[0].moisturePercent }, wetKg);
    const remaining = afterEarlierDraws(capacities, [first.takes!]);
    expect(remaining[0]).toMatchObject({ layerId: 'p1', exactSolidsKg: storeRational(saved.remainingLayers[0].remainingSolidsKg!) });
    const next = planSubBinRows(remaining, { p1: 0, p2: 0 }, wetKg);
    const nextSave = planOutputStock(saved.remainingLayers, at, { kind: 'ordered', wetKg, sources: bins.slice(0, 2).map(({ layerId }) => ({ layerId, moisturePercent: 0 })) });
    expect(next.rows.map(row => row.layerId)).toEqual(nextSave.allocations.map(a => a.layerId));
  });
});
