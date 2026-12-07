import { sanitizeErrorMessage } from "@/lib/log";
import { ISOMETRIC_REQUEST_TIMEOUT_MESSAGE, IsometricApiError } from "./client";

const MAX_ERROR_TEXT_LENGTH = 500;
const MAX_SUMMARY_LENGTH = 240;
const MAX_ARRAY_ITEMS = 20;
const MAX_DEPTH = 6;
const REDACTED = "[REDACTED]";
const LOGGABLE_ERROR_NAMES = new Set(["Error", "TypeError", "IsometricApiError"]);

export function loggableErrorName(error: unknown): string {
  return error instanceof Error && LOGGABLE_ERROR_NAMES.has(error.name) ? error.name : "UnknownError";
}

/**
 * Exact provider absence evidence; transport and unrelated request errors
 * propagate. Pass `kind: null` for resources whose absence is a plain 404:
 * the sandbox returned `404 {"detail":"Not Found"}` for a missing Biochar
 * Application and Storage Location on 2026-09-29.
 */
export function isMissingIsometricResource(
  error: unknown,
  kind: "ProductionBatch" | "MeasurementSample" | "Source" | null,
  id: string,
): boolean {
  if (!(error instanceof IsometricApiError) || error.code === "network") return false;
  if (error.status === 404) return true;
  return error.status === 400 && kind !== null &&
    error.body !== null && typeof error.body === "object" &&
    "detail" in error.body &&
    error.body.detail === `Could not find '${kind}' with IDs '${id}'`;
}

const REDACT_KEYS = new Set([
  "accesstoken",
  "authorization",
  "clientsecret",
  "email",
  "name",
  "password",
  "secret",
  "token",
  "xclientsecret",
]);

function isRedactedKey(key: string): boolean {
  return REDACT_KEYS.has(key.toLowerCase().replace(/[-_\s]/g, ""));
}

function truncate(value: string, maxLength: number): string {
  return value.length > maxLength ? `${value.slice(0, maxLength)}...` : value;
}

export function sanitizeIsometricErrorBody(
  body: unknown,
  depth = 0,
): unknown {
  if (body == null) return body;
  if (typeof body === "string") {
    return truncate(sanitizeErrorMessage(body, MAX_ERROR_TEXT_LENGTH), MAX_ERROR_TEXT_LENGTH);
  }
  if (typeof body !== "object") return body;
  if (depth >= MAX_DEPTH) return "[MaxDepth]";

  if (Array.isArray(body)) {
    return body
      .slice(0, MAX_ARRAY_ITEMS)
      .map((item) => sanitizeIsometricErrorBody(item, depth + 1));
  }

  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body as Record<string, unknown>)) {
    out[key] = isRedactedKey(key)
      ? REDACTED
      : sanitizeIsometricErrorBody(value, depth + 1);
  }
  return out;
}

function bodyReason(body: unknown): string | null {
  const sanitized = sanitizeIsometricErrorBody(body);
  if (typeof sanitized === "string") return sanitized;
  if (!sanitized || typeof sanitized !== "object") return null;

  const record = sanitized as Record<string, unknown>;
  for (const key of ["message", "detail", "error", "reason"]) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value;
    if (key === "detail" && Array.isArray(value)) {
      for (const item of value) {
        if (!item || typeof item !== "object" || Array.isArray(item)) continue;
        const detail = item as Record<string, unknown>;
        if (typeof detail.msg !== "string") continue;
        const loc = Array.isArray(detail.loc) ? detail.loc : [];
        const path = ["body", "query", "path"].includes(loc[0]) ? loc.slice(1) : loc;
        const field = path.filter(segment => typeof segment === "string" || typeof segment === "number").join(".");
        return field ? `${field}: ${detail.msg}` : detail.msg;
      }
    }
  }

  const errors = record.errors;
  if (Array.isArray(errors) && errors.length > 0) {
    const first = errors[0];
    if (typeof first === "string") return first;
    if (first && typeof first === "object") {
      for (const key of ["message", "detail", "error", "reason"]) {
        const value = (first as Record<string, unknown>)[key];
        if (typeof value === "string" && value.trim()) return value;
      }
    }
  }

  return null;
}

export function describeIsometricApiError(
  error: IsometricApiError,
  fallback = "The provider rejected the request.",
): string {
  const reason = bodyReason(error.body);
  if (reason) {
    return truncate(
      `Provider rejected the request${error.status ? ` (${error.status})` : ""}: ${reason}`,
      MAX_SUMMARY_LENGTH,
    );
  }
  if (error.status) {
    return `Provider rejected the request (${error.status}).`;
  }
  return fallback;
}

/**
 * Whether Isometric never answered: a network failure, a read that timed out,
 * or the client's own request deadline, on the error or anything in its cause
 * chain. The registry may or may not have acted.
 */
export function isNoAnswerError(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    if (current instanceof IsometricApiError && (current.code === "network" || current.readFailureReason === "timeout")) {
      return true;
    }
    if (current instanceof Error && current.message.includes(ISOMETRIC_REQUEST_TIMEOUT_MESSAGE)) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}
