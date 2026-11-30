import { type Ctx, putPayload } from "./shared.js";

export function payloadsRepo(ctx: Ctx) {
  return {
    /** Redacts, hashes the redacted text, stores once. Returns the hash. */
    putPayload: (content: string, kind: string): string => putPayload(ctx, content, kind),

    getPayload(hash: string): string | undefined {
      return ctx.db.get<{ content: string }>("SELECT content FROM payloads WHERE hash = :hash", {
        hash,
      })?.content;
    },
  };
}
