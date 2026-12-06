import { redact } from "../db/redact.js";

export const OUTPUT_TAIL_CHARS = 4000;

/** The last `max` characters of `text`, redacted. Redaction runs first so a cut cannot split a secret. */
export function redactedTail(text: string, max = OUTPUT_TAIL_CHARS): string {
  const safe = redact(text);
  return safe.length > max ? safe.slice(safe.length - max) : safe;
}
