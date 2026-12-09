"use client";

import { StaleVersionError, staleDeleteMessage } from "@/lib/stale-version";

import { useState } from "react";
import {
  ArrowSquareOutIcon,
  FileIcon,
  TrashIcon,
} from "@phosphor-icons/react/dist/ssr";
import { ServerError } from "@/components/forms";
import { DeleteConfirmDialog } from "@/components/ui/delete-confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { formatFileSize } from "@/lib/format-utils";
import { documentKeys } from "@/hooks/document-query-keys";
import { useDeleteDocument, useDocumentsForEntity } from "@/hooks/use-documents";
import { useIsRecordCertificationLocked } from "@/hooks/use-record-certification-lock";
import { RecordFilesLockedNotice } from "@/components/record-locks/record-files-locked-notice";
import type { DocumentEntityType } from "@/schemas/documents";
import { InfoHint } from "@/components/ui/tooltip";
import { TRANSPORT_EVIDENCE_HINTS } from "./transport-evidence-hints";
import { isAcceptedDeliveryEvidenceDocument } from "@/lib/certification/delivery-evidence";
import { isAcceptedTransportEvidenceDocument } from "@/lib/certification/transport-evidence";
import {
  ClassifiedTransportEvidenceUploader,
  evidenceUploaderLabel,
} from "./classified-transport-evidence-uploader";

type TransportEvidenceEntityType = Extract<
  DocumentEntityType,
  "feedstock" | "delivery" | "transport_leg"
>;

const PANEL_HEADINGS: Record<TransportEvidenceEntityType, string> = {
  feedstock: "Transport evidence",
  transport_leg: "Transport evidence",
  delivery: "Delivery evidence",
};


const PANEL_EMPTY_TITLE: Record<TransportEvidenceEntityType, string> = {
  feedstock: "No transport evidence",
  transport_leg: "No transport evidence",
  delivery: "No delivery evidence",
};

function isAcceptedEvidenceDocument(
  entityType: TransportEvidenceEntityType,
  document: { uploadStatus: string; documentType: string },
): boolean {
  return entityType === "delivery"
    ? isAcceptedDeliveryEvidenceDocument(document)
    : isAcceptedTransportEvidenceDocument(document);
}

interface TransportEvidenceDocumentsProps {
  entityType: TransportEvidenceEntityType;
  entityId: string;
  readOnly?: boolean;
}

/**
 * Evidence upload + list for a stable lineage entity or a saved manual
 * transport leg. The document layer keeps the same evidence controls across
 * all three supported owners; deliveries add receipt and photo classifications.
 * Once the owner's lineage is submitted (a leg follows its parent), the files
 * stay downloadable and every change control is hidden.
 */
export function TransportEvidenceDocuments({
  entityType,
  entityId,
  readOnly: readOnlyProp = false,
}: TransportEvidenceDocumentsProps) {
  const toast = useToast();
  const locked = useIsRecordCertificationLocked(entityType, entityId, entityType === "feedstock" || entityType === "transport_leg" ? "transport" : undefined);
  const readOnly = readOnlyProp || locked;
  const { data: docs, isLoading, error } = useDocumentsForEntity(
    entityType,
    entityId,
  );
  const invalidateKey = documentKeys.forEntity(entityType, entityId);
  const deleteMutation = useDeleteDocument(invalidateKey, { entityType });

  const [deleting, setDeleting] = useState<{ id: string; version: number } | null>(null);
  const deletingId = deleting?.id ?? null;
  const setDeletingId = (id: string | null) => setDeleting(docs?.find((doc) => doc.id === id) ?? null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const handleDeleteConfirm = async () => {
    if (!deleting) return;
    setDeleteError(null);
    try {
      await deleteMutation.mutateAsync({ documentId: deleting.id, expectedVersion: deleting.version });
      toast.success("Document deleted");
      setDeletingId(null);
    } catch (err) {
      setDeleteError(
        err instanceof StaleVersionError ? staleDeleteMessage("Document") : err instanceof Error ? err.message : "Document was not deleted. Try again.",
      );
    }
  };

  const uploadedDocs = (docs ?? []).filter((doc) =>
    isAcceptedEvidenceDocument(entityType, doc),
  );

  return (
    <div className="flex flex-col gap-12">
      {locked && <RecordFilesLockedNotice lockKind={entityType === "transport_leg" ? undefined : entityType} lockId={entityId} />}
      {error && (
        <ServerError
          message={
            error instanceof Error ? error.message : "The documents could not be loaded. Refresh the page and try again."
          }
        />
      )}
      {uploadError && <ServerError message={uploadError} />}

      {isLoading ? (
        <p className="body-small text-[var(--color-text-tertiary)]">
          Loading documents…
        </p>
      ) : uploadedDocs.length > 0 ? (
        <ul className="flex flex-col gap-8">
          {uploadedDocs.map((doc) => (
            <li
              key={doc.id}
              className="flex items-center gap-8 border border-[var(--color-border-tertiary)] px-12 py-8"
            >
              <FileIcon
                size={16}
                weight="bold"
                className="shrink-0 text-[var(--color-text-tertiary)]"
              />
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="body-small truncate text-[var(--color-text-primary)]">
                  {doc.fileName}
                </span>
                <span className="body-caption text-[var(--color-text-tertiary)]">
                  {evidenceUploaderLabel(entityType, doc.documentType)}
                  {doc.fileSizeBytes == null ? null : ` · ${formatFileSize(doc.fileSizeBytes)}`}
                </span>
              </div>
              <a
                href={`/api/documents/${doc.id}`}
                target="_blank"
                rel="noopener noreferrer"
                className="shrink-0 p-4 text-[var(--color-text-tertiary)] hover:text-[var(--color-interaction)] transition-colors duration-300"
                aria-label={`Open ${doc.fileName}`}
              >
                <ArrowSquareOutIcon size={16} weight="bold" />
              </a>
              {!readOnly && (
                <Button
                  variant="destructive"
                  size="icon"
                  onClick={() => setDeletingId(doc.id)}
                  disabled={deleteMutation.isPending}
                  className="shrink-0"
                  aria-label={`Delete ${doc.fileName}`}
                >
                  <TrashIcon size={16} weight="bold" />
                </Button>
              )}
            </li>
          ))}
        </ul>
      ) : readOnly ? (
        <EmptyState
          icon={<FileIcon size={32} weight="bold" />}
          title={PANEL_EMPTY_TITLE[entityType]}
          description="No documents are attached."
          padding="sm"
        />
      ) : null}

      {!readOnly && (
        <ClassifiedTransportEvidenceUploader
          id={`transport-evidence-${entityId}`}
          entityType={entityType}
          entityId={entityId}
          onUploadError={(message) => setUploadError(message || null)}
        />
      )}

      {!readOnly && (
        <DeleteConfirmDialog
          isOpen={!!deletingId}
          title="Delete document"
          message="Are you sure you want to delete this document? The file will be removed from storage."
          onConfirm={handleDeleteConfirm}
          onCancel={() => {
            setDeletingId(null);
            setDeleteError(null);
          }}
          isPending={deleteMutation.isPending}
          errorMessage={deleteError ?? undefined}
        />
      )}
    </div>
  );
}

interface TransportEvidencePanelProps {
  entityType: TransportEvidenceEntityType;
  entityId: string;
  readOnly?: boolean;
  /** Omits repeated visible chrome when a parent section already supplies the heading. */
  embedded?: boolean;
}

/**
 * Composite evidence surface. Auto-derived transport stores documents on its
 * stable parent; manually managed transport stores them on the saved leg.
 */
export function TransportEvidencePanel({
  entityType,
  entityId,
  readOnly = false,
  embedded = false,
}: TransportEvidencePanelProps) {
  const heading = PANEL_HEADINGS[entityType];
  return (
    <section
      className={
        embedded
          ? "space-y-16"
          : "space-y-16 border-t border-[var(--color-border-tertiary)] pt-16"
      }
      aria-label={embedded ? heading : undefined}
    >
      {/* Embedded, the parent section title carries the heading and the hint,
          so no row of its own is left holding a lone icon. */}
      {!embedded && (
        <div className="flex items-center gap-6">
          <h3 className="body-lead font-medium text-[var(--color-text-primary)]">
            {heading}
          </h3>
          <InfoHint label={`About ${heading.toLowerCase()}`}>
            {TRANSPORT_EVIDENCE_HINTS[entityType]}
          </InfoHint>
        </div>
      )}
      <TransportEvidenceDocuments
        entityType={entityType}
        entityId={entityId}
        readOnly={readOnly}
      />
    </section>
  );
}
