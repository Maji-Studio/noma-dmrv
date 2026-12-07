import { TEST_SITE_POSITION } from "./test-org";
import type { OrgContext } from "@/lib/auth/server";
import { formatUtcDate } from "@/lib/date-utils";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, type SQL } from "drizzle-orm";
import { db, type DbTransaction } from "@/db";
import {
  biocharProducts, biocharProductSourceAllocations, binMovements, deliveries, deliveryLines, type DeliveryLine,
  formulations, orders, outputStockAllocations, outputStockMoistureReadings, outputStockRunAllocations,
  activityEvents, applicationOutputAllocations, applications, customerLocations, customerLocationFacilityDistances, facilities, productionRuns,
  reactors, storageLocations, users, productIngredientSnapshots, type Delivery,
} from "@/db/schema";

type Executor = typeof db | DbTransaction;
type ProductValues = typeof biocharProducts.$inferInsert;
type OrderValues = typeof orders.$inferInsert;
type DeliveryValues = typeof deliveries.$inferInsert;
type ProductFixture = Omit<ProductValues, "placedAt" | "productionDate" | "formulationId" | "massKg" | "moistureContentPercent" | "waterAddedKg" | "storageLocationId" | "sourceBiocharStorageLocationId"> & {
  productionDate?: string;
  massKg?: number;
  moistureContentPercent?: number;
  waterAddedKg?: number;
  storageLocationId?: string | null;
  sourceBiocharStorageLocationId?: string | null;
  placedAt?: Date;
  formulationId?: string | null;
};
type OrderFixture = Omit<OrderValues, "formulationId" | "customerLocationId"> & {
  formulationId?: string;
  customerLocationId?: string;
  biocharProductId?: string;
};
/** biocharProductId declares allocation provenance only; it is never inserted into deliveries. */
export type LineFixture = Pick<DeliveryLine, "orderId" | "deliveredWetMassKg"> &
  Partial<Pick<DeliveryLine, "storageLocationId" | "massDryKg" | "moistureContentPercent">> & { biocharProductId?: string };
type DeliveryFixture = Omit<DeliveryValues, "customerLocationId"> & (
  LineFixture | { lines: [LineFixture, ...LineFixture[]] }
);
type SavedDelivery = Delivery & { lines: DeliveryLine[] };
type ApplicationFixture = Omit<typeof applications.$inferInsert, "deliveryLineId"> &
  ({ deliveryLineId: string } | { deliveryId: string });
const FIXTURE_PLACED_AT = new Date("2025-01-01T00:00:00.000Z");
/** Fixture source runs end this long before the product they fill is placed. */
const FIXTURE_RUN_LEAD_MS = 60 * 60 * 1000;
const sourceByOrder = new Map<string, string>();
const ownedBins = new Set<string>();
const ownedCustomerLocations = new Set<string>();
const ownedRuns = new Set<string>();
const ownedReactors = new Set<string>();
const ownedFormulations = new Set<string>();
const GRAMS_PER_KG = 1_000;
const GRAMS_PER_TONNE = 1_000_000;
const PERCENT_SCALE = 100;
const FIXTURE_PRODUCT_MASS_KG = 100;

/** Consumer fixtures declare facts directly; stock writer tests must use preview/post. */
async function productFixture(executor: Executor, input: ProductFixture): Promise<ProductValues> {
  let formulationId = input.formulationId;
  if (!formulationId) {
    const [recipe] = await executor.insert(formulations).values({
      organizationId: input.organizationId, code: `E2E-RECIPE-${randomUUID()}`,
      name: "E2E Pure fixture", biocharRatio: 1,
    }).returning();
    formulationId = recipe.id;
    ownedFormulations.add(recipe.id);
  }
  const placedAt = input.placedAt ?? (input.productionDate ? new Date(input.productionDate) : FIXTURE_PLACED_AT);
  const sourceRun = input.linkedProductionRunId
    ? (await executor.select().from(productionRuns).where(eq(productionRuns.id, input.linkedProductionRunId)))[0]
    : undefined;
  const productionDate = input.productionDate ?? formatUtcDate(sourceRun?.startTime ?? placedAt);
  let sourceBiocharStorageLocationId = input.sourceBiocharStorageLocationId ?? sourceRun?.biocharStorageLocationId;
  let storageLocationId = input.storageLocationId;
  for (const type of ["biochar_bin", "product_bin"] as const) {
    if (type === "biochar_bin" ? sourceBiocharStorageLocationId : storageLocationId) continue;
    const [bin] = await executor.insert(storageLocations).values({
      organizationId: input.organizationId, facilityId: input.facilityId, type,
      formulationId: type === "product_bin" ? formulationId : null,
      code: `E2E-BIN-${randomUUID()}`, name: `E2E Product fixture ${randomUUID()}`,
    }).returning();
    ownedBins.add(bin.id);
    if (type === "biochar_bin") sourceBiocharStorageLocationId = bin.id;
    else storageLocationId = bin.id;
  }
  return { ...input, formulationId, placedAt, productionDate,
    massKg: input.massKg ?? FIXTURE_PRODUCT_MASS_KG, moistureContentPercent: input.moistureContentPercent ?? 0,
    waterAddedKg: input.waterAddedKg ?? 0,
    sourceBiocharStorageLocationId: sourceBiocharStorageLocationId!, storageLocationId: storageLocationId!,
  };
}
export function outputProductFixtureValues(executor: Executor, input: ProductFixture): Promise<ProductValues>;
export function outputProductFixtureValues(executor: Executor, input: ProductFixture[]): Promise<ProductValues[]>;
export async function outputProductFixtureValues(executor: Executor, input: ProductFixture | ProductFixture[]) {
  return Array.isArray(input) ? Promise.all(input.map(row => productFixture(executor, row))) : productFixture(executor, input);
}

async function orderFixture(executor: Executor, input: OrderFixture): Promise<OrderValues> {
  const { biocharProductId, ...values } = input;
  const id = values.id ?? randomUUID();
  let formulationId = input.formulationId;
  if (biocharProductId) {
    const [product] = await executor.select().from(biocharProducts).where(eq(biocharProducts.id, biocharProductId));
    if (!product) throw new Error("Fixture product must exist before its order");
    formulationId ??= product.formulationId;
    sourceByOrder.set(id, biocharProductId);
  }
  if (!formulationId) throw new Error("Fixture order requires a formulation");
  let customerLocationId = input.customerLocationId;
  if (customerLocationId === undefined) {
    const [location] = await executor.insert(customerLocations).values({
      ...TEST_SITE_POSITION,
      organizationId: input.organizationId, customerId: input.customerId,
      name: `E2E Order destination ${randomUUID()}`,
    }).returning({ id: customerLocations.id });
    customerLocationId = location.id;
    ownedCustomerLocations.add(location.id);
  }
  return { ...values, id, formulationId, customerLocationId };
}
export function outputOrderFixtureValues(executor: Executor, input: OrderFixture): Promise<OrderValues>;
export function outputOrderFixtureValues(executor: Executor, input: OrderFixture[]): Promise<OrderValues[]>;
export async function outputOrderFixtureValues(executor: Executor, input: OrderFixture | OrderFixture[]) {
  return Array.isArray(input) ? Promise.all(input.map(row => orderFixture(executor, row))) : orderFixture(executor, input);
}

async function ensureProductBin(executor: Executor, product: typeof biocharProducts.$inferSelect) {
  if (product.storageLocationId) return product.storageLocationId;
  const [bin] = await executor.insert(storageLocations).values({
    organizationId: product.organizationId, facilityId: product.facilityId,
    formulationId: product.formulationId, type: "product_bin",
    code: `E2E-BIN-${randomUUID()}`, name: `E2E Product fixture ${randomUUID()}`,
  }).returning();
  ownedBins.add(bin.id);
  await executor.update(biocharProducts).set({ storageLocationId: bin.id }).where(eq(biocharProducts.id, product.id));
  return bin.id;
}

export async function persistFixtureProvenance(executor: Executor, delivery: DeliveryLine & Pick<Delivery, "deliveryDate">, productId: string | undefined, requireEstablishedSource = false) {
  if (requireEstablishedSource && (!productId || delivery.massDryKg == null || delivery.deliveredWetMassKg == null)) throw new Error("E2E delivery requires a measured product source");
  // Null dry mass deliberately represents unresolved evidence in some tests.
  if (!productId || delivery.massDryKg == null || delivery.deliveredWetMassKg == null) return;
  const [product] = await executor.select().from(biocharProducts).where(eq(biocharProducts.id, productId));
  if (!product) throw new Error("Fixture source product is missing");
  const sources = await executor.select().from(biocharProductSourceAllocations).where(eq(biocharProductSourceAllocations.biocharProductId, product.id));
  if (requireEstablishedSource && !sources.length) throw new Error("E2E delivery cannot invent product source provenance");
  let runShares = sources.map(source => ({ id: source.productionRunId, dry: source.allocatedDryMassKg }));
  if (!runShares.length && product.linkedProductionRunId) runShares = [{ id: product.linkedProductionRunId, dry: delivery.massDryKg }];
  if (!runShares.length) {
    const [reactor] = await executor.insert(reactors).values({ organizationId: product.organizationId, facilityId: product.facilityId, code: `E2E-REACTOR-${randomUUID()}`, identifier: `E2E Fixture reactor ${randomUUID()}`, reactorType: "auger" }).returning();
    ownedReactors.add(reactor.id);
    const [outputBin] = await executor.insert(storageLocations).values({
      organizationId: product.organizationId, facilityId: product.facilityId,
      code: `E2E-OUT-${randomUUID()}`, name: `E2E Run output ${randomUUID()}`, type: "biochar_bin",
    }).returning();
    ownedBins.add(outputBin.id);
    const [run] = await executor.insert(productionRuns).values({ biocharStorageLocationId: outputBin.id, biocharMoisturePercent: 0, biocharOutputKg: delivery.massDryKg, organizationId: product.organizationId, facilityId: product.facilityId, reactorId: reactor.id, code: `E2E-RUN-${randomUUID()}`, status: "complete", outputPostedAt: product.placedAt, startTime: new Date(product.placedAt.getTime() - FIXTURE_RUN_LEAD_MS), biocharDryMassKg: delivery.massDryKg }).returning();
    ownedRuns.add(run.id);
    runShares = [{ id: run.id, dry: delivery.massDryKg }];
  }
  const dry = delivery.massDryKg;
  // Existing source facts describe the whole layer, not just this delivery.
  // Keep journal balances faithful when several consumer fixtures draw it.
  const previousDraws = await executor.select({ dry: outputStockAllocations.dryMassKg })
    .from(outputStockAllocations).where(eq(outputStockAllocations.biocharProductId, product.id));
  const establishedDry = sources.reduce((sum, source) => sum + source.allocatedDryMassKg, 0);
  const beforeDry = requireEstablishedSource && sources.length
    ? establishedDry - previousDraws.reduce((sum, draw) => sum + Number(draw.dry), 0)
    : dry;

  if (requireEstablishedSource && (dry <= 0 || Math.round(dry * GRAMS_PER_KG) > Math.round(beforeDry * GRAMS_PER_KG) || product.placedAt > delivery.deliveryDate)) throw new Error("E2E delivery exceeds eligible established product stock");
  const ingredients = await executor.select().from(productIngredientSnapshots)
    .where(eq(productIngredientSnapshots.biocharProductId, product.id));
  const establishedGrams = BigInt(Math.round(establishedDry * GRAMS_PER_KG));
  const ingredientGrams = ingredients.reduce((sum, ingredient) => sum + BigInt(Math.round(Number(ingredient.drySolidsKg) * GRAMS_PER_KG)), BigInt(0));
  const dryGrams = BigInt(Math.round(dry * GRAMS_PER_KG));
  if (requireEstablishedSource) {
    const [recipe] = await executor.select().from(formulations).where(eq(formulations.id, product.formulationId));
    if (!ingredients.length && recipe?.biocharRatio !== 1) throw new Error("E2E pure product requires a Pure biochar formulation");
    const composition = product.composition as { ingredients?: unknown[] };
    if ((composition.ingredients?.length ?? 0) !== ingredients.length) throw new Error("E2E mixed product requires retained ingredient solids");
    const measuredSolids = delivery.deliveredWetMassKg * (1 - (delivery.moistureContentPercent ?? NaN) / PERCENT_SCALE);
    const expectedDryGrams = Math.round(measuredSolids * Number(establishedGrams) / Number(establishedGrams + ingredientGrams) * GRAMS_PER_KG);
    if (!Number.isFinite(expectedDryGrams) || expectedDryGrams !== Number(dryGrams)) throw new Error("E2E delivery dry allocation must match its measured load and fixed composition");
  }

  const solidsKg = establishedGrams > BigInt(0)
    ? { numerator: String(dryGrams * (establishedGrams + ingredientGrams)), denominator: String(establishedGrams * BigInt(GRAMS_PER_KG)) }
    : { numerator: String(dryGrams), denominator: String(GRAMS_PER_KG) };
  const [movement] = await executor.insert(binMovements).values({ organizationId: delivery.organizationId, storageLocationId: delivery.storageLocationId, lane: "product", movementType: "adjustment", massDeltaKg: -delivery.deliveredWetMassKg, reason: "Saved consumer-test fixture", outputKind: "delivery", occurredAt: delivery.deliveryDate, idempotencyKey: randomUUID(), basisFingerprint: "fixture-snapshot", inputSnapshot: { kind: "delivery", deliveryId: delivery.deliveryId, deliveryLineId: delivery.id, wetMassKg: delivery.deliveredWetMassKg, moisturePercent: delivery.moistureContentPercent }, outputDryDeltaKg: String(-dry), balanceBeforeDryKg: String(beforeDry), balanceAfterDryKg: String(beforeDry - dry) }).returning();
  const [allocation] = await executor.insert(outputStockAllocations).values({ organizationId: delivery.organizationId, movementId: movement.id, sourceStorageLocationId: delivery.storageLocationId, biocharProductId: product.id, deliveryLineId: delivery.id, dryMassKg: String(dry), wetMassKg: String(delivery.deliveredWetMassKg), basisSnapshot: { fixture: true, solidsKg } }).returning();
  const sourceTotal = runShares.reduce((sum, source) => sum + source.dry, 0);
  let allocatedGrams = 0;
  for (const [index, source] of runShares.entries()) {
    const grams = index === runShares.length - 1 ? Math.round(dry * GRAMS_PER_KG) - allocatedGrams : Math.round(dry * GRAMS_PER_KG * source.dry / sourceTotal);
    allocatedGrams += grams;
    await executor.insert(outputStockRunAllocations).values({ organizationId: delivery.organizationId, allocationId: allocation.id, productionRunId: source.id, dryMassKg: String(grams / GRAMS_PER_KG) });
  }
}

export async function insertOutputDeliveryFixture<T>(executor: Executor, input: DeliveryFixture | DeliveryFixture[], select: (row: SavedDelivery) => T, requireEstablishedSource = false): Promise<T[]> {
  const result: T[] = [];
  for (const values of Array.isArray(input) ? input : [input]) {
    const inputs = "lines" in values ? values.lines : [values];
    const [order] = await executor.select().from(orders).where(eq(orders.id, inputs[0].orderId));
    if (!order) throw new Error("Fixture order is missing");
    const [pair] = await executor.select().from(customerLocationFacilityDistances).where(and(
      eq(customerLocationFacilityDistances.organizationId, values.organizationId),
      eq(customerLocationFacilityDistances.locationId, order.customerLocationId),
      eq(customerLocationFacilityDistances.facilityId, values.facilityId),
    ));
    const [saved] = await executor.insert(deliveries).values({
      recordedDistanceKm: pair?.distanceKm ?? null, recordedDistanceSource: pair?.distanceSource ?? null,
      ...values, customerLocationId: order.customerLocationId,
    }).returning();
    const lines: DeliveryLine[] = [];
    for (const [position, line] of inputs.entries()) {
      const [lineOrder] = await executor.select().from(orders).where(eq(orders.id, line.orderId));
      const productId = line.biocharProductId ?? sourceByOrder.get(line.orderId);
      const [product] = productId ? await executor.select().from(biocharProducts).where(eq(biocharProducts.id, productId)) : [];
      let storageLocationId = line.storageLocationId ?? (product ? await ensureProductBin(executor, product) : undefined);
      if (!storageLocationId) {
        const [bin] = await executor.insert(storageLocations).values({ organizationId: values.organizationId, facilityId: values.facilityId, formulationId: lineOrder.formulationId, type: "product_bin", code: `E2E-BIN-${randomUUID()}`, name: `E2E Delivery fixture ${randomUUID()}` }).returning();
        ownedBins.add(bin.id);
        storageLocationId = bin.id;
      }
      const [savedLine] = await executor.insert(deliveryLines).values({
        organizationId: values.organizationId, deliveryId: saved.id, customerLocationId: order.customerLocationId,
        orderId: line.orderId, storageLocationId, position, deliveredWetMassKg: line.deliveredWetMassKg,
        moistureContentPercent: line.moistureContentPercent, massDryKg: line.massDryKg,
      }).returning();
      lines.push(savedLine);
      await persistFixtureProvenance(executor, { ...savedLine, deliveryDate: saved.deliveryDate }, productId, requireEstablishedSource);
    }
    result.push(select({ ...saved, lines }));
  }
  return result;
}

/** E2E consumers must establish their product sources before posting deliveries. */
export function insertEstablishedOutputDeliveryFixture<T>(executor: Executor, input: DeliveryFixture | DeliveryFixture[], select: (row: SavedDelivery) => T) {
  return insertOutputDeliveryFixture(executor, input, select, true);
}

/** Remove new journal children before existing fixture cleanup deletes parents. */
export async function deleteOutputDeliveryFixtures(executor: Executor, predicate: SQL | undefined) {
  const rows = await executor.select({ id: deliveries.id }).from(deliveries).where(predicate);
  if (rows.length) {
    const ids = rows.map(row => row.id);
    const lineIds = executor.select({ id: deliveryLines.id }).from(deliveryLines).where(inArray(deliveryLines.deliveryId, ids));
    const allocations = await executor.select({ id: outputStockAllocations.id, movementId: outputStockAllocations.movementId }).from(outputStockAllocations).where(inArray(outputStockAllocations.deliveryLineId, lineIds));
    await executor.delete(applicationOutputAllocations).where(inArray(applicationOutputAllocations.deliveryLineId, lineIds));
    if (allocations.length) {
      await executor.delete(outputStockRunAllocations).where(inArray(outputStockRunAllocations.allocationId, allocations.map(row => row.id)));
      await executor.delete(outputStockAllocations).where(inArray(outputStockAllocations.id, allocations.map(row => row.id)));
      await executor.delete(outputStockMoistureReadings).where(inArray(outputStockMoistureReadings.movementId, allocations.map(row => row.movementId)));
      await executor.delete(binMovements).where(inArray(binMovements.id, allocations.map(row => row.movementId)));
    }
  }
  return executor.delete(deliveries).where(predicate);
}

export async function deleteOutputOrderFixtures(executor: Executor, predicate: SQL | undefined) {
  const rows = await executor.select({ customerLocationId: orders.customerLocationId }).from(orders).where(predicate);
  const result = await executor.delete(orders).where(predicate);
  for (const customerLocationId of new Set(rows.map(row => row.customerLocationId))) {
    if (!ownedCustomerLocations.has(customerLocationId)) continue;
    const [order] = await executor.select({ id: orders.id }).from(orders).where(eq(orders.customerLocationId, customerLocationId));
    if (!order) await executor.delete(customerLocations).where(eq(customerLocations.id, customerLocationId));
  }
  return result;
}

export async function cleanupOutputFixtureParents(executor: Executor, facilityId: string) {
  const runs = await executor.select({ id: productionRuns.id }).from(productionRuns).where(eq(productionRuns.facilityId, facilityId));
  const ownRunIds = runs.map(row => row.id).filter(id => ownedRuns.has(id));
  if (ownRunIds.length) await executor.delete(outputStockMoistureReadings).where(inArray(outputStockMoistureReadings.productionRunId, ownRunIds));
  if (ownRunIds.length) await executor.delete(productionRuns).where(inArray(productionRuns.id, ownRunIds));
  const reactorRows = await executor.select({ id: reactors.id }).from(reactors).where(eq(reactors.facilityId, facilityId));
  const ownReactorIds = reactorRows.map(row => row.id).filter(id => ownedReactors.has(id));
  if (ownReactorIds.length) await executor.delete(reactors).where(inArray(reactors.id, ownReactorIds));
  const bins = await executor.select({ id: storageLocations.id }).from(storageLocations).where(eq(storageLocations.facilityId, facilityId));
  const ownBinIds = bins.map(row => row.id).filter(id => ownedBins.has(id));
  if (ownBinIds.length) await executor.delete(storageLocations).where(inArray(storageLocations.id, ownBinIds));
}

export async function deleteOutputProductFixtures(executor: Executor, predicate: SQL | undefined) {
  const products = await executor.select().from(biocharProducts).where(predicate);
  const productIds = products.map(product => product.id);
  if (productIds.length) {
    const draws = await executor.select().from(outputStockAllocations).where(inArray(outputStockAllocations.targetBiocharProductId, productIds));
    if (draws.length) {
      await executor.delete(outputStockRunAllocations).where(inArray(outputStockRunAllocations.allocationId, draws.map(draw => draw.id)));
      await executor.delete(outputStockAllocations).where(inArray(outputStockAllocations.id, draws.map(draw => draw.id)));
      await executor.delete(outputStockMoistureReadings).where(inArray(outputStockMoistureReadings.movementId, draws.map(draw => draw.movementId)));
      await executor.delete(binMovements).where(inArray(binMovements.id, draws.map(draw => draw.movementId)));
    }
  }
  if (productIds.length) await executor.delete(productIngredientSnapshots).where(inArray(productIngredientSnapshots.biocharProductId, productIds));
  const sourcedIds = products.map(product => product.id);
  if (sourcedIds.length) await executor.delete(biocharProductSourceAllocations).where(inArray(biocharProductSourceAllocations.biocharProductId, sourcedIds));
  const result = await executor.delete(biocharProducts).where(predicate);
  for (const product of products) {
    if (!product.storageLocationId || !ownedBins.has(product.storageLocationId)) continue;
    const [otherProduct] = await executor.select({ id: biocharProducts.id }).from(biocharProducts).where(eq(biocharProducts.storageLocationId, product.storageLocationId));
    const [otherDelivery] = await executor.select({ id: deliveryLines.id }).from(deliveryLines).where(eq(deliveryLines.storageLocationId, product.storageLocationId));
    if (!otherProduct && !otherDelivery) await executor.delete(storageLocations).where(eq(storageLocations.id, product.storageLocationId));
  }
  for (const formulationId of new Set(products.map(product => product.formulationId))) {
    if (!ownedFormulations.has(formulationId)) continue;
    const [product] = await executor.select({ id: biocharProducts.id }).from(biocharProducts).where(eq(biocharProducts.formulationId, formulationId));
    const [order] = await executor.select({ id: orders.id }).from(orders).where(eq(orders.formulationId, formulationId));
    const [bin] = await executor.select({ id: storageLocations.id }).from(storageLocations).where(eq(storageLocations.formulationId, formulationId));
    if (!product && !order && !bin) await executor.delete(formulations).where(eq(formulations.id, formulationId));
  }
  return result;
}

export async function deleteOutputFacilityFixtures(executor: Executor, predicate: SQL | undefined) {
  const rows = await executor.select({ id: facilities.id }).from(facilities).where(predicate);
  if (rows.length) await executor.delete(activityEvents).where(inArray(activityEvents.facilityId, rows.map(row => row.id)));
  for (const row of rows) await cleanupOutputFixtureParents(executor, row.id);
  return executor.delete(facilities).where(predicate);
}

export async function deleteOutputApplicationFixtures(executor: Executor, predicate: SQL | undefined) {
  const rows = await executor.select({ id: applications.id }).from(applications).where(predicate);
  if (rows.length) await executor.delete(applicationOutputAllocations).where(inArray(applicationOutputAllocations.applicationId, rows.map(row => row.id)));
  return executor.delete(applications).where(predicate);
}

/** Freeze explicitly declared historical application shares, including deliberately invalid guard fixtures. */
export async function insertOutputApplicationFixture<T>(executor: Executor, input: ApplicationFixture | ApplicationFixture[], select: (row: typeof applications.$inferSelect) => T, requireSavedDelivery = false): Promise<T[]> {
  const result: T[] = [];
  for (const values of Array.isArray(input) ? input : [input]) {
    const matches = await executor.select().from(deliveryLines).where("deliveryLineId" in values
      ? eq(deliveryLines.id, values.deliveryLineId) : eq(deliveryLines.deliveryId, values.deliveryId));
    if (matches.length !== 1) throw new Error("Select one saved line for the application fixture");
    const [delivery] = matches;
    if (requireSavedDelivery) {
      const previous = await executor.select().from(applications).where(eq(applications.deliveryLineId, delivery.id));
      if (delivery?.massDryKg != null && delivery.deliveredWetMassKg && values.biocharAppliedDryTons != null &&
        Math.round(values.biocharAppliedDryTons * GRAMS_PER_TONNE) !== Math.round(values.biocharAppliedTons * GRAMS_PER_TONNE * delivery.massDryKg / delivery.deliveredWetMassKg)) {
        throw new Error("E2E application must use proportional shares of its saved delivery");
      }
      const usedWet = previous.reduce((sum, row) => sum + Math.round(row.biocharAppliedTons * GRAMS_PER_TONNE), 0);
      const usedDry = previous.reduce((sum, row) => sum + Math.round((row.biocharAppliedDryTons ?? 0) * GRAMS_PER_TONNE), 0);
      if (!delivery || delivery.massDryKg == null || delivery.deliveredWetMassKg == null || values.biocharAppliedDryTons == null ||
        usedWet + Math.round(values.biocharAppliedTons * GRAMS_PER_TONNE) > Math.round(delivery.deliveredWetMassKg * GRAMS_PER_KG) ||
        usedDry + Math.round(values.biocharAppliedDryTons * GRAMS_PER_TONNE) > Math.round(delivery.massDryKg * GRAMS_PER_KG)) {
        throw new Error("E2E application exceeds its saved delivery allocation");
      }
    }
    const [application] = await executor.insert(applications).values({ ...values, deliveryLineId: delivery.id }).returning();
    const sources = await executor.select({ productId: outputStockAllocations.biocharProductId, runId: outputStockRunAllocations.productionRunId, dry: outputStockRunAllocations.dryMassKg }).from(outputStockAllocations).innerJoin(outputStockRunAllocations, eq(outputStockRunAllocations.allocationId, outputStockAllocations.id)).where(eq(outputStockAllocations.deliveryLineId, application.deliveryLineId));
    const total = sources.reduce((sum, source) => sum + Number(source.dry), 0);
    if (requireSavedDelivery && !total) throw new Error("E2E application requires saved delivery source shares");
    let dryGrams = 0;
    let wetGrams = 0;
    for (const [index, source] of sources.entries()) {
      if (!source.productId || !total || application.biocharAppliedDryTons == null) continue;
      const last = index === sources.length - 1;
      const dry = last ? Math.round(application.biocharAppliedDryTons * GRAMS_PER_TONNE) - dryGrams : Math.round(application.biocharAppliedDryTons * GRAMS_PER_TONNE * Number(source.dry) / total);
      const wet = last ? Math.round(application.biocharAppliedTons * GRAMS_PER_TONNE) - wetGrams : Math.round(application.biocharAppliedTons * GRAMS_PER_TONNE * Number(source.dry) / total);
      dryGrams += dry;
      wetGrams += wet;
      await executor.insert(applicationOutputAllocations).values({ organizationId: application.organizationId, applicationId: application.id, deliveryLineId: application.deliveryLineId, biocharProductId: source.productId, productionRunId: source.runId, wetMassKg: String(wet / GRAMS_PER_KG), dryMassKg: String(dry / GRAMS_PER_KG) });
    }
    result.push(select(application));
  }
  return result;
}

/** Preserve the completed-delivery custody boundary in UI consumer fixtures. */
export function insertEstablishedOutputApplicationFixture<T>(executor: Executor, input: ApplicationFixture | ApplicationFixture[], select: (row: typeof applications.$inferSelect) => T) {
  return insertOutputApplicationFixture(executor, input, select, true);
}

/** Establish a pure product layer for tests that exercise the real delivery writer. */
export async function preparePureOutputProductFixture(executor: Executor, productId: string) {
  const [product] = await executor.select().from(biocharProducts).where(eq(biocharProducts.id, productId));
  if (!product || product.massKg == null || product.moistureContentPercent == null) throw new Error("Pure writer fixture requires measured product mass and moisture");
  const storageLocationId = await ensureProductBin(executor, product);
  const [existing] = await executor.select().from(biocharProductSourceAllocations).where(eq(biocharProductSourceAllocations.biocharProductId, product.id));
  if (existing) return { storageLocationId, formulationId: product.formulationId };
  let run = product.linkedProductionRunId ? (await executor.select().from(productionRuns).where(eq(productionRuns.id, product.linkedProductionRunId)))[0] : undefined;
  let sourceStorageLocationId = run?.biocharStorageLocationId ?? product.sourceBiocharStorageLocationId;
  if (!sourceStorageLocationId) {
    const [sourceBin] = await executor.insert(storageLocations).values({ organizationId: product.organizationId, facilityId: product.facilityId, type: "biochar_bin", code: `E2E-SOURCE-${randomUUID()}`, name: `E2E Source ${randomUUID()}` }).returning();
    ownedBins.add(sourceBin.id);
    sourceStorageLocationId = sourceBin.id;
  }
  const dryKg = Math.round(product.massKg * (1 - product.moistureContentPercent / PERCENT_SCALE) * GRAMS_PER_KG) / GRAMS_PER_KG;
  if (!run) {
    const [reactor] = await executor.insert(reactors).values({ organizationId: product.organizationId, facilityId: product.facilityId, code: `E2E-REACTOR-${randomUUID()}`, identifier: `E2E Reactor ${randomUUID()}`, reactorType: "auger" }).returning();
    ownedReactors.add(reactor.id);
    [run] = await executor.insert(productionRuns).values({ organizationId: product.organizationId, facilityId: product.facilityId, reactorId: reactor.id, biocharStorageLocationId: sourceStorageLocationId, code: `E2E-RUN-${randomUUID()}`, status: "complete", outputPostedAt: new Date(product.placedAt.getTime() - FIXTURE_RUN_LEAD_MS), startTime: new Date(product.placedAt.getTime() - 2 * FIXTURE_RUN_LEAD_MS), endTime: new Date(product.placedAt.getTime() - FIXTURE_RUN_LEAD_MS), biocharDryMassKg: dryKg, biocharOutputKg: product.massKg, biocharMoisturePercent: product.moistureContentPercent }).returning();
    ownedRuns.add(run.id);
  }
  await executor.insert(biocharProductSourceAllocations).values({ organizationId: product.organizationId, biocharProductId: product.id, productionRunId: run.id, sourceStorageLocationId, allocatedDryMassKg: dryKg, allocatedWetMassKg: product.massKg });
  await executor.update(biocharProducts).set({ sourceBiocharStorageLocationId: sourceStorageLocationId }).where(eq(biocharProducts.id, product.id));
  return { storageLocationId, formulationId: product.formulationId };
}

export async function ensureOutputFixtureActor(ctx: OrgContext) {
  await db.insert(users).values({ id: ctx.userId, email: `${ctx.userId}@e2e.local`, name: "E2E Fixture actor" }).onConflictDoNothing();
}
