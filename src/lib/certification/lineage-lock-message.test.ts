import { describe, expect, it } from "vitest";
import { recordLocks } from "@/lib/record-lock";
import {
  formatCertificationLineageLockMessage,
  formatRecordFilesLockedMessage,
  RECORD_FILES_INTERRUPTED_MESSAGE,
  RECORD_FILES_LOCKED_MESSAGE,
} from "./lineage-lock-message";

describe("formatCertificationLineageLockMessage", () => {
  it("offers an unlocked order when creating a delivery", () => {
    expect(formatCertificationLineageLockMessage({ mutation: "create", subjectEntityType: "delivery", lineageEntityType: "order" })).toBe(
      "Cannot create this delivery because the selected order is locked by a certification submission. Select an order that is not locked. Held by a Removal. If Isometric sends the GHG Statement back, refresh its status to edit again.",
    );
  });

  it.each([
    ["creditBatch", "a credit batch"], ["productionRun", "a production run"],
    ["sample", "a sample"], ["application", "an application"], ["delivery", "a delivery"],
    ["order", "an order"], ["biocharProduct", "a biochar product"], ["feedstock", "a feedstock"],
    ["transportLeg", "a transport leg"], ["vehicle", "a vehicle"],
    ["facility", "a facility"], ["feedstockType", "a feedstock type"],
  ] as const)("uses the correct article for a selected %s", (lineageEntityType, phrase) => {
    const subjectEntityType = lineageEntityType === "delivery" ? "application" : "delivery";
    expect(formatCertificationLineageLockMessage({ mutation: "create", subjectEntityType, lineageEntityType })).toContain(`Select ${phrase} that is not locked.`);
  });

  it("names an application and its selected locked delivery", () => {
    expect(
      formatCertificationLineageLockMessage({
        mutation: "create",
        subjectEntityType: "application",
        lineageEntityType: "delivery",
      }),
    ).toBe(
      "Cannot create this application because the selected delivery is locked by a certification submission. Select a delivery that is not locked. Held by a Removal. If Isometric sends the GHG Statement back, refresh its status to edit again.",
    );
  });

  it("names a biochar product and its selected locked production run", () => {
    expect(
      formatCertificationLineageLockMessage({
        mutation: "create",
        subjectEntityType: "biocharProduct",
        lineageEntityType: "productionRun",
      }),
    ).toBe(
      "Cannot create this biochar product because the selected production run is locked by a certification submission. Select a production run that is not locked. Held by a Removal. If Isometric sends the GHG Statement back, refresh its status to edit again.",
    );
  });

  it.each([
    ["feedstock", "feedstock"],
    ["biocharProduct", "biochar product"],
    ["sample", "sample"],
  ] as const)(
    "names a transport leg and its selected %s parent",
    (lineageEntityType, label) => {
      expect(
        formatCertificationLineageLockMessage({
          mutation: "create",
          subjectEntityType: "transportLeg",
          lineageEntityType,
          lineageRelationship: "linked",
        }),
      ).toBe(
        `Cannot create this transport leg because the linked ${label} is locked by a certification submission. Held by a Removal. If Isometric sends the GHG Statement back, refresh its status to edit again.`,
      );
    },
  );

  it("uses it for a same-entity update", () => {
    expect(
      formatCertificationLineageLockMessage({
        mutation: "update",
        subjectEntityType: "application",
        lineageEntityType: "application",
      }),
    ).toBe(
      "Cannot update this application because it is locked by a certification submission. Held by a Removal. If Isometric sends the GHG Statement back, refresh its status to edit again.",
    );
  });

  it("names the linked parent of an existing child record", () => {
    expect(
      formatCertificationLineageLockMessage({
        mutation: "update",
        subjectEntityType: "transportLeg",
        lineageEntityType: "feedstock",
      }),
    ).toBe(
      "Cannot update this transport leg because the linked feedstock is locked by a certification submission. Held by a Removal. If Isometric sends the GHG Statement back, refresh its status to edit again.",
    );
  });

  it("does not offer selection when a create uses a derived parent", () => {
    expect(
      formatCertificationLineageLockMessage({
        mutation: "create",
        subjectEntityType: "biocharProduct",
        lineageEntityType: "productionRun",
        lineageRelationship: "linked",
      }),
    ).toBe(
      "Cannot create this biochar product because the linked production run is locked by a certification submission. Held by a Removal. If Isometric sends the GHG Statement back, refresh its status to edit again.",
    );
  });

  it("names the selected parent for a re-parenting update", () => {
    expect(
      formatCertificationLineageLockMessage({
        mutation: "update",
        subjectEntityType: "application",
        lineageEntityType: "delivery",
        lineageRelationship: "selected",
      }),
    ).toBe(
      "Cannot update this application because the selected delivery is locked by a certification submission. Select a delivery that is not locked. Held by a Removal. If Isometric sends the GHG Statement back, refresh its status to edit again.",
    );
  });

  it("uses the shared lock explanation for credit-batch deletion", () => {
    expect(
      formatCertificationLineageLockMessage({
        mutation: "delete",
        subjectEntityType: "creditBatch",
        lineageEntityType: "creditBatch",
      }),
    ).toBe(
      "Cannot delete this credit batch because it is locked by a certification submission. Held by a Removal. If Isometric sends the GHG Statement back, refresh its status to edit again.",
    );
  });
});

it("names the holding Removal and gives interrupted-attempt guidance", () => {
  const message = formatCertificationLineageLockMessage({ mutation: "update", subjectEntityType: "creditBatch", lineageEntityType: "creditBatch",
    lock: { level: "sent", heldBy: [{ kind: "removal", id: "removal-123", label: "REM-123" }], freeFields: [], howToFree: "To edit again, delete or resume that Removal, or review its records in Isometric." } });
  expect(message).toContain("Removal REM-123");
  expect(message).toContain("To edit again, delete or resume that Removal, or review its records in Isometric.");
  expect(message).not.toContain("Wait for Isometric");
});


it("never prints internal holder IDs when a human label is missing", () => {
  const message = formatCertificationLineageLockMessage({ mutation: "update", subjectEntityType: "creditBatch", lineageEntityType: "creditBatch",
    lock: { level: "sent", heldBy: [{ kind: "removal", id: "internal-uuid" }], freeFields: [], howToFree: "Resume the Removal." } });
  expect(message).toContain("Held by a Removal.");
  expect(message).not.toContain("internal-uuid");
});

describe("formatRecordFilesLockedMessage", () => {
  const interrupted = { kind: "removal", id: "interrupted" };
  const submitted = { kind: "removal", id: "submitted" };

  it("names the marked credit batch and how to free the files", () => {
    const lock = recordLocks.sample({
      certifiedBatch: { kind: "creditBatch", id: "batch", label: "CB-1" },
      dependents: [], removals: [],
    });
    expect(formatRecordFilesLockedMessage(lock)).toBe(
      "This record's files cannot change. Held by credit batch CB-1. Untick Already certified on the credit batch first to make this change.",
    );
  });

  it("reads interrupted only when every holder was interrupted, as the record header does", () => {
    expect(formatRecordFilesLockedMessage({ level: "sent", heldBy: [interrupted], interruptedHolders: [interrupted] }))
      .toBe("This record is in a Removal whose submission was interrupted, so its files cannot change.");
    expect(RECORD_FILES_INTERRUPTED_MESSAGE).toBe("This record is in a Removal whose submission was interrupted, so its files cannot change.");
  });

  it("keeps the submitted line for a submitted, mixed or unknown lock", () => {
    expect(formatRecordFilesLockedMessage({ level: "sent", heldBy: [submitted] })).toBe(RECORD_FILES_LOCKED_MESSAGE);
    expect(formatRecordFilesLockedMessage({ level: "sent", heldBy: [submitted, interrupted], interruptedHolders: [interrupted] }))
      .toBe(RECORD_FILES_LOCKED_MESSAGE);
    expect(formatRecordFilesLockedMessage(undefined)).toBe(RECORD_FILES_LOCKED_MESSAGE);
  });
});
