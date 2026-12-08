import { createHash } from "node:crypto";
import type { Marker } from "../providers/types.js";
import { commentKey, markerKey } from "../runs/projection.js";

/**
 * The canonical action keys (spec 15 D8). The run manager and the workflow actions write the same
 * thing under the same key, so a write happens once however many times it is asked for.
 */
export { commentKey, markerKey };

export const PUSH_KEY = "push";
export const PR_KEY = "pr";

export const followUpKey = (planStepId: string, key: string): string =>
  `follow_up:${planStepId}:${key}`;

/** The first 12 hex characters of the sha-256 of `text`: the detail of a content-keyed comment. */
export function hash12(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex").slice(0, 12);
}

/** `comment:<kind>:<hash12>` for a comment whose identity is its text. */
export const contentCommentKey = (kind: string, text: string): string =>
  commentKey(kind, hash12(text));

export const markerKeyFor = (verb: "set" | "clear", marker: Marker, epoch = 0): string =>
  markerKey(verb, marker, epoch);
