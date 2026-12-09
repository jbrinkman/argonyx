import { parse, stringify } from "yaml";
import type { DefinitionKind } from "../definitions/sources.js";
import { checkShape, isRecord, type Shape, type ShapeReport } from "./shape.js";

export const LIBRARY_LOCK_FILE = "library.lock.yaml";

/** What `init` and `update` recorded for one copied definition (vibe-arg-18 D5). */
export interface LockEntry {
  kind: DefinitionKind;
  name: string;
  /** The built-in's `content_hash` when it was copied or last updated. */
  upstream_hash: string;
  /** The `content_hash` of the copy as written. */
  installed_hash: string;
  argonyx_version: string;
}

export interface ParsedLock {
  lock: LockEntry[];
  errors: string[];
  warnings: string[];
}

const KINDS: readonly string[] = ["agent", "skill", "workflow"];

const ENTRY_SHAPE: Shape = {
  t: "obj",
  keys: {
    kind: { t: "str" },
    name: { t: "str" },
    upstream_hash: { t: "str" },
    installed_hash: { t: "str" },
    argonyx_version: { t: "str" },
  },
};
const FILE_SHAPE: Shape = { t: "obj", keys: { definitions: { t: "list", item: ENTRY_SHAPE } } };

/** Parses `library.lock.yaml`. An absent file is an empty lock; unknown keys only warn. */
export function parseLibraryLock(text: string | undefined): ParsedLock {
  if (text === undefined) return { lock: [], errors: [], warnings: [] };
  let raw: unknown;
  try {
    raw = parse(text);
  } catch (error) {
    return {
      lock: [],
      errors: [`${LIBRARY_LOCK_FILE}: invalid YAML (${(error as Error).message.split("\n")[0]})`],
      warnings: [],
    };
  }
  if (raw === null || raw === undefined) return { lock: [], errors: [], warnings: [] };
  if (!isRecord(raw)) {
    return { lock: [], errors: [`${LIBRARY_LOCK_FILE}: must be a mapping`], warnings: [] };
  }
  const report: ShapeReport = { errors: [], warnings: [] };
  const checked = checkShape(raw, FILE_SHAPE, report);
  const lock: LockEntry[] = [];
  const listed = Array.isArray(checked.definitions) ? (checked.definitions as unknown[]) : [];
  for (const item of listed) {
    const e = item as Record<string, unknown>;
    const { kind, name, upstream_hash, installed_hash, argonyx_version } = e;
    if (
      typeof kind === "string" &&
      KINDS.includes(kind) &&
      typeof name === "string" &&
      typeof upstream_hash === "string" &&
      typeof installed_hash === "string"
    ) {
      lock.push({
        kind: kind as DefinitionKind,
        name,
        upstream_hash,
        installed_hash,
        argonyx_version: typeof argonyx_version === "string" ? argonyx_version : "",
      });
    } else {
      report.errors.push(`${LIBRARY_LOCK_FILE}: an entry is missing kind, name, or a hash`);
    }
  }
  return {
    lock: report.errors.length > 0 ? [] : lock,
    errors: report.errors.map((e) =>
      e.startsWith(LIBRARY_LOCK_FILE) ? e : `${LIBRARY_LOCK_FILE}: ${e.replace(/^settings: /, "")}`,
    ),
    warnings: report.warnings.map((w) => `${LIBRARY_LOCK_FILE}: ${w}`),
  };
}

const HEADER = "# Written by argonyx init and argonyx update. Not meant for editing.\n";

export function renderLibraryLock(lock: readonly LockEntry[]): string {
  const sorted = [...lock].sort((a, b) => (`${a.kind}/${a.name}` < `${b.kind}/${b.name}` ? -1 : 1));
  return `${HEADER}${stringify({ definitions: sorted })}`;
}
