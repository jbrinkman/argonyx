import { randomUUID } from "node:crypto";
import { sha256 } from "../hash.js";
import type { Db } from "../sqlite.js";
import type { StepRow } from "../types.js";

export interface Ctx {
  db: Db;
  now(): string;
  redact(text: string): string;
}

export const newId = (): string => randomUUID();

/** Stores redacted content addressed by the hash of the redacted text. Returns the hash. */
export function putPayload(ctx: Ctx, content: string, kind: string): string {
  const text = ctx.redact(content);
  const hash = sha256(text);
  ctx.db.run(
    "INSERT OR IGNORE INTO payloads (hash, content, size, kind) VALUES (:hash, :content, :size, :kind)",
    { hash, content: text, size: Buffer.byteLength(text, "utf8"), kind },
  );
  return hash;
}

export function putOptionalPayload(ctx: Ctx, content: string | undefined, kind: string) {
  return content === undefined ? null : putPayload(ctx, content, kind);
}

export function toText(value: unknown): string {
  return typeof value === "string" ? value : (JSON.stringify(value) ?? "null");
}

export function redactOpt(ctx: Ctx, text: string | undefined | null): string | null {
  return text === undefined || text === null ? null : ctx.redact(text);
}

/** Detail columns hold JSON text. */
export function jsonOpt(ctx: Ctx, value: unknown): string | null {
  return value === undefined ? null : ctx.redact(JSON.stringify(value));
}

export function requireStep(ctx: Ctx, stepId: string): StepRow {
  const step = ctx.db.get<StepRow>("SELECT * FROM steps WHERE step_id = :stepId", { stepId });
  if (!step) throw new Error(`unknown step ${stepId}`);
  return step;
}
