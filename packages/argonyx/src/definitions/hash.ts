import { createHash } from "node:crypto";
import { type DefinitionFile, normalizeLineEndings } from "./sources.js";

/**
 * The two definition hashes (spec 04 D5).
 *
 * `content_hash` is audit identity: one definition's own files, `evals/` excluded.
 * `status_hash` is change detection: `content_hash`, the eval rubric and cases, and the
 * `status_hash` of every referenced definition. Iteration logs and results are never hashed.
 */

const EVALS = "evals/";
const RUBRIC = "evals/rubric.md";
const CASES = "evals/cases/";

export interface HashReference {
  kind: "skill" | "agent";
  name: string;
  statusHash: string;
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function feedFiles(hash: ReturnType<typeof createHash>, files: DefinitionFile[]): void {
  for (const file of [...files].sort((a, b) => compare(a.path, b.path))) {
    hash.update(file.path, "utf8");
    hash.update("\0");
    hash.update(normalizeLineEndings(file.bytes));
    hash.update("\0");
  }
}

/** sha-256 of `<relative path>\0<LF-normalized bytes>\0` per file in sorted path order, excluding `evals/`. */
export function contentHash(files: DefinitionFile[]): string {
  const hash = createHash("sha256");
  feedFiles(
    hash,
    files.filter((file) => !file.path.startsWith(EVALS)),
  );
  return hash.digest("hex");
}

export function isStatusEvalFile(path: string): boolean {
  return path === RUBRIC || path.startsWith(CASES);
}

/**
 * sha-256 over `content_hash`, then the sorted eval rubric and case files, then the referenced
 * definitions as `<kind>:<name>\0<status_hash>\0` sorted by kind and name.
 */
export function statusHash(input: {
  contentHash: string;
  files: DefinitionFile[];
  references: HashReference[];
}): string {
  const hash = createHash("sha256");
  hash.update(input.contentHash, "utf8");
  hash.update("\0");
  feedFiles(
    hash,
    input.files.filter((file) => isStatusEvalFile(file.path)),
  );
  const refs = [...input.references].sort((a, b) =>
    compare(`${a.kind}:${a.name}`, `${b.kind}:${b.name}`),
  );
  for (const ref of refs) {
    hash.update(`${ref.kind}:${ref.name}\0${ref.statusHash}\0`, "utf8");
  }
  return hash.digest("hex");
}

/** sha-256 over the sorted files of a whole library (the built-in library hash). */
export function librarySetHash(files: DefinitionFile[]): string {
  const hash = createHash("sha256");
  feedFiles(hash, files);
  return hash.digest("hex");
}
