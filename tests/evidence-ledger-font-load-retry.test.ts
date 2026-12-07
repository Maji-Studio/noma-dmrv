/**
 * One failed font read must not block every later ledger render in the process.
 *
 * react-pdf keeps a font source's first load promise, rejected or not, and the
 * ledger fonts keep their one-time preparation promise. Both are cleared on
 * failure, so the next render retries. Own file: the font store and the
 * preparation promise must start fresh.
 */
import { createElement as h } from "react";
import { describe, expect, it } from "vitest";
import { Document, Font, Page, Text } from "@react-pdf/renderer";
import { renderLedgerToBuffer } from "@/lib/certification/evidence-ledger/pdf-theme";

type LoadableSource = { _load: () => Promise<void> };

/** Make the first read of the first registered source fail once. */
function failFirstFontReadOnce(): void {
  const register = Font.register;
  let armed = true;
  Font.register = (data) => {
    register(data);
    if (!armed || !("family" in data)) return;
    armed = false;
    const [source] = Font.getRegisteredFonts()[data.family].sources as unknown as LoadableSource[];
    const read = source._load.bind(source);
    let failed = false;
    source._load = async () => {
      if (!failed) {
        failed = true;
        throw new Error("transient font read failure");
      }
      return read();
    };
  };
}

const doc = () =>
  h(Document, {}, h(Page, { size: "A4" }, h(Text, { style: { fontFamily: "DM Sans" } }, "Ledger")));

describe("evidence ledger font preparation", () => {
  it("retries after a failed font read instead of failing every later render", async () => {
    failFirstFontReadOnce();

    await expect(renderLedgerToBuffer(doc())).rejects.toThrow("transient font read failure");
    const bytes = await renderLedgerToBuffer(doc());
    expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
  });
});
