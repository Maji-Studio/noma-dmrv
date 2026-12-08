"use client";

import { StaleVersionError, staleDeleteMessage } from "@/lib/stale-version";

import { useState } from "react";
import {
  FileIcon,
  TrashIcon,
  ArrowSquareOutIcon,
} from "@phosphor-icons/react/dist/ssr";
import { ServerError } from "@/components/forms";
import { FormFileUpload } from "@/components/forms/form-file-upload";
import { FailedDeferredAttachments } from "@/components/forms/failed-deferred-attachments";
import { DeleteConfirmDialog } from "@/components/ui/delete-confirm-dialog";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { formatFileSize } from "@/lib/format-utils";
import { documentKeys } from "@/hooks/document-query-keys";
import { useDeleteDocument, useDocumentsForEntity } from "@/hooks/use-documents";
import { useIsRecordCertificationLocked } from "@/hooks/use-record-certification-lock";
import { RecordFilesLockedNotice } from "@/components/record-locks/record-files-locked-notice";
import type { DocumentEntityType, DocumentType } from "@/schemas/documents";
import { isProductionReadingsCsvFormat } from "@/schemas/documents";
import type { UseDeferredAttachmentsResult } from "@/hooks/use-deferred-attachments";

interface ProductionReadingsDocumentsProps {
  productionRunId?: string;
  /** View mode hides the upload control and delete actions; so does a submitted lineage. */
  readOnly?: boolean;
  deferredAttachments?: UseDeferredAttachmentsResult;
  disabled?: boolean;
}

const READINGS_DOC_TYPE = "sensor_data" satisfies DocumentType;
const ENTITY_TYPE = "production_run" satisfies DocumentEntityType;
const READINGS_ACCEPT = ".csv";
const READINGS_MAX_MB = 25;

export function isUploadedReadingsDocument(document: {
  documentType: string;
  uploadStatus: string;
  fileName: string;
  mimeType: string | null;
}): boolean {
  return (
    document.documentType === READINGS_DOC_TYPE &&
    document.uploadStatus === "uploaded" &&
    isProductionReadingsCsvFormat({
      fileName: document.fileName,
      contentType: document.mimeType,
    })
  );
}

/**
 * Readings-file upload + file list for a production run. CSVs are persisted
 * unchanged as `sensor_data` documents through the normal presigned storage
 * flow (local-fs in dev, S3-compatible when configured). This operator surface
 * does not inspect the file contents or import row-level readings.
 */
export function ProductionReadingsDocuments({
  productionRunId,
  readOnly: readOnlyProp = false,
  deferredAttachments,
  disabled = false,
}: ProductionReadingsDocumentsProps) {
  const toast = useToast();
  const locked = useIsRecordCertificationLocked(ENTITY_TYPE, productionRunId);
  const readOnly = readOnlyProp || locked;
  const { data: docs, isLoading, error } = useDocumentsForEntity(
    ENTITY_TYPE,
    productionRunId,
  );
  const invalidateKey = productionRunId
    ? documentKeys.forEntity(ENTITY_TYPE, productionRunId)
    : undefined;
  const deleteMutation = useDeleteDocument(
    invalidateKey,
    productionRunId
      ? { entityType: ENTITY_TYPE, entityId: productionRunId }
      : undefined,
  );

  const [deleting, setDeleting] = useState<{ id: string; version: number } | null>(null);
  const deletingId = deleting?.id ?? null;
  const setDeletingId = (id: string | null) => setDeleting(docs?.find((doc) => doc.id === id) ?? null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const handleDeferredRetry = async (key?: string) => {
    if (!deferredAttachments || !productionRunId) return;
    await deferredAttachments.retry(
      ENTITY_TYPE,
      [productionRunId],
      key,
    );
  };

  const handleDeleteConfirm = async () => {
    if (!deleting) return;
    setDeleteError(null);
    try {
      await deleteMutation.mutateAsync({ documentId: deleting.id, expectedVersion: deleting.version });
      toast.success("Readings file deleted");
      setDeletingId(null);
    } catch (err) {
      setDeleteError(
        err instanceof StaleVersionError ? staleDeleteMessage("File") : err instanceof Error ? err.message : "File was not deleted. Try again.",
      );
    }
  };

  const uploadedDocs = (docs ?? []).filter(isUploadedReadingsDocument);

  if (!productionRunId) {
    return (
      <FormFileUpload
        id="production-run-deferred-readings-upload"
        accept={READINGS_ACCEPT}
        multiple={false}
        maxSizeMb={READINGS_MAX_MB}
        helperText={`The file must be a CSV, up to ${READINGS_MAX_MB} MB.`}
        disabled={disabled}
        deferred
        deferredFiles={deferredAttachments?.attachments ?? []}
        onDeferredAdd={(files) =>
          deferredAttachments?.add(files, READINGS_DOC_TYPE)
        }
        onDeferredRemove={(key) => deferredAttachments?.remove(key)}
      />
    );
  }

  return (
    <section className="flex flex-col gap-12">
      {deferredAttachments && (
        <FailedDeferredAttachments
          attachments={deferredAttachments.attachments}
          onRetry={handleDeferredRetry}
          onRemove={deferredAttachments.remove}
          disabled={disabled}
          retryable={!locked}
        />
      )}
      {locked && <RecordFilesLockedNotice lockKind="productionRun" lockId={productionRunId} />}
      <header className="flex items-center justify-between">
        <span className="body-caption text-[var(--color-text-tertiary)]">
          {uploadedDocs.length} {uploadedDocs.length === 1 ? "file" : "files"}
        </span>
      </header>

      {error && (
        <ServerError
          message={
            error instanceof Error ? error.message : "The files could not be loaded. Refresh the page and try again."
          }
        />
      )}
      {uploadError && <ServerError message={uploadError} />}

      {isLoading ? (
        <p className="body-small text-[var(--color-text-secondary)]">
          Loading files…
        </p>
      ) : uploadedDocs.length === 0 ? (
        <p className="body-small text-[var(--color-text-secondary)]">
          No readings files uploaded yet.
        </p>
      ) : (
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
                  {doc.fileSizeBytes == null ? "Readings CSV" : `Readings CSV · ${formatFileSize(doc.fileSizeBytes)}`}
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
                  disabled={disabled || deleteMutation.isPending}
                  className="shrink-0"
                  aria-label={`Delete ${doc.fileName}`}
                >
                  <TrashIcon size={16} weight="bold" />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}

      {!readOnly && (
        <FormFileUpload
          id={`production-run-${productionRunId}-readings-upload`}
          accept={READINGS_ACCEPT}
          multiple={false}
          maxSizeMb={READINGS_MAX_MB}
          helperText={`The file must be a CSV, up to ${READINGS_MAX_MB} MB.`}
          disabled={disabled}
          entityType={ENTITY_TYPE}
          entityId={productionRunId}
          documentType={READINGS_DOC_TYPE}
          onUploaded={() => setUploadError(null)}
          onUploadError={(err) => setUploadError(err)}
        />
      )}

      {!readOnly && (
        <DeleteConfirmDialog
          isOpen={!!deletingId}
          title="Delete readings file"
          message="Are you sure you want to delete this readings file? The file will be removed from storage."
          onConfirm={handleDeleteConfirm}
          onCancel={() => {
            setDeletingId(null);
            setDeleteError(null);
          }}
          isPending={deleteMutation.isPending}
          errorMessage={deleteError ?? undefined}
        />
      )}
    </section>
  );
}
