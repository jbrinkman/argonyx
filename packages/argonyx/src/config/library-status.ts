import type { DefinitionKind } from "../definitions/sources.js";
import type { LockEntry } from "./library-lock.js";

export type DefinitionState =
  | "current"
  | "update available"
  | "modified"
  | "conflict"
  | "new"
  | "missing"
  | "removed upstream";

export interface StatusInput {
  lock: readonly LockEntry[];
  /** `content_hash` of each local copy, keyed `<kind>:<name>`. */
  local: ReadonlyMap<string, string>;
  /** `content_hash` of each built-in, keyed `<kind>:<name>`. */
  upstream: ReadonlyMap<string, string>;
}

export interface DefinitionStatus {
  kind: DefinitionKind;
  name: string;
  state: DefinitionState;
}

export const definitionKey = (kind: string, name: string): string => `${kind}:${name}`;

/**
 * The state of each definition (vibe-arg-18 D6) from the lock, the local copies' hashes and the
 * built-ins' hashes. L is the local hash, I the installed hash, U the built-in's current hash and
 * B the upstream hash recorded in the lock. Pure: it reads nothing.
 */
export function libraryStatus(input: StatusInput): DefinitionStatus[] {
  const locked = new Map(input.lock.map((e) => [definitionKey(e.kind, e.name), e]));
  const keys = new Set([...locked.keys(), ...input.upstream.keys()]);
  const out: DefinitionStatus[] = [];
  for (const key of [...keys].sort()) {
    const sep = key.indexOf(":");
    const kind = key.slice(0, sep) as DefinitionKind;
    const name = key.slice(sep + 1);
    const entry = locked.get(key);
    const upstream = input.upstream.get(key);
    const local = input.local.get(key);
    let state: DefinitionState;
    if (entry === undefined) state = "new";
    else if (upstream === undefined) state = "removed upstream";
    else if (local === undefined) state = "missing";
    else {
      const edited = local !== entry.installed_hash;
      const moved = upstream !== entry.upstream_hash;
      state = edited ? (moved ? "conflict" : "modified") : moved ? "update available" : "current";
    }
    out.push({ kind, name, state });
  }
  return out;
}
