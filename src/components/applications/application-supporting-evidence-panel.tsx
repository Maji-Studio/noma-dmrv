"use client";

import { StaleVersionError, staleDeleteMessage } from "@/lib/stale-version";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { FormField, FormFileUpload, ServerError } from "@/components/forms";
import { FailedDeferredAttachments } from "@/components/forms/failed-deferred-attachments";
import { DeleteConfirmDialog } from "@/components/ui/delete-confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { applicationKeys } from "@/hooks/applications-query-keys";
import type { UseDeferredAttachmentsResult } from "@/hooks/use-deferred-attachments";
import { documentKeys } from "@/hooks/document-query-keys";
import { useDeleteDocument, useDocumentsForEntity } from "@/hooks/use-documents";
import { useIsRecordCertificationLocked } from "@/hooks/use-record-certification-lock";
import {
  APPLICATION_VISUAL_EVIDENCE_DOCUMENT_TYPE,
  isApplicationEvidenceDocumentReady,
  isApplicationIsometricSourceDocumentType,
} from "@/lib/certification/application-evidence";
import { RecordFilesLockedNotice } from "@/components/record-locks/record-files-locked-notice";
import type { DocumentEntityType } from "@/schemas/documents";
import { ApplicationEvidenceDocumentList } from "./application-evidence-document-list";
import {
  APPLICATION_SUPPORTING_EVIDENCE_FALLBACK_DOCUMENT_TYPE,
  resolveSupportingEvidenceDocumentType,
} from "./application-supporting-evidence";

const ENTITY_TYPE = "application" satisfies DocumentEntityType;
/** The consequence of saving straight away stays visible as the cue. */
const UPLOAD_CUE = "Uploads are saved immediately. Closing does not discard them.";
const SUPPORTING_EVIDENCE_ACCEPT = "image/*,application/pdf,.pdf";

interface ApplicationSupportingEvidencePanelProps {
  applicationId?: string;
  disabled?: boolean;
  deferredAttachments?: UseDeferredAttachmentsResult;
  readOnly?: boolean;
}

export function ApplicationSupportingEvidencePanel({
  applicationId,
  disabled = false,
  deferredAttachments,
  readOnly: readOnlyProp = false,
}: ApplicationSupportingEvidencePanelProps) {
  const toast = useToast();
  const queryClient = useQueryClient();
  // A submitted lineage freezes the files: download stays, changes are hidden.
  const locked = useIsRecordCertificationLocked(ENTITY_TYPE, applicationId);
  const readOnly = readOnlyProp || locked;
  const [deleting, setDeleting] = useState<{ id: string; version: number } | null>(null);
  const deleteId = deleting?.id ?? null;
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const setDeleteId = (id: string | null) => {
    setDeleteError(null);
    setDeleting(docs?.find((doc) => doc.id === id) ?? null);
  };
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const { data: docs, isLoading, error } = useDocumentsForEntity(
    ENTITY_TYPE,
    applicationId,
    { enabled: !!applicationId },
  );
  const invalidateKey = applicationId
    ? documentKeys.forEntity(ENTITY_TYPE, applicationId)
    : undefined;
  const deleteMutation = useDeleteDocument(invalidateKey, {
    entityType: ENTITY_TYPE,
  });
  const supportingDocs = (docs ?? [])
    .filter(isApplicationEvidenceDocumentReady)
    .filter(
      (doc) =>
        doc.documentType === "gis_boundary" ||
        isApplicationIsometricSourceDocumentType(doc.documentType),
    );

  const invalidateApplicationLists = () => {
    queryClient.invalidateQueries({ queryKey: applicationKeys.lists() });
  };

  const handleDelete = async () => {
    if (!deleting) return;
    setDeleteError(null);
    try {
      await deleteMutation.mutateAsync({ documentId: deleting.id, expectedVersion: deleting.version });
      invalidateApplicationLists();
      toast.success("Supporting evidence deleted");
      setDeleteId(null);
    } catch (err) {
      setDeleteError(
        err instanceof StaleVersionError ? staleDeleteMessage("Supporting evidence") : err instanceof Error
          ? err.message
          : "The supporting evidence was not deleted. Try again.",
      );
    }
  };

  const uploadId = applicationId
    ? `application-${applicationId}-supporting-evidence-upload`
    : "application-create-supporting-evidence-upload";

  const upload = applicationId ? (
    <FormFileUpload
      id={uploadId}
      accept={SUPPORTING_EVIDENCE_ACCEPT}
      disabled={disabled}
      entityType={ENTITY_TYPE}
      entityId={applicationId}
      resolveDocumentType={resolveSupportingEvidenceDocumentType}
      onUploaded={() => {
        setErrorMessage(null);
        invalidateApplicationLists();
      }}
      onUploadError={(uploadError) => setErrorMessage(uploadError)}
    />
  ) : (
    <FormFileUpload
      id={uploadId}
      accept={SUPPORTING_EVIDENCE_ACCEPT}
      disabled={disabled}
      deferred
      deferredFiles={(deferredAttachments?.attachments ?? []).filter(
        (attachment) =>
          attachment.documentType ===
            APPLICATION_SUPPORTING_EVIDENCE_FALLBACK_DOCUMENT_TYPE ||
          attachment.documentType ===
            APPLICATION_VISUAL_EVIDENCE_DOCUMENT_TYPE,
      )}
      onDeferredAdd={(files) => {
        for (const file of files) {
          deferredAttachments?.add(
            [file],
            resolveSupportingEvidenceDocumentType(file),
          );
        }
      }}
      onDeferredRemove={(key) => deferredAttachments?.remove(key)}
    />
  );

  return (
    <div className="flex flex-col gap-16">
      {locked && <RecordFilesLockedNotice lockKind="application" lockId={applicationId} />}
      {(error || errorMessage) && (
        <ServerError
          message={
            errorMessage ??
            (error instanceof Error
              ? error.message
              : "The supporting evidence could not be loaded. Refresh the page and try again.")
          }
        />
      )}

      {isLoading && applicationId ? (
        <p className="body-small text-[var(--color-text-secondary)]">
          Loading supporting evidence...
        </p>
      ) : supportingDocs.length > 0 || readOnly ? (
        <ApplicationEvidenceDocumentList
          docs={supportingDocs}
          emptyMessage="No supporting evidence attached yet."
          disabled={disabled}
          deleteMutationPending={deleteMutation.isPending}
          onDelete={readOnly ? undefined : setDeleteId}
        />
      ) : null}

      {!readOnly && (
        <FormField
          id={uploadId}
          label="Images and PDFs"
          cue={applicationId ? UPLOAD_CUE : undefined}
        >
          {upload}
        </FormField>
      )}

      {!readOnlyProp && applicationId && deferredAttachments && (
        <FailedDeferredAttachments
          attachments={deferredAttachments.attachments}
          onRetry={async (key) => {
            const result = await deferredAttachments.retry(
              ENTITY_TYPE,
              [applicationId],
              key,
            );
            if (result.uploaded.length > 0) invalidateApplicationLists();
          }}
          onRemove={deferredAttachments.remove}
          disabled={disabled}
          retryable={!locked}
        />
      )}

      {!readOnly && (
        <DeleteConfirmDialog
          isOpen={!!deleteId}
          title="Delete supporting evidence"
          message="Are you sure you want to delete this supporting file?"
          onConfirm={handleDelete}
          onCancel={() => {
            setDeleteId(null);
          }}
          isPending={deleteMutation.isPending}
          errorMessage={deleteError ?? undefined}
        />
      )}
    </div>
  );
}
