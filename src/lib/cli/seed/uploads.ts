import { confirmUpload, requestUpload } from "@/fn/documents";
import type { RequestUploadResult } from "@/lib/documents/presign-requested-upload";
import { getStorageProvider } from "@/lib/storage";
import { confirmUploadSchema, requestUploadSchema, type DocumentEntityType, type DocumentType } from "@/schemas/documents";
import type { ActionResult } from "@/types/actions";
import { SeedError, unwrap } from "./actions";

export async function uploadSeedFile(
  label: string,
  body: Buffer,
  contentType: string,
  request: Promise<ActionResult<RequestUploadResult>>,
) {
  const upload = await unwrap(`request ${label} upload`, request);
  const provider = getStorageProvider();
  if (provider.name === "local-fs") {
    // Keep both document actions in the CLI, where the Next upload route may be offline.
    await provider.putObject(upload.storageKey, body, contentType);
  } else {
    const response = await fetch(upload.uploadUrl, {
      method: "PUT", headers: upload.headers, body: new Uint8Array(body), redirect: "error",
    });
    if (!response.ok) throw new SeedError(`upload ${label}: HTTP ${response.status}`);
  }
  await unwrap(`confirm ${label} upload`, confirmUpload(confirmUploadSchema.parse({ documentId: upload.documentId })));
  return upload.documentId;
}

export function uploadSeedDocument(input: {
  label: string; body: Buffer; contentType: string; fileName: string;
  entityType: DocumentEntityType; entityId: string; documentType: DocumentType;
}) {
  const { label, body, ...metadata } = input;
  return uploadSeedFile(label, body, metadata.contentType, requestUpload(requestUploadSchema.parse({
    ...metadata, sizeBytes: body.byteLength,
  })));
}
