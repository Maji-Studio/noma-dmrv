import type {
  ChainOfCustodyData,
  ChainSourceLineage,
} from "@/data-access/chain-of-custody";

interface SourceChain<Run, Feedstock, Reactor> {
  productionRun: Run | null;
  feedstocks: Feedstock[];
  reactor?: Reactor;
  sources?: {
    productionRun: Run;
    feedstocks: Feedstock[];
    reactor?: Reactor;
    allocatedWetMassKg?: number | null;
    allocatedDryMassKg?: number | null;
  }[];
}

/** Normalize allocation-backed and legacy single-run chain payloads. */
export function resolveChainSources(
  chain: Pick<
    ChainOfCustodyData,
    "sources" | "productionRun" | "reactor" | "feedstocks"
  >,
): ChainSourceLineage[];
/** Also accept the narrow structural records used by pure mass builders. */
export function resolveChainSources<Run, Feedstock, Reactor>(
  chain: SourceChain<Run, Feedstock, Reactor>,
): NonNullable<SourceChain<Run, Feedstock, Reactor>["sources"]>;
export function resolveChainSources<Run, Feedstock, Reactor>(
  chain: SourceChain<Run, Feedstock, Reactor>,
): NonNullable<SourceChain<Run, Feedstock, Reactor>["sources"]> {
  if (chain.sources && chain.sources.length > 0) {
    return chain.sources;
  }
  return chain.productionRun
    ? [
        {
          productionRun: chain.productionRun,
          reactor: chain.reactor,
          feedstocks: chain.feedstocks,
          allocatedWetMassKg: null,
          allocatedDryMassKg: null,
        },
      ]
    : [];
}

/**
 * The wet kg every run in these sources drew from each intake: each
 * intake and run pair counted once however many sources repeat it, summed
 * across runs. Null for an intake when any of its pairs has no figure, so a
 * single run's share never stands in for the total.
 */
export function intakeWetDrawnKg(
  sources: readonly Pick<ChainSourceLineage, "productionRun" | "feedstocks">[],
): Map<string, number | null> {
  const pairs = new Map<string, Map<string, number | null>>();
  for (const source of sources) {
    for (const feedstock of source.feedstocks) {
      const runs = pairs.get(feedstock.id) ?? new Map<string, number | null>();
      if (!runs.has(source.productionRun.id)) runs.set(source.productionRun.id, feedstock.wetMassUsedKg ?? null);
      pairs.set(feedstock.id, runs);
    }
  }
  return new Map([...pairs].map(([id, runs]) => {
    const values = [...runs.values()];
    return [id, values.some((value) => value == null) ? null : values.reduce<number>((sum, value) => sum + value!, 0)];
  }));
}
