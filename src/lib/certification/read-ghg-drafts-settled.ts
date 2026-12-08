const GHG_DRAFT_READ_CONCURRENCY = 4;

/** Drain every registry read, retaining mirror order for failure selection. */
export async function readGhgDraftsSettled<Mirror, Result>(
  mirrors: readonly Mirror[],
  read: (mirror: Mirror) => Promise<Result>,
): Promise<PromiseSettledResult<Result>[]> {
  const results: PromiseSettledResult<Result>[] = [];
  const remaining = mirrors.entries();
  const workers = Array.from({ length: Math.min(GHG_DRAFT_READ_CONCURRENCY, mirrors.length) }, async () => {
    for (const [index, mirror] of remaining) {
      try {
        results[index] = { status: "fulfilled", value: await read(mirror) };
      } catch (reason) {
        results[index] = { status: "rejected", reason };
      }
    }
  });
  await Promise.all(workers);
  return results;
}
