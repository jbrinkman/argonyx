import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Logger } from "../../../src/logger.js";
import { ProviderError, type ProviderErrorKind } from "../../../src/providers/errors.js";
import { FileIssueSource } from "../../../src/providers/file/source.js";
import { LocalCodeHost } from "../../../src/providers/local/host.js";
import type {
  CodeHost,
  Comment,
  Issue,
  IssueSource,
  IssueState,
  IssueSummary,
  Marker,
  MarkerEvent,
  NewIssue,
  PreflightResult,
} from "../../../src/providers/types.js";
import type { CodeHostFixture } from "./code-host-contract.js";
import { fakeLogger, makeTempDir, removeDir, sleep } from "./file-support.js";
import type { IssueSourceFixture } from "./issue-source-contract.js";
import { makeBranchWithCommit, makeTempRepo } from "./local-repo.js";

/** Failure injection shared by both fixtures: the next operation throws a ProviderError. */
class Failer {
  private next: ProviderErrorKind | null = null;
  arm(kind: ProviderErrorKind): void {
    this.next = kind;
  }
  take(): void {
    if (this.next === null) return;
    const kind = this.next;
    this.next = null;
    throw new ProviderError(kind, `injected ${kind} failure`);
  }
  async preflight(run: () => Promise<PreflightResult>): Promise<PreflightResult> {
    try {
      this.take();
    } catch (error) {
      return { ok: false, reason: (error as Error).message };
    }
    return run();
  }
}

class FailingIssueSource implements IssueSource {
  readonly kind: string;
  private readonly inner: IssueSource;
  private readonly failer: Failer;
  constructor(inner: IssueSource, failer: Failer) {
    this.inner = inner;
    this.failer = failer;
    this.kind = inner.kind;
  }
  preflight() {
    return this.failer.preflight(() => this.inner.preflight());
  }
  listAdmittable(): Promise<readonly IssueSummary[]> {
    return this.run(() => this.inner.listAdmittable());
  }
  getIssue(key: string): Promise<Issue | null> {
    return this.run(() => this.inner.getIssue(key));
  }
  getIssueStates(keys: readonly string[]): Promise<ReadonlyMap<string, IssueState>> {
    return this.run(() => this.inner.getIssueStates(keys));
  }
  setMarker(key: string, marker: Marker): Promise<void> {
    return this.run(() => this.inner.setMarker(key, marker));
  }
  clearMarker(key: string, marker: Marker): Promise<void> {
    return this.run(() => this.inner.clearMarker(key, marker));
  }
  postComment(key: string, body: string): Promise<Comment> {
    return this.run(() => this.inner.postComment(key, body));
  }
  findComment(key: string, containing: string): Promise<Comment | null> {
    return this.run(() => this.inner.findComment(key, containing));
  }
  createIssue(input: NewIssue): Promise<{ key: string }> {
    return this.run(() => this.inner.createIssue(input));
  }
  updateBody(key: string, body: string): Promise<void> {
    return this.run(() => this.inner.updateBody(key, body));
  }
  markerEvents(key: string, since: string): Promise<readonly MarkerEvent[]> {
    return this.run(() => this.inner.markerEvents(key, since));
  }
  private async run<T>(fn: () => Promise<T>): Promise<T> {
    this.failer.take();
    return fn();
  }
}

class FailingCodeHost implements CodeHost {
  readonly kind: string;
  readonly requiresPush: boolean;
  private readonly inner: CodeHost;
  private readonly failer: Failer;
  constructor(inner: CodeHost, failer: Failer) {
    this.inner = inner;
    this.failer = failer;
    this.kind = inner.kind;
    this.requiresPush = inner.requiresPush;
  }
  preflight() {
    return this.failer.preflight(() => this.inner.preflight());
  }
  async defaultBranch(): Promise<string> {
    this.failer.take();
    return this.inner.defaultBranch();
  }
  async findPullRequest(branch: string) {
    this.failer.take();
    return this.inner.findPullRequest(branch);
  }
  async openPullRequest(input: { branch: string; base: string; title: string; body: string }) {
    this.failer.take();
    return this.inner.openPullRequest(input);
  }
  closingReference(issueKey: string): string {
    return this.inner.closingReference(issueKey);
  }
}

/** Longer than any file system timestamp resolution CI uses (FAT-style 2 s is not supported). */
const TICK_MS = 20;

/**
 * Fixture for the file `IssueSource`. Human actions edit the issue files directly. After each
 * one the fixture runs a read through the source, which stands in for the watcher's poll: the
 * provider derives marker events by observation, so a change nobody observed leaves no event.
 */
export async function createFileIssueSourceFixture(
  logger: Logger = fakeLogger().logger,
): Promise<IssueSourceFixture> {
  const root = await makeTempDir();
  const dir = join(root, "issues");
  await mkdir(dir, { recursive: true });
  const inner = new FileIssueSource({ dir, logger });
  const failer = new Failer();

  async function pathFor(key: string): Promise<string> {
    const name = (await readdir(dir)).find((f) => f.startsWith(`${key}-`) && f.endsWith(".md"));
    if (!name) throw new Error(`no file for issue ${key}`);
    return join(dir, name);
  }
  const poll = () => inner.listAdmittable();
  async function editFrontMatterList(
    key: string,
    field: "markers",
    edit: (v: string[]) => string[],
  ) {
    const path = await pathFor(key);
    const text = await readFile(path, "utf8");
    const match = new RegExp(`^${field}: \\[(.*)\\]$`, "m").exec(text);
    const current =
      match?.[1]
        ?.split(",")
        .map((s) => s.trim())
        .filter(Boolean) ?? [];
    const line = `${field}: [${edit(current).join(", ")}]`;
    await writeFile(
      path,
      match ? text.replace(match[0], line) : text.replace("\n---\n", `\n${line}\n---\n`),
    );
    await poll();
  }

  return {
    source: new FailingIssueSource(inner, failer),
    human: {
      async createIssue(i) {
        const { key } = await inner.createIssue({
          title: i.title,
          body: i.body,
          ...(i.labels ? { labels: i.labels } : {}),
        });
        if (i.author !== undefined) {
          // The front matter key the file provider reads as the issue author.
          const path = await pathFor(key);
          const text = await readFile(path, "utf8");
          await writeFile(path, text.replace("\n---\n", `\nauthor: ${i.author}\n---\n`));
        }
        if (i.markers?.length)
          await editFrontMatterList(key, "markers", () => [...(i.markers ?? [])]);
        else await poll();
        return key;
      },
      addMarker: (key, m) => editFrontMatterList(key, "markers", (v) => [...v, m]),
      removeMarker: (key, m) =>
        editFrontMatterList(key, "markers", (v) => v.filter((x) => x !== m)),
      async close(key) {
        const path = await pathFor(key);
        await writeFile(
          path,
          (await readFile(path, "utf8")).replace("state: open", "state: closed"),
        );
        await poll();
      },
      async comment(key, body, author) {
        const path = await pathFor(key);
        const text = await readFile(path, "utf8");
        const next = (text.match(/^### Comment /gm) ?? []).length + 1;
        const by = author === undefined ? "" : ` · ${author}`;
        const header = `### Comment ${next} · ${new Date().toISOString()}${by}\n${body}\n`;
        const heading = /^## Comments$/m.test(text);
        await writeFile(path, heading ? `${text}\n${header}` : `${text}\n## Comments\n\n${header}`);
        await poll();
      },
    },
    failNext: (kind) => failer.arm(kind),
    advanceTime: () => sleep(TICK_MS),
    teardown: () => removeDir(root),
  };
}

/** Fixture for the local `CodeHost`, backed by a fake git repository. */
export async function createLocalCodeHostFixture(): Promise<CodeHostFixture> {
  const t = await makeTempRepo();
  const failer = new Failer();
  const inner = new LocalCodeHost({ repoPath: t.repo, dir: t.dir, git: t.git });
  return {
    host: new FailingCodeHost(inner, failer),
    human: { makeBranchWithCommit: async (name) => makeBranchWithCommit(t, name) },
    failNext: (kind) => failer.arm(kind),
    teardown: () => removeDir(t.root),
  };
}
