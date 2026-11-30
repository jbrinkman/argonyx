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

/**
 * A provider I/O failure with a classified kind. `transient` and `rate_limited` are retried
 * by the caller; `unauthorized` and `unavailable` mark a project unavailable; `not_found` is for
 * operations on something that should exist; `invalid` is a bad argument.
 * Messages are passed through the shared redaction filter and must not carry full command lines.
 */
export class ProviderError extends Error {
  readonly kind: ProviderErrorKind;
  readonly retryAfterMs?: number;

  constructor(kind: ProviderErrorKind, message: string, options: ProviderErrorOptions = {}) {
    super(redact(message), options.cause === undefined ? undefined : { cause: options.cause });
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
