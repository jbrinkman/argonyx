import { mkdir, readdir, readFile, stat, utimes, writeFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { registerBuiltinProviders } from "../../../src/providers/builtin.js";
import { isProviderErrorKind } from "../../../src/providers/errors.js";
import { resolveProviderDir } from "../../../src/providers/file/dir.js";
import { FileIssueSource } from "../../../src/providers/file/source.js";
import { clearProviders, resolveIssueSource } from "../../../src/providers/registry.js";
import {
  type FakeLogger,
  fakeLogger,
  makeTempDir,
  removeDir,
  sleep,
} from "../../support/providers/file-support.js";
import { must, providerContext } from "./path-context.js";

let dir: string;
let root: string;
let log: FakeLogger;
let source: FileIssueSource;

beforeEach(async () => {
  root = await makeTempDir();
  dir = join(root, "issues");
  log = fakeLogger();
  source = new FileIssueSource({ dir, logger: log.logger });
  await mkdir(dir, { recursive: true });
});
afterEach(() => removeDir(root));

const issueFile = (extra = "") => `---\ntitle: Hello\nstate: open\n${extra}---\nBody\n`;

describe("FileIssueSource: create", () => {
  it("twenty concurrent createIssue calls produce twenty distinct keys and files with no markers", async () => {
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        source.createIssue({ title: `Same title ${i % 2}`, body: "b" }),
      ),
    );
    const keys = results.map((r) => r.key);
    expect(new Set(keys).size).toBe(20);
    const files = (await readdir(dir)).filter((f) => f.endsWith(".md"));
    expect(files).toHaveLength(20);
    for (const key of keys) {
      expect((await source.getIssue(key))?.markers.size).toBe(0);
    }
  });

  it("allocates max(existing keys) + 1 and names the file <key>-<slug>.md", async () => {
    await writeFile(join(dir, "7-anything.md"), issueFile());
    const { key } = await source.createIssue({ title: "Add an Export command!", body: "b" });
    expect(key).toBe("8");
    expect(await readdir(dir)).toContain("8-add-an-export-command.md");
  });

  it("starts at key 1 in an empty directory", async () => {
    expect((await source.createIssue({ title: "x", body: "b" })).key).toBe("1");
  });
});

describe("FileIssueSource: writes", () => {
  it("never exposes a partial file at the issue path and leaves no temporary files", async () => {
    const { key } = await source.createIssue({ title: "Atomic", body: "x".repeat(20_000) });
    const path = join(dir, (await readdir(dir)).find((f) => f.startsWith(`${key}-`)) ?? "");
    let done = false;
    const writer = (async () => {
      for (let i = 0; i < 40; i++) {
        await source.postComment(key, `comment ${i} ${"y".repeat(2000)}`);
        await source.setMarker(key, i % 2 === 0 ? "running" : "failed");
      }
      done = true;
    })();
    const reader = (async () => {
      let reads = 0;
      while (!done) {
        const text = await readFile(path, "utf8");
        expect(text.startsWith("---\n")).toBe(true);
        expect(text.endsWith("\n")).toBe(true);
        expect(await source.getIssue(key)).not.toBeNull();
        reads++;
      }
      expect(reads).toBeGreaterThan(0);
    })();
    await Promise.all([writer, reader]);
    const leftovers = (await readdir(dir)).filter((f) => !f.endsWith(".md") && !f.startsWith("."));
    expect(leftovers).toEqual([]);
    expect((await readdir(dir)).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  it("postComment appends with the next id and author argonyx, creating the heading", async () => {
    const { key } = await source.createIssue({ title: "C", body: "b" });
    const first = await source.postComment(key, "one");
    const second = await source.postComment(key, "two");
    expect(first.id).toBe("1");
    expect(second.id).toBe("2");
    expect(second.author).toBe("argonyx");
    const text = await readFile(join(dir, `${key}-c.md`), "utf8");
    expect(text).toContain("## Comments");
  });

  it("updateBody changes only the body and keeps unknown keys and comments", async () => {
    await writeFile(
      join(dir, "1-x.md"),
      `---\ntitle: T\nlabels: [epic:mvp]\nmarkers: [trigger]\ncustom: keep\n---\nold\n\n## Comments\n\n### Comment 1 · 2026-01-01T00:00:00Z · bob\nhi\n`,
    );
    await source.updateBody("1", "new body\n\nmore");
    const text = await readFile(join(dir, "1-x.md"), "utf8");
    expect(text).toContain("custom: keep");
    expect(text).toContain("labels: [epic:mvp]");
    expect(text).toContain("new body\n\nmore\n\n## Comments");
    const issue = await source.getIssue("1");
    expect(issue?.body).toBe("new body\n\nmore");
    expect(issue?.comments.map((c) => c.body)).toEqual(["hi"]);
    expect(issue?.comments[0]?.author).toBe("bob");
  });

  it("updateBody with an identical body does not rewrite the file", async () => {
    const { key } = await source.createIssue({ title: "N", body: "same" });
    const path = join(dir, `${key}-n.md`);
    const before = await stat(path);
    await sleep(20);
    await source.updateBody(key, "same");
    expect((await stat(path)).mtimeMs).toBe(before.mtimeMs);
  });

  it("setMarker and clearMarker touch only the markers list and updated_at", async () => {
    await writeFile(join(dir, "1-x.md"), issueFile("labels: [a]\ncustom: keep\n"));
    await source.setMarker("1", "trigger");
    const text = await readFile(join(dir, "1-x.md"), "utf8");
    expect(text).toContain("custom: keep");
    expect(text).toContain("markers: [trigger]");
    expect(text).toContain("updated_at:");
    expect(text).toContain("Body\n");
  });

  it("concurrent setMarker calls on one issue do not lose updates", async () => {
    const { key } = await source.createIssue({ title: "Race", body: "b" });
    await Promise.all([
      source.setMarker(key, "trigger"),
      source.setMarker(key, "running"),
      source.setMarker(key, "done"),
    ]);
    expect([...((await source.getIssue(key))?.markers ?? [])].sort()).toEqual([
      "done",
      "running",
      "trigger",
    ]);
  });
});

describe("FileIssueSource: reads", () => {
  it("finds an issue by its leading integer whatever the slug", async () => {
    await writeFile(join(dir, "12-Some Human Name.md"), issueFile());
    expect((await source.getIssue("12"))?.title).toBe("Hello");
    expect(await source.getIssue("13")).toBeNull();
  });

  it("only reads *.md files directly in the directory", async () => {
    await mkdir(join(dir, "reviews"));
    await writeFile(join(dir, "reviews", "5-x.md"), issueFile("markers: [trigger]\n"));
    await writeFile(join(dir, "notes.txt"), "x");
    expect(await source.listAdmittable()).toEqual([]);
  });

  it("takes type and labels from front matter", async () => {
    await writeFile(join(dir, "1-x.md"), issueFile("type: bug\nlabels: [epic:mvp, other]\n"));
    const issue = await source.getIssue("1");
    expect(issue?.attributes).toEqual({ labels: ["epic:mvp", "other"], type: "bug" });
  });

  it("updatedAt is the later of front matter updated_at and the file modification time", async () => {
    const path = join(dir, "1-x.md");
    await writeFile(path, issueFile("updated_at: 2020-01-01T00:00:00Z\n"));
    const mtime = new Date("2030-06-01T00:00:00Z");
    await utimes(path, mtime, mtime);
    expect((await source.getIssue("1"))?.updatedAt).toBe(mtime.toISOString());
    await writeFile(path, issueFile("updated_at: 2040-01-01T00:00:00Z\n"));
    await utimes(path, mtime, mtime);
    expect(Date.parse((await source.getIssue("1"))?.updatedAt ?? "")).toBe(
      Date.parse("2040-01-01T00:00:00Z"),
    );
  });

  it("getIssueStates returns missing for a key with no file", async () => {
    await writeFile(join(dir, "1-x.md"), issueFile());
    const states = await source.getIssueStates(["1", "2"]);
    expect(states.get("1")).toBe("open");
    expect(states.get("2")).toBe("missing");
  });
});

describe("FileIssueSource: malformed files", () => {
  beforeEach(async () => {
    await writeFile(join(dir, "1-bad.md"), "no front matter here\n");
    await writeFile(join(dir, "2-good.md"), issueFile("markers: [trigger]\n"));
  });

  it("is skipped by listAdmittable with a warning that names the file", async () => {
    const keys = (await source.listAdmittable()).map((i) => i.key);
    expect(keys).toEqual(["2"]);
    expect(log.warn).toHaveBeenCalled();
    expect(JSON.stringify(log.warn.mock.calls)).toContain("1-bad.md");
  });

  it("makes getIssue throw ProviderError invalid", async () => {
    let error: unknown;
    try {
      await source.getIssue("1");
    } catch (e) {
      error = e;
    }
    expect(isProviderErrorKind(error, "invalid")).toBe(true);
  });

  it("is reported as open by getIssueStates, never as satisfied", async () => {
    expect((await source.getIssueStates(["1"])).get("1")).toBe("open");
  });

  it("makes writes throw invalid and leaves the file untouched", async () => {
    let error: unknown;
    try {
      await source.setMarker("1", "trigger");
    } catch (e) {
      error = e;
    }
    expect(isProviderErrorKind(error, "invalid")).toBe(true);
    expect(await readFile(join(dir, "1-bad.md"), "utf8")).toBe("no front matter here\n");
  });
});

describe("FileIssueSource: directory and preflight", () => {
  it("AC5: with no path set, defaults to <dataDir>/issues/<project_id>, outside repoPath", () => {
    const dataDir = join(root, "data");
    const repoPath = join(root, "repo");
    const resolved = resolveProviderDir({ dataDir, projectId: "p1", repoPath });
    expect(resolved).toBe(join(dataDir, "issues", "p1"));
    expect(relative(repoPath, resolved).startsWith("..")).toBe(true);
  });

  it("AC2: a file issue source configured with a path reads and writes issues under that path", async () => {
    registerBuiltinProviders();
    try {
      const custom = join(root, "custom-issues");
      const ctx = providerContext({
        projectId: "p1",
        repoPath: join(root, "repo"),
        dataDir: join(root, "data"),
      });
      const issues = must(resolveIssueSource("file", ctx, { path: custom }));
      const { key } = await issues.createIssue({ title: "Under path", body: "b" });
      const files = await readdir(custom);
      expect(files.some((f) => f.startsWith(`${key}-`) && f.endsWith(".md"))).toBe(true);
      expect((await issues.getIssue(key))?.title).toBe("Under path");
      await expect(stat(join(root, "data", "issues", "p1"))).rejects.toThrow();
    } finally {
      clearProviders();
    }
  });

  it("preflight creates a missing directory", async () => {
    const missing = join(root, "a", "b");
    const s = new FileIssueSource({ dir: missing, logger: log.logger });
    expect((await s.preflight()).ok).toBe(true);
    expect((await stat(missing)).isDirectory()).toBe(true);
  });

  it("preflight returns ok false with a reason when the directory cannot be created or written", async () => {
    const blocker = join(root, "file");
    await writeFile(blocker, "x");
    const s = new FileIssueSource({ dir: join(blocker, "sub"), logger: log.logger });
    const result = await s.preflight();
    expect(result.ok).toBe(false);
    expect(result.reason?.length ?? 0).toBeGreaterThan(0);
  });

  it("preflight refuses a directory inside the registered checkout", async () => {
    const repoPath = join(root, "repo");
    await mkdir(repoPath);
    const s = new FileIssueSource({ dir: join(repoPath, "issues"), repoPath, logger: log.logger });
    const result = await s.preflight();
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("inside");
    expect(sep.length).toBe(1);
  });
});
