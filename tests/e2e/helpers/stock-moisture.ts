import { expect, type Page } from "@playwright/test";

/** The single moisture field each stock form shows when its bin does not split the draw. */
const SINGLE_FIELD = {
  stock: "#stock-moisture",
  "product-source": "#moistureContentPercent",
} as const;

type StockForm = keyof typeof SINGLE_FIELD | "delivery";

/** A delivery carries one reading per order; its fields are named by the order's position in the list. */
function readingSelectors(form: StockForm, line: number) {
  if (form === "delivery") return { single: `[id="lines.${line}.moisturePercent"]`, rows: `input[id^="delivery-line-${line}-moisture-"]` };
  return { single: SINGLE_FIELD[form], rows: `input[id^="${form}-moisture-"]` };
}

/** A load that reaches more sub-bins than this is not something a spec builds. */
const MAX_ROW_PASSES = 6;

/**
 * Enter the moisture of an output-bin draw. A split bin shows one required
 * reading per sub-bin the load reaches: every row shown is set to `value`,
 * then any row a reading reveals, until none is left empty. A bin that does
 * not split (a mix bin, or one with nothing in it yet) keeps one field.
 * Enter the wet mass first: it decides which rows appear. `line` is the
 * position of the order on a delivery.
 */
export async function fillStockMoisture(page: Page, form: StockForm, value: string, line = 0) {
  const selectors = readingSelectors(form, line);
  const single = page.locator(selectors.single);
  const rows = page.locator(selectors.rows);
  await expect(single.or(rows.first())).toBeVisible();
  if (await single.isVisible()) {
    await single.fill(value);
    return;
  }
  for (let pass = 0; pass < MAX_ROW_PASSES; pass++) {
    let filled = 0;
    for (const row of await rows.all()) {
      if (pass > 0 && (await row.inputValue()) !== "") continue;
      await row.fill(value);
      filled++;
    }
    if (filled === 0) return;
  }
}
