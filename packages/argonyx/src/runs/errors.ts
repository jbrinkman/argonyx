import { redact } from "../db/redact.js";

/** An error's message with secrets masked, safe for logs, the store, and tracker comments. */
export function errorText(error: unknown): string {
  return redact(error instanceof Error ? error.message : String(error));
}
