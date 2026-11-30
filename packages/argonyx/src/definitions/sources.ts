import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { join, posix } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export type DefinitionKind = "agent" | "skill" | "workflow";

/** The directory each kind lives in, and the file that marks a definition directory. */
export const KIND_DIRECTORY: Record<DefinitionKind, string> = {
  agent: "agents",
  skill: "skills",
  workflow: "workflows",
};

export interface DefinitionFile {
  /** Relative to the definition directory, with forward slashes (`agent.md`, `evals/rubric.md`). */
  path: string;
  /** Line endings normalized to LF at read time. */
  bytes: Uint8Array;
}

/** Local files and git objects only. Never reads `~/.pi` or any other machine configuration (spec 04 D12). */
export interface DefinitionSource {
  /** Definition names of a kind, sorted. */
  list(kind: DefinitionKind): Promise<string[]>;
  /** The files of one definition directory, sorted by path. */
  readDir(kind: DefinitionKind, name: string): Promise<DefinitionFile[]>;
  /** A file at the source root, such as `library.yaml`; undefined when absent. */
  readRootFile(path: string): Promise<Uint8Array | undefined>;
  /** Every file under the source root, sorted by path (used for the built-in library hash). */
  allFiles(): Promise<DefinitionFile[]>;
  /** A human-readable location for a path under the source root, for provenance and problem reports. */
  locator(path: string): string;
  /** Present for a git-backed source: the commit the reads come from. */
  commitSha?(): Promise<string>;
}

const CR = 0x0d;
const LF = 0x0a;

/** CRLF to LF. A file with a NUL byte is binary and left untouched. */
export function normalizeLineEndings(bytes: Uint8Array): Uint8Array {
  if (bytes.includes(0)) return bytes;
  if (!bytes.includes(CR)) return bytes;
  const out = new Uint8Array(bytes.length);
  let length = 0;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === CR && bytes[i + 1] === LF) continue;
    out[length++] = bytes[i] as number;
  }
  return out.slice(0, length);
}

function byPath(a: DefinitionFile, b: DefinitionFile): number {
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
}

export class FsSource implements DefinitionSource {
  readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  locator(path: string): string {
    return join(this.root, path);
  }

  async list(kind: DefinitionKind): Promise<string[]> {
    try {
      const entries = await readdir(join(this.root, KIND_DIRECTORY[kind]), { withFileTypes: true });
      return entries
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort();
    } catch (error) {
      if (isMissing(error)) return [];
      throw error;
    }
  }

  async readDir(kind: DefinitionKind, name: string): Promise<DefinitionFile[]> {
    return this.filesUnder(posix.join(KIND_DIRECTORY[kind], name));
  }

  async readRootFile(path: string): Promise<Uint8Array | undefined> {
    try {
      return normalizeLineEndings(await readFile(join(this.root, path)));
    } catch (error) {
      if (isMissing(error)) return undefined;
      throw error;
    }
  }

  async allFiles(): Promise<DefinitionFile[]> {
    return this.filesUnder("");
  }

  private async filesUnder(relDir: string): Promise<DefinitionFile[]> {
    const files: DefinitionFile[] = [];
    const walk = async (dir: string): Promise<void> => {
      let entries: import("node:fs").Dirent[];
      try {
        entries = await readdir(join(this.root, dir), { withFileTypes: true });
      } catch (error) {
        if (isMissing(error)) return;
        throw error;
      }
      for (const entry of entries) {
        const rel = dir === "" ? entry.name : posix.join(dir, entry.name);
        if (entry.isDirectory()) await walk(rel);
        else if (entry.isFile()) {
          const bytes = normalizeLineEndings(await readFile(join(this.root, rel)));
          files.push({ path: relDir === "" ? rel : posix.relative(relDir, rel), bytes });
        }
      }
    };
    await walk(relDir);
    return files.sort(byPath);
  }
}

export interface GitRefSourceOptions {
  repoPath: string;
  ref: string;
  /** A directory inside the repository that holds `agents/`, `skills/`, `workflows/`. Default: the root. */
  subdir?: string;
}

/** Reads committed content at a ref through `git`, never the working tree. `execFile` only, no shell. */
export class GitRefSource implements DefinitionSource {
  private readonly repoPath: string;
  private readonly ref: string;
  private readonly subdir: string;
  private sha: Promise<string> | undefined;

  constructor(options: GitRefSourceOptions) {
    this.repoPath = options.repoPath;
    this.ref = options.ref;
    this.subdir = options.subdir ?? "";
  }

  commitSha(): Promise<string> {
    this.sha ??= this.git([
      "rev-parse",
      "--verify",
      "--end-of-options",
      `${this.ref}^{commit}`,
    ]).then((out) => out.toString("utf8").trim());
    return this.sha;
  }

  locator(path: string): string {
    return `${this.repoPath}@${this.ref}:${this.path(path)}`;
  }

  async list(kind: DefinitionKind): Promise<string[]> {
    const prefix = this.path(KIND_DIRECTORY[kind]);
    const paths = await this.lsTree(prefix);
    const names = new Set<string>();
    for (const path of paths) {
      const rest = path.slice(prefix.length + 1);
      const slash = rest.indexOf("/");
      if (slash > 0) names.add(rest.slice(0, slash));
    }
    return [...names].sort();
  }

  async readDir(kind: DefinitionKind, name: string): Promise<DefinitionFile[]> {
    const dir = this.path(posix.join(KIND_DIRECTORY[kind], name));
    return this.readFiles(dir);
  }

  async readRootFile(path: string): Promise<Uint8Array | undefined> {
    const full = this.path(path);
    const paths = await this.lsTree(full);
    if (!paths.includes(full)) return undefined;
    return normalizeLineEndings(await this.show(full));
  }

  async allFiles(): Promise<DefinitionFile[]> {
    return this.readFiles(this.subdir);
  }

  private path(rel: string): string {
    return this.subdir === "" ? rel : posix.join(this.subdir, rel);
  }

  private async readFiles(dir: string): Promise<DefinitionFile[]> {
    const paths = await this.lsTree(dir);
    const files: DefinitionFile[] = [];
    for (const path of paths) {
      const rel = dir === "" ? path : path.slice(dir.length + 1);
      files.push({ path: rel, bytes: normalizeLineEndings(await this.show(path)) });
    }
    return files.sort(byPath);
  }

  /** Blob paths under a directory (or the exact file) at the resolved commit. */
  private async lsTree(path: string): Promise<string[]> {
    const sha = await this.commitSha();
    const args = ["ls-tree", "-r", "-z", "--name-only", sha];
    if (path !== "") args.push("--", path);
    const out = (await this.git(args)).toString("utf8");
    const paths = out.split("\0").filter((p) => p !== "");
    return path === "" ? paths : paths.filter((p) => p === path || p.startsWith(`${path}/`));
  }

  private async show(path: string): Promise<Buffer> {
    return this.git(["show", `${await this.commitSha()}:${path}`]);
  }

  private async git(args: string[]): Promise<Buffer> {
    const { stdout } = await execFileAsync("git", args, {
      cwd: this.repoPath,
      encoding: "buffer",
      maxBuffer: 64 * 1024 * 1024,
    });
    return stdout;
  }
}
