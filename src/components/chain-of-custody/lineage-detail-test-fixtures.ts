import { detailText, type LineageDetail } from "./lineage-detail";

/** Detail entries (typed, or read off a node's untyped data) as label and display text, the way the sheets and popups show them. */
export function shownDetails(details: unknown): Array<{ label: string; value: string }> {
  return ((details as readonly LineageDetail[] | undefined) ?? []).map((row) => ({ label: row.label, value: detailText(row) }));
}
