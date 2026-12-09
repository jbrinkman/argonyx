import { existsSync } from "node:fs";
import { mkdir, readFile, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { contentHash } from "../definitions/hash.js";
import {
  type DefinitionFile,
  type DefinitionKind,
  type DefinitionSource,
  FsSource,
  KIND_DIRECTORY,
} from "../definitions/sources.js";
import { writeFileAtomic } from "../providers/file/atomic.js";
import {
  LIBRARY_LOCK_FILE,
  type LockEntry,
  parseLibraryLock,
  renderLibraryLock,
} from "./library-lock.js";
import { type DefinitionState, definitionKey, libraryStatus } from "./library-status.js";

export const DEFINITION_KINDS: readonly DefinitionKind[] = ["agent", "skill", "workflow"];
const MAIN_FILE: Record<DefinitionKind, string> = {
  agent: "agent.md",
  skill: "SKILL.md",
  workflow: "workflow.yaml",
};
export const BACKUP_DIR = ".backup";

export interface DefinitionReport {
  kind: DefinitionKind;
  name: string;
  state: DefinitionState;
  /** For a conflict: the files whose content differs from the built-in. */
  differing: string[];
}

interface Held {
  files: DefinitionFile[];
  hash: string;
}

export interface LibraryPlan {
  lock: LockEntry[];
  lockWarnings: string[];
  reports: DefinitionReport[];
  upstream: Map<string, Held>;
  local: Map<string, Held>;
}

export type LibraryPlanResult = { ok: true; plan: LibraryPlan } | { ok: false; errors: string[] };

const decode = (bytes: Uint8Array): string => Buffer.from(bytes).toString("utf8");
const encode = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, "utf8"));

async function readAll(source: DefinitionSource): Promise<Map<string, Held>> {
  const out = new Map<string, Held>();
  for (const kind of DEFINITION_KINDS) {
    for (const name of await source.list(kind)) {
      const files = await source.readDir(kind, name);
      out.set(definitionKey(kind, name), { files, hash: contentHash(files) });
    }
  }
  return out;
}

const FORK_PATTERN = /forked_from:\n {2}name: .*\n {2}layer: built_in\n {2}content_hash: .*\n/;

/** The built-in's files as written into the config folder: the main file gains `forked_from`. */
function asInstalled(
  kind: DefinitionKind,
  name: string,
  upstream: DefinitionFile[],
  hash: string,
): DefinitionFile[] {
  return upstream.map((file) => {
    if (file.path !== MAIN_FILE[kind]) return file;
    const text = decode(file.bytes);
    if (FORK_PATTERN.test(text)) return file;
    const block = `forked_from:\n  name: ${name}\n  layer: built_in\n  content_hash: ${hash}\n`;
    if (kind === "workflow") return { path: file.path, bytes: encode(block + text) };
    const newline = text.indexOf("\n");
    if (!text.startsWith("---") || newline < 0) return file;
    return {
      path: file.path,
      bytes: encode(text.slice(0, newline + 1) + block + text.slice(newline + 1)),
    };
  });
}

function differing(local: DefinitionFile[], upstream: DefinitionFile[]): string[] {
  const strip = (file: DefinitionFile): string => decode(file.bytes).replace(FORK_PATTERN, "");
  const l = new Map(local.map((f) => [f.path, strip(f)]));
  const u = new Map(upstream.map((f) => [f.path, strip(f)]));
  const paths = new Set([...l.keys(), ...u.keys()]);
  return [...paths].filter((p) => !p.startsWith("evals/") && l.get(p) !== u.get(p)).sort();
}

/**
 * Compares the config folder's copies with the built-in library. Reads the files, then decides
 * every state from hashes alone (`libraryStatus`). A built-in that is not in the lock but has a
 * local definition of the same name was made by the operator, so it is reported as a conflict:
 * copying over it would lose their work.
 */
export async function planLibrary(options: {
  configDir: string;
  builtIn: DefinitionSource;
}): Promise<LibraryPlanResult> {
  const lockText = await readFile(join(options.configDir, LIBRARY_LOCK_FILE), "utf8").catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    },
  );
  const parsed = parseLibraryLock(lockText);
  if (parsed.errors.length > 0) return { ok: false, errors: parsed.errors };
  const upstream = await readAll(options.builtIn);
  const local = await readAll(new FsSource(options.configDir));
  const states = libraryStatus({
    lock: parsed.lock,
    local: new Map([...local].map(([k, v]) => [k, v.hash])),
    upstream: new Map([...upstream].map(([k, v]) => [k, v.hash])),
  });
  const locked = new Set(parsed.lock.map((e) => definitionKey(e.kind, e.name)));
  const reports: DefinitionReport[] = states.map((s) => {
    const key = definitionKey(s.kind, s.name);
    const state = s.state === "new" && !locked.has(key) && local.has(key) ? "conflict" : s.state;
    const l = local.get(key);
    const u = upstream.get(key);
    return {
      ...s,
      state,
      differing: state === "conflict" && l && u ? differing(l.files, u.files) : [],
    };
  });
  return {
    ok: true,
    plan: { lock: parsed.lock, lockWarnings: parsed.warnings, reports, upstream, local },
  };
}

export type Action = "added" | "updated" | "restored" | "replaced" | "kept";

export interface AppliedAction {
  action: Action;
  kind: DefinitionKind;
  name: string;
}

/** Writes one definition from the built-in and returns its lock entry. */
async function install(
  configDir: string,
  kind: DefinitionKind,
  name: string,
  plan: LibraryPlan,
  version: string,
): Promise<LockEntry> {
  const key = definitionKey(kind, name);
  const up = plan.upstream.get(key);
  if (!up) throw new Error(`no built-in ${key}`);
  const files = asInstalled(kind, name, up.files, up.hash);
  const dir = join(configDir, KIND_DIRECTORY[kind], name);
  for (const file of files) {
    const target = join(dir, ...file.path.split("/"));
    // Hashes ignore evals/, so an edit to a copied eval cannot be told from a stale copy: keep it.
    if (file.path.startsWith("evals/") && existsSync(target)) continue;
    await mkdir(dirname(target), { recursive: true });
    await writeFileAtomic(target, decode(file.bytes));
  }
  // A file the built-in no longer ships goes, except the operator's own evals.
  const keep = new Set(files.map((f) => f.path));
  for (const old of plan.local.get(key)?.files ?? []) {
    if (!keep.has(old.path) && !old.path.startsWith("evals/")) {
      await rm(join(dir, ...old.path.split("/")), { force: true });
    }
  }
  return {
    kind,
    name,
    upstream_hash: up.hash,
    installed_hash: contentHash(files),
    argonyx_version: version,
  };
}

export type Resolution = "take-upstream" | "keep-mine";

export interface ApplyOptions {
  configDir: string;
  plan: LibraryPlan;
  version: string;
  now: () => Date;
  /** Limit the action to one definition. */
  only?: { kind: DefinitionKind; name: string };
  /** Resolve the conflict named in `only`; without it, only the safe states are applied. */
  resolution?: Resolution;
}

/**
 * Installs every `update available`, `new` and `missing` definition, or resolves the one conflict
 * named in `only`. A `modified`, `conflict` or `removed upstream` definition is otherwise never
 * touched. The lock is written last, atomically.
 */
export async function applyLibraryPlan(options: ApplyOptions): Promise<AppliedAction[]> {
  const { configDir, plan, only, resolution } = options;
  const entries = new Map(plan.lock.map((e) => [definitionKey(e.kind, e.name), e]));
  const done: AppliedAction[] = [];
  const stamp = options.now().toISOString().replace(/[:.]/g, "-");
  for (const report of plan.reports) {
    const { kind, name } = report;
    if (only && (only.kind !== kind || only.name !== name)) continue;
    const key = definitionKey(kind, name);
    if (resolution === undefined) {
      const action: Action | undefined =
        report.state === "new"
          ? "added"
          : report.state === "update available"
            ? "updated"
            : report.state === "missing"
              ? "restored"
              : undefined;
      if (action === undefined) continue;
      entries.set(key, await install(configDir, kind, name, plan, options.version));
      done.push({ action, kind, name });
    } else if (report.state === "conflict") {
      if (resolution === "take-upstream") {
        if (plan.local.has(key)) {
          const target = join(configDir, BACKUP_DIR, stamp, KIND_DIRECTORY[kind], name);
          await mkdir(dirname(target), { recursive: true });
          await rename(join(configDir, KIND_DIRECTORY[kind], name), target);
          plan.local.delete(key);
        }
        entries.set(key, await install(configDir, kind, name, plan, options.version));
        done.push({ action: "replaced", kind, name });
      } else {
        const up = plan.upstream.get(key);
        const mine = plan.local.get(key);
        if (!up || !mine) continue;
        const prior = entries.get(key);
        entries.set(key, {
          kind,
          name,
          upstream_hash: up.hash,
          // Keep the old installed hash: the copy stays "modified", so a later built-in change is
          // a conflict and never a safe update that overwrites the operator's edit. With no lock
          // entry there is no old hash, so use the hash the built-in would install: the operator's
          // differing copy is then just as "modified".
          installed_hash:
            prior?.installed_hash ?? contentHash(asInstalled(kind, name, up.files, up.hash)),
          argonyx_version: options.version,
        });
        done.push({ action: "kept", kind, name });
      }
    }
  }
  if (done.length > 0) {
    await mkdir(configDir, { recursive: true });
    await writeFileAtomic(
      join(configDir, LIBRARY_LOCK_FILE),
      renderLibraryLock([...entries.values()]),
    );
  }
  return done;
}
