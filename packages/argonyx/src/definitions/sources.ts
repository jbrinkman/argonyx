import { readdir, readFile } from "node:fs/promises";
import { join, posix } from "node:path";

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

/** Local files only. Never reads `~/.pi` or any other machine configuration (spec 04 D12). */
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
