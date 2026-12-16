import { link, mkdir, readdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Logger } from "../../logger.js";
import { withAiPrefix } from "../comment-prefix.js";
import { isProviderError, ProviderError } from "../errors.js";
import type {
  Comment,
  Issue,
  IssueSource,
  IssueState,
  IssueSummary,
  Marker,
  MarkerEvent,
  NewIssue,
  PreflightResult,
} from "../types.js";
import { errorCode, writeFileAtomic } from "./atomic.js";
import { checkProviderDir } from "./dir.js";
import {
  type FileComment,
  newIssueFile,
  type ParsedIssue,
  parseIssueFile,
  serializeIssueFile,
  slugify,
} from "./format.js";
import { Observer } from "./observed.js";

const ACTOR = "argonyx";
const FILE_NAME = /^(\d+)(?:-.*)?\.md$/;
const KEY = /^[1-9]\d*$/;
const MAX_CREATE_ATTEMPTS = 200;

export interface FileIssueSourceOptions {
  /** The provider directory, outside every repository and worktree. */
  dir: string;
  /** When set, preflight refuses a directory inside this checkout. */
  repoPath?: string;
  logger: Logger;
  now?: () => Date;
}

interface Loaded {
  key: string;
  path: string;
  name: string;
  parsed: ParsedIssue;
  mtimeMs: number;
  birthMs: number;
}

/**
 * `IssueSource` over Markdown files with YAML front matter. Humans edit the files directly;
 * every write re-reads the file and replaces it atomically.
 */
export class FileIssueSource implements IssueSource {
  readonly kind = "file";
  private readonly dir: string;
  private readonly repoPath: string | undefined;
  private readonly logger: Logger;
  private readonly now: () => Date;
  private readonly observer: Observer;
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(options: FileIssueSourceOptions) {
    this.dir = options.dir;
    this.repoPath = options.repoPath;
    this.logger = options.logger;
    this.now = options.now ?? (() => new Date());
    this.observer = new Observer(this.dir, this.now);
  }

  async preflight(): Promise<PreflightResult> {
    return checkProviderDir(this.dir, this.repoPath);
  }

  async listAdmittable(): Promise<readonly IssueSummary[]> {
    return this.guard(async () => {
      const out: IssueSummary[] = [];
      for (const { key, name } of await this.scan()) {
        const issue = await this.locked(key, async () => {
          const loaded = await this.load(key, name).catch((error: unknown) => {
            if (isProviderError(error) && error.kind === "invalid") {
              this.logger.warn(
                { file: name },
                `skipping malformed issue file ${name}: ${error.message}`,
              );
              return null;
            }
            throw error;
          });
          if (!loaded) return null;
          await this.observeRead(loaded);
          return loaded;
        });
        if (!issue) continue;
        const { parsed } = issue;
        if (parsed.state !== "open") continue;
        if (!parsed.markers.has("trigger") && !parsed.markers.has("needs-human")) continue;
        out.push(this.summary(issue));
      }
      return out;
    });
  }

  async getIssue(key: string): Promise<Issue | null> {
    return this.guard(() =>
      this.locked(key, async () => {
        const loaded = await this.find(key);
        if (!loaded) return null;
        await this.observeRead(loaded);
        const events = await this.observer.events(loaded.key);
        const trigger = events.filter((e) => e.marker === "trigger" && e.change === "added").at(-1);
        const summary = this.summary(loaded);
        const createdAt = this.createdAt(loaded);
        return {
          ...summary,
          body: loaded.parsed.body,
          state: loaded.parsed.state,
          createdAt,
          triggerAppliedAt: trigger?.at ?? createdAt,
          ...(loaded.parsed.author !== undefined ? { author: loaded.parsed.author } : {}),
          comments: loaded.parsed.comments.map(toComment),
        };
      }),
    );
  }

  async getIssueStates(keys: readonly string[]): Promise<ReadonlyMap<string, IssueState>> {
    return this.guard(async () => {
      const states = new Map<string, IssueState>();
      // One directory read for the whole poll; the first file for a key wins, as in `find`.
      const names = new Map<string, string>();
      for (const entry of await this.scan())
        if (!names.has(entry.key)) names.set(entry.key, entry.name);
      for (const key of keys) {
        states.set(
          key,
          await this.locked(key, async () => {
            try {
              const name = names.get(key);
              const loaded = name === undefined ? null : await this.load(key, name);
              if (!loaded) return "missing";
              await this.observeRead(loaded);
              return loaded.parsed.state;
            } catch (error) {
              // An unreadable issue is never treated as satisfied.
              if (isProviderError(error) && error.kind === "invalid") return "open";
              throw error;
            }
          }),
        );
      }
      return states;
    });
  }

  async setMarker(key: string, marker: Marker): Promise<void> {
    await this.mutate(key, (issue) => {
      if (issue.markers.has(marker)) return false;
      issue.markers.add(marker);
      return true;
    });
  }

  async clearMarker(key: string, marker: Marker): Promise<void> {
    await this.mutate(key, (issue) => issue.markers.delete(marker));
  }

  async postComment(key: string, body: string): Promise<Comment> {
    const comment: FileComment = {
      id: "",
      createdAt: "",
      author: ACTOR,
      body: withAiPrefix(body).trim(),
    };
    await this.mutate(key, (issue) => {
      const ids = issue.comments.map((c) => Number.parseInt(c.id, 10)).filter(Number.isFinite);
      comment.id = String(Math.max(0, ...ids) + 1);
      comment.createdAt = this.now().toISOString();
      issue.comments.push(comment);
      return true;
    });
    return toComment(comment);
  }

  async findComment(key: string, containing: string): Promise<Comment | null> {
    return this.guard(async () => {
      const loaded = await this.find(key);
      if (!loaded) throw notFound(key);
      const found = loaded.parsed.comments.find((c) => c.body.includes(containing));
      return found ? toComment(found) : null;
    });
  }

  async createIssue(input: NewIssue): Promise<{ key: string }> {
    return this.guard(async () => {
      await mkdir(join(this.dir, ".claims"), { recursive: true });
      const slug = slugify(input.title);
      let next = (await this.maxKey()) + 1;
      for (let attempt = 0; attempt < MAX_CREATE_ATTEMPTS; attempt++, next++) {
        const key = String(next);
        // The exclusive claim makes the key unique even when two creators pick different slugs.
        try {
          await writeFile(join(this.dir, ".claims", key), "", { flag: "wx" });
        } catch (error) {
          if (errorCode(error) === "EEXIST") continue;
          throw error;
        }
        const file = newIssueFile({
          title: input.title,
          body: input.body,
          ...(input.labels ? { labels: input.labels } : {}),
          now: this.now().toISOString(),
        });
        if (
          await this.createExclusive(join(this.dir, `${key}-${slug}.md`), serializeIssueFile(file))
        )
          return { key };
      }
      throw new ProviderError("unavailable", "could not allocate an issue key");
    });
  }

  async updateBody(key: string, body: string): Promise<void> {
    const next = body.replace(/^\n+/, "").replace(/\s+$/, "");
    await this.mutate(key, (issue) => {
      if (issue.body === next) return false;
      issue.body = next;
      return true;
    });
  }

  async markerEvents(key: string, since: string): Promise<readonly MarkerEvent[]> {
    return this.guard(() =>
      this.locked(key, async () => {
        const loaded = await this.find(key);
        if (!loaded) throw notFound(key);
        await this.observeRead(loaded);
        const after = Date.parse(since);
        return (await this.observer.events(loaded.key)).filter((e) => Date.parse(e.at) > after);
      }),
    );
  }

  // --- internals ---

  private async guard<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      if (isProviderError(error)) throw error;
      throw new ProviderError(
        "unavailable",
        `file provider I/O failed (${errorCode(error) ?? "error"})`,
        {
          cause: error,
        },
      );
    }
  }

  /** Serializes work on one issue within this process. */
  private locked<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(key) ?? Promise.resolve();
    const run = previous.then(fn, fn);
    const tail = run.catch(() => undefined);
    this.locks.set(key, tail);
    void tail.then(() => {
      if (this.locks.get(key) === tail) this.locks.delete(key);
    });
    return run;
  }

  private async scan(): Promise<Array<{ key: string; name: string }>> {
    let entries: import("node:fs").Dirent[];
    try {
      entries = await readdir(this.dir, { withFileTypes: true });
    } catch (error) {
      if (errorCode(error) === "ENOENT") return [];
      throw error;
    }
    const out: Array<{ key: string; name: string }> = [];
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const match = FILE_NAME.exec(entry.name);
      const digits = match?.[1];
      if (digits === undefined) continue;
      const key = String(Number.parseInt(digits, 10));
      if (!KEY.test(key)) continue;
      out.push({ key, name: entry.name });
    }
    return out.sort((a, b) => Number(a.key) - Number(b.key) || a.name.localeCompare(b.name));
  }

  private async maxKey(): Promise<number> {
    const keys = (await this.scan()).map((e) => Number(e.key));
    return Math.max(0, ...keys);
  }

  private async load(key: string, name: string): Promise<Loaded | null> {
    const path = join(this.dir, name);
    let text: string;
    let info: import("node:fs").Stats;
    try {
      [text, info] = await Promise.all([readFile(path, "utf8"), stat(path)]);
    } catch (error) {
      if (errorCode(error) === "ENOENT") return null;
      throw error;
    }
    const result = parseIssueFile(text);
    if (!result.ok)
      throw new ProviderError(
        "invalid",
        `issue file ${name} is malformed: ${result.problem.message}`,
      );
    return {
      key,
      path,
      name,
      parsed: result.issue,
      mtimeMs: info.mtimeMs,
      birthMs: info.birthtimeMs > 0 ? info.birthtimeMs : info.mtimeMs,
    };
  }

  /** `null` when no file exists for the key. Throws `invalid` for a malformed file. */
  private async find(key: string): Promise<Loaded | null> {
    if (!KEY.test(key)) return null;
    const entry = (await this.scan()).find((e) => e.key === key);
    return entry ? this.load(key, entry.name) : null;
  }

  private observeRead(loaded: Loaded): Promise<void> {
    return this.observer.observe(loaded.key, loaded.parsed);
  }

  private createdAt(loaded: Loaded): string {
    const written = Date.parse(loaded.parsed.createdAt ?? "");
    return Number.isNaN(written)
      ? new Date(loaded.birthMs).toISOString()
      : (loaded.parsed.createdAt ?? "");
  }

  private summary(loaded: Loaded): IssueSummary {
    const { parsed } = loaded;
    const written = Date.parse(parsed.updatedAt ?? "");
    const updated = Math.max(Number.isNaN(written) ? 0 : written, loaded.mtimeMs);
    return {
      key: loaded.key,
      title: parsed.title,
      updatedAt: new Date(updated).toISOString(),
      markers: new Set(parsed.markers),
      attributes: {
        labels: [...parsed.labels],
        ...(parsed.type !== undefined ? { type: parsed.type } : {}),
      },
    };
  }

  /**
   * Re-reads the file, applies `change` (which returns whether anything changed), and writes it
   * back atomically. A change a person made before our read is observed first, so it is never
   * attributed to us.
   */
  private async mutate(key: string, change: (issue: ParsedIssue) => boolean): Promise<void> {
    await this.guard(() =>
      this.locked(key, async () => {
        const loaded = await this.find(key);
        if (!loaded) throw notFound(key);
        await this.observeRead(loaded);
        const { parsed } = loaded;
        if (!change(parsed)) return;
        parsed.updatedAt = this.now().toISOString();
        await writeFileAtomic(loaded.path, serializeIssueFile(parsed));
        await this.observer.observe(loaded.key, parsed, ACTOR);
      }),
    );
  }

  /** Creates the file without ever exposing a partial one; false when the name is taken. */
  private async createExclusive(path: string, content: string): Promise<boolean> {
    const tmp = `${path}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
    await writeFile(tmp, content, "utf8");
    try {
      await link(tmp, path);
      return true;
    } catch (error) {
      if (errorCode(error) === "EEXIST") return false;
      // A file system without hard links: fall back to an exclusive create.
      try {
        await writeFile(path, content, { encoding: "utf8", flag: "wx" });
        return true;
      } catch (inner) {
        if (errorCode(inner) === "EEXIST") return false;
        throw inner;
      }
    } finally {
      await unlink(tmp).catch(() => undefined);
    }
  }
}

function toComment(comment: FileComment): Comment {
  return {
    id: comment.id,
    body: comment.body,
    createdAt: comment.createdAt,
    ...(comment.author !== undefined ? { author: comment.author } : {}),
  };
}

function notFound(key: string): ProviderError {
  return new ProviderError("not_found", `issue ${key} does not exist`);
}
