import { redact } from "../db/redact.js";

export const PROVIDER_ERROR_KINDS = [
  "transient",
  "rate_limited",
  "unauthorized",
  "unavailable",
  "not_found",
  "invalid",
] as const;

export type ProviderErrorKind = (typeof PROVIDER_ERROR_KINDS)[number];

export interface ProviderErrorOptions {
  retryAfterMs?: number;
  cause?: unknown;
}

const MAX_CAUSE_DEPTH = 5;

/**
 * Returns a redacted copy of a cause. Only the name, message, stack, code, and a nested cause
 * survive; properties such as `cmd`, `stdout`, and `stderr` on an `execFile` error are dropped,
 * because they carry command lines and process output.
 */
function redactCause(cause: unknown, depth = 0): unknown {
  if (cause instanceof Error) {
    const copy = new Error(
      redact(cause.message),
      cause.cause === undefined || depth >= MAX_CAUSE_DEPTH
        ? undefined
        : { cause: redactCause(cause.cause, depth + 1) },
    );
    copy.name = cause.name;
    if (cause.stack !== undefined) copy.stack = redact(cause.stack);
    const code = (cause as { code?: unknown }).code;
    if (code !== undefined) Object.assign(copy, { code: redact(String(code)) });
    return copy;
  }
  return redact(typeof cause === "string" ? cause : String(cause));
}

/**
 * A provider I/O failure with a classified kind. `transient` and `rate_limited` are retried
 * by the caller; `unauthorized` and `unavailable` mark a project unavailable; `not_found` is for
 * operations on something that should exist; `invalid` is a bad argument.
 * Messages are passed through the shared redaction filter and must not carry full command lines.
 * `cause` is stored as a redacted copy, never the original error.
 */
export class ProviderError extends Error {
  readonly kind: ProviderErrorKind;
  readonly retryAfterMs?: number;

  constructor(kind: ProviderErrorKind, message: string, options: ProviderErrorOptions = {}) {
    super(
      redact(message),
      options.cause === undefined ? undefined : { cause: redactCause(options.cause) },
    );
    this.name = "ProviderError";
    this.kind = kind;
    if (options.retryAfterMs !== undefined) this.retryAfterMs = options.retryAfterMs;
  }
}

export function isProviderError(value: unknown): value is ProviderError {
  return value instanceof ProviderError;
}

export function isProviderErrorKind(value: unknown, kind: ProviderErrorKind): boolean {
  return isProviderError(value) && value.kind === kind;
}

/** True for kinds a caller retries with backoff. */
export function isRetryable(error: ProviderError): boolean {
  return error.kind === "transient" || error.kind === "rate_limited";
}
