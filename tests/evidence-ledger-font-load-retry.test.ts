/**
 * Font reads must not block ledger renders that do not need them, and one
 * failed read must not block every later render in the process.
 *
 * react-pdf loads only the faces a document uses and keeps each face's first
 * load promise, rejected or not. The evidence-ledger fonts clear a rejected
 * promise so the next render retries. Own file: the font store must start
 * fresh.
 */
import { createElement as h } from "react";
import { describe, expect, it } from "vitest";
import { Document, Font, Page, Text } from "@react-pdf/renderer";
import { renderLedgerToBuffer } from "@/lib/certification/evidence-ledger/pdf-theme";

type LoadableSource = { fontWeight: number; _load: () => Promise<void> };

/** Regular fails its first read; Bold, which the document never uses, never reads. */
function breakFontReads(): void {
  const register = Font.register;
  Font.register = (data) => {
    register(data);
    if (!("family" in data) || data.family !== "DM Sans") return;
    for (const source of Font.getRegisteredFonts()[data.family].sources as unknown as LoadableSource[]) {
      const read = source._load.bind(source);
      if (source.fontWeight === 700) {
        source._load = () => Promise.reject(new Error("unreadable bold face"));
      } else if (source.fontWeight === 400) {
        let failed = false;
        source._load = async () => {
          if (!failed) {
            failed = true;
            throw new Error("transient font read failure");
          }
          return read();
        };
      }
    }
  };
}

const doc = () =>
  h(Document, {}, h(Page, { size: "A4" }, h(Text, { style: { fontFamily: "DM Sans" } }, "Ledger")));

describe("evidence ledger font loading", () => {
  it("retries a failed read and never waits on a face the document does not use", async () => {
    breakFontReads();

    await expect(renderLedgerToBuffer(doc())).rejects.toThrow("transient font read failure");
    const bytes = await renderLedgerToBuffer(doc());
    expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
  });
});
