import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { parseRemote } from "../../src/cli/project.js";
import { detectStack, templateFor } from "../../src/config/gate-templates.js";
import { readProjectList } from "../../src/config/registry.js";
import { openStore } from "../../src/db/open.js";
import { legacyPathsFile } from "../../src/paths.js";
import type { ExecFn } from "../../src/providers/registry.js";
import { removeDir } from "../support/providers/file-support.js";
import { gitFake, makeRepo, run, type Sandbox, sandbox } from "./cli-helpers.js";

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) await removeDir(roots.pop() as string);
});

async function ready(): Promise<Sandbox> {
  const box = await sandbox();
  roots.push(box.root);
  expect((await run(box, ["init"])).exitCode).toBe(0);
  return box;
}

/** `gh` is not installed. */
const noGh: ExecFn = () => Promise.reject(Object.assign(new Error("spawn gh"), { code: "ENOENT" }));

/** The repository's `info/exclude` as the application left it ("" when it never wrote one). */
async function readExclude(repo: string): Promise<string> {
  return readFile(join(repo, ".git", "info", "exclude"), "utf8").catch(() => "");
}

describe("project add (spec 08 R7)", () => {
  it("a repository whose provider preflight fails registers nothing and prints the reason", async () => {
    const box = await ready();
    const repo = await makeRepo(box.root, "app");
    gitFake.repoAt(repo).addRemote("origin", "https://github.com/o/app.git");
    const { out, exitCode } = await run(box, ["project", "add", repo, "--alias", "app"], noGh);
    expect(exitCode).toBe(1);
    expect(out).toMatch(/preflight failed: gh is not installed/);
    expect((await readProjectList(box.configRepo)).projects).toEqual([]);
    expect(existsSync(legacyPathsFile(box.env))).toBe(false);
    expect(await readExclude(repo)).not.toContain(".argonyx/worktrees/");
    expect(existsSync(join(repo, ".argonyx"))).toBe(false);
    expect(existsSync(join(box.configRepo, "projects"))).toBe(true);
    expect(await readdir(join(box.configRepo, "projects"))).toEqual([]);
  });

  it("refuses a repository that contains the config folder and registers nothing", async () => {
    const box = await sandbox();
    roots.push(box.root);
    const repo = await makeRepo(box.root, "app");
    const inside = join(repo, "cfg");
    const nested: Sandbox = {
      ...box,
      configRepo: inside,
      env: { ...box.env, env: { ...box.env.env, ARGONYX_CONFIG_REPO: inside } },
    };
    expect((await run(nested, ["init"])).exitCode).toBe(0);
    const { out, exitCode } = await run(nested, [
      "project",
      "add",
      repo,
      "--provider",
      "file",
      "--alias",
      "app",
    ]);
    expect(exitCode).toBe(1);
    expect(out).toContain(inside);
    expect(out).toContain(repo);
    expect((await readProjectList(inside)).projects).toEqual([]);
    expect(existsSync(legacyPathsFile(nested.env))).toBe(false);
  });

  it("writes the record, the path, the DB registration, and the exclude entry, and commits nothing", async () => {
    const box = await ready();
    const repo = await makeRepo(box.root, "my-app");
    const head = await gitFake.resolveCommit(repo, "HEAD");
    const { exitCode } = await run(box, [
      "project",
      "add",
      repo,
      "--provider",
      "file",
      "--alias",
      "app",
    ]);
    expect(exitCode).toBe(0);
    const { projects } = await readProjectList(box.configRepo);
    expect(projects).toHaveLength(1);
    const [p] = projects;
    expect(p).toMatchObject({
      name: "my-app",
      alias: "app",
      path: repo,
      issue_source: { kind: "file" },
      code_host: { kind: "local" },
    });
    expect(p?.project_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(p?.path).toBeTruthy();
    const store = openStore(box.dbFile);
    expect(store.getProject(p?.project_id as string)).toMatchObject({
      alias: p?.alias,
      name: "my-app",
    });
    store.close();
    expect(await readExclude(repo)).toContain(".argonyx/worktrees/");
    // Nothing committed in the project.
    expect(await gitFake.resolveCommit(repo, "HEAD")).toBe(head);
  });

  it("writes the suggested settings to the config folder and not to the repository (vibe-arg-18 criterion 9)", async () => {
    const box = await ready();
    const fresh = await makeRepo(box.root, "fresh", { "package.json": "{}", "pnpm-lock.yaml": "" });
    const { out } = await run(box, [
      "project",
      "add",
      fresh,
      "--provider",
      "file",
      "--alias",
      "app",
    ]);
    const [record] = (await readProjectList(box.configRepo)).projects;
    const file = join(box.configRepo, "projects", record?.alias as string, "settings.yaml");
    const suggested = parse(await readFile(file, "utf8"));
    expect(suggested.gates.final).toEqual([{ name: "check", run: "pnpm check" }]);
    expect(out).toContain(file);
    expect(existsSync(join(fresh, ".argonyx", "settings.yaml"))).toBe(false);
    // The text no longer tells the user to commit gates to a default branch.
    expect(out).not.toMatch(/default branch|commit/i);
    // No known stack: nothing is written.
    const plain = await makeRepo(box.root, "plain");
    await run(box, ["project", "add", plain, "--provider", "file", "--alias", "plain"]);
    const [, second] = (await readProjectList(box.configRepo)).projects;
    expect(
      existsSync(join(box.configRepo, "projects", second?.alias as string, "settings.yaml")),
    ).toBe(false);
  });

  it("copies a repository .argonyx/settings.yaml into the config folder once and says it is no longer read", async () => {
    const box = await ready();
    const mine = "# mine\nlimits: { max_attempts: 2 }\n";
    const repo = await makeRepo(box.root, "existing", {
      "go.mod": "module x\n",
      ".argonyx/settings.yaml": mine,
    });
    const { out, exitCode } = await run(box, [
      "project",
      "add",
      repo,
      "--provider",
      "file",
      "--alias",
      "app",
    ]);
    expect(exitCode).toBe(0);
    const [record] = (await readProjectList(box.configRepo)).projects;
    const file = join(box.configRepo, "projects", record?.alias as string, "settings.yaml");
    expect(await readFile(file, "utf8")).toBe(mine);
    expect(out).toMatch(/no longer read/);
    expect(out).toMatch(/may be deleted/);
    // The repository file is left alone, and so is an uncommitted one.
    expect(await readFile(join(repo, ".argonyx", "settings.yaml"), "utf8")).toBe(mine);
  });

  it("prints the imported setup and gate commands, so the operator sees what will run", async () => {
    const box = await ready();
    const yaml = [
      "setup:",
      "  - { name: deps, run: 'make install-deps' }",
      "gates:",
      "  after_each_task:",
      "    - { name: lint, run: 'make lint-it' }",
      "  final:",
      "    - { name: full, run: 'make test-everything' }",
      "",
    ].join("\n");
    const repo = await makeRepo(box.root, "cmds", {
      "go.mod": "module x\n",
      ".argonyx/settings.yaml": yaml,
    });
    const { out, exitCode } = await run(box, [
      "project",
      "add",
      repo,
      "--provider",
      "file",
      "--alias",
      "app",
    ]);
    expect(exitCode).toBe(0);
    expect(out).toContain("make install-deps");
    expect(out).toContain("make lint-it");
    expect(out).toContain("make test-everything");
    expect(out).toMatch(/run as trusted/);
  });

  it("says so when the imported settings file cannot be summarized, and still names the file to review", async () => {
    const box = await ready();
    const repo = await makeRepo(box.root, "broken", {
      "go.mod": "module x\n",
      ".argonyx/settings.yaml": "setup: [unclosed\n",
    });
    const { out } = await run(box, [
      "project",
      "add",
      repo,
      "--provider",
      "file",
      "--alias",
      "app",
    ]);
    expect(out).toMatch(/could not list its commands/);
    expect(out).toContain("settings.yaml");
  });

  it("imports an uncommitted repository settings file too", async () => {
    const box = await ready();
    const wip = await makeRepo(box.root, "wip", { "go.mod": "module x\n" });
    await mkdir(join(wip, ".argonyx"));
    await writeFile(join(wip, ".argonyx", "settings.yaml"), "# uncommitted\n");
    await run(box, ["project", "add", wip, "--provider", "file", "--alias", "app"]);
    const [record] = (await readProjectList(box.configRepo)).projects;
    expect(
      await readFile(
        join(box.configRepo, "projects", record?.alias as string, "settings.yaml"),
        "utf8",
      ),
    ).toBe("# uncommitted\n");
  });

  it("never overwrites a settings file that already exists in the config folder", async () => {
    const box = await ready();
    await mkdir(join(box.configRepo, "projects", "wip"), { recursive: true });
    await writeFile(join(box.configRepo, "projects", "wip", "settings.yaml"), "# keep me\n");
    const repo = await makeRepo(box.root, "wip", {
      "go.mod": "module x\n",
      ".argonyx/settings.yaml": "# from the repo\n",
    });
    const { exitCode } = await run(box, [
      "project",
      "add",
      repo,
      "--provider",
      "file",
      "--alias",
      "wip",
    ]);
    expect(exitCode).toBe(0);
    expect(await readFile(join(box.configRepo, "projects", "wip", "settings.yaml"), "utf8")).toBe(
      "# keep me\n",
    );
  });

  it("adding an already registered path writes a missing settings file and otherwise changes nothing", async () => {
    const box = await ready();
    const repo = await makeRepo(box.root, "again", { "go.mod": "module x\n" });
    await run(box, ["project", "add", repo, "--provider", "file", "--alias", "app"]);
    const [record] = (await readProjectList(box.configRepo)).projects;
    const file = join(box.configRepo, "projects", record?.alias as string, "settings.yaml");
    await removeDir(file);
    const list = await readFile(join(box.configRepo, "projects.yaml"), "utf8");
    const second = await run(box, ["project", "add", repo, "--provider", "file", "--alias", "app"]);
    expect(second.exitCode).toBe(0);
    expect(second.out).toMatch(/already registered/);
    expect(existsSync(file)).toBe(true);
    expect(await readFile(join(box.configRepo, "projects.yaml"), "utf8")).toBe(list);
    // A third add finds the file and leaves it as the operator might have edited it.
    await writeFile(file, "# edited\n");
    await run(box, ["project", "add", repo, "--provider", "file", "--alias", "app"]);
    expect(await readFile(file, "utf8")).toBe("# edited\n");
  });

  it("each stack template includes a setup install command along with its gates", () => {
    expect(templateFor("node-pnpm")).toEqual({
      setup: [{ name: "install", run: "pnpm install --frozen-lockfile" }],
      gates: {
        after_each_task: [{ name: "build", run: "pnpm build" }],
        final: [{ name: "check", run: "pnpm check" }],
      },
    });
    expect(templateFor("node-npm").setup[0]?.run).toBe("npm ci");
    expect(templateFor("node-npm").gates).toEqual({
      after_each_task: [{ name: "build", run: "npm run build" }],
      final: [{ name: "test", run: "npm test" }],
    });
    expect(templateFor("go").setup[0]?.run).toBe("go mod download");
    expect(templateFor("go").gates.after_each_task.map((g) => g.run)).toEqual(["go build ./..."]);
    expect(templateFor("go").gates.final.map((g) => g.run)).toEqual([
      "go vet ./...",
      "go test ./... -count=1",
    ]);
    expect(templateFor("dotnet").setup[0]?.run).toBe("dotnet restore");
    expect(templateFor("dotnet").gates).toEqual({
      after_each_task: [{ name: "build", run: "dotnet build" }],
      final: [{ name: "test", run: "dotnet test" }],
    });
  });

  it("detects stacks from marker files", async () => {
    const box = await sandbox();
    roots.push(box.root);
    const mk = async (name: string, files: string[]) => {
      const dir = join(box.root, name);
      await mkdir(dir);
      for (const f of files) await writeFile(join(dir, f), "");
      return dir;
    };
    expect(detectStack(await mk("a", ["package.json", "pnpm-lock.yaml"]))).toBe("node-pnpm");
    expect(detectStack(await mk("b", ["package.json", "package-lock.json"]))).toBe("node-npm");
    expect(detectStack(await mk("c", ["go.mod"]))).toBe("go");
    expect(detectStack(await mk("d", ["App.csproj"]))).toBe("dotnet");
    expect(detectStack(await mk("e", ["README.md"]))).toBeUndefined();
  });

  it("re-adding the same path changes nothing", async () => {
    const box = await ready();
    const repo = await makeRepo(box.root, "again");
    await run(box, ["project", "add", repo, "--provider", "file", "--alias", "app"]);
    const before = await readFile(join(box.configRepo, "projects.yaml"), "utf8");
    const second = await run(box, ["project", "add", repo, "--provider", "file", "--alias", "app"]);
    expect(second.exitCode).toBe(0);
    expect(second.out).toMatch(/already registered/);
    expect(await readFile(join(box.configRepo, "projects.yaml"), "utf8")).toBe(before);
  });

  it("refuses a path that is not a git repository, and a missing config repo", async () => {
    const box = await ready();
    const plain = join(box.root, "plain");
    await mkdir(plain);
    expect(
      (await run(box, ["project", "add", plain, "--provider", "file", "--alias", "app"])).out,
    ).toMatch(/not a git repository/);
    const bare = await sandbox();
    roots.push(bare.root);
    expect((await run(bare, ["project", "add", plain])).out).toMatch(/argonyx init/);
  });

  it("works from a subdirectory by resolving the repository top level", async () => {
    const box = await ready();
    const repo = await makeRepo(box.root, "top", { "src/x.txt": "x" });
    await run(box, ["project", "add", join(repo, "src"), "--provider", "file", "--alias", "app"]);
    const [entry] = (await readProjectList(box.configRepo)).projects;
    expect(entry?.path.replace(/\\/g, "/")).toMatch(/\/top$/);
  });

  it("derives owner and repo from HTTPS and SSH origin URLs", () => {
    expect(parseRemote("https://github.com/o/r.git")).toEqual({ owner: "o", repo: "r" });
    expect(parseRemote("git@github.com:o/r.git")).toEqual({ owner: "o", repo: "r" });
    expect(parseRemote("ssh://git@github.com/o/r")).toEqual({ owner: "o", repo: "r" });
    expect(parseRemote("nonsense")).toBeUndefined();
  });
});

describe("project list (spec 08 R7)", () => {
  it("shows ok, missing, and unavailable with the reason; --json prints JSON", async () => {
    const box = await ready();
    const okRepo = await makeRepo(box.root, "okproj");
    const goneRepo = await makeRepo(box.root, "goneproj");
    const downRepo = await makeRepo(box.root, "downproj");
    for (const [r, alias] of [
      [okRepo, "okp"],
      [goneRepo, "gonep"],
      [downRepo, "downp"],
    ] as const) {
      await run(box, ["project", "add", r, "--provider", "file", "--alias", alias]);
    }
    const { projects } = await readProjectList(box.configRepo);
    const down = projects.find((p) => p.name === "downproj");
    const store = openStore(box.dbFile);
    store.recordProjectEvent(down?.project_id as string, "unavailable", {
      reason: "origin unreachable",
    });
    store.close();
    await removeDir(goneRepo);

    const table = await run(box, ["project", "list"]);
    expect(table.out.split("\n")[0]).toMatch(
      /^project_id\s+alias\s+name\s+path\s+providers\s+status$/,
    );
    const row = (name: string) => table.out.split("\n").find((l) => l.includes(` ${name} `)) ?? "";
    expect(row("okproj")).toMatch(/file\/local\s+ok$/);
    expect(row("goneproj")).toMatch(/missing$/);
    expect(row("downproj")).toMatch(/unavailable: origin unreachable$/);

    const json = JSON.parse((await run(box, ["project", "list", "--json"])).out);
    expect(json.map((r: { status: string }) => r.status)).toEqual([
      "ok",
      "missing",
      "unavailable: origin unreachable",
    ]);
  });

  it("says so when no projects are registered", async () => {
    const box = await ready();
    expect((await run(box, ["project", "list"])).out).toMatch(/No projects registered/);
  });
});

describe("malformed registry files (review comment)", () => {
  it("project list and project add print an error and exit 1 for each malformed file", async () => {
    const box = await ready();
    const repo = await makeRepo(box.root, "bad");
    await writeFile(join(box.configRepo, "projects.yaml"), "projects: [1\n");
    for (const args of [
      ["project", "list"],
      ["project", "add", repo, "--provider", "file", "--alias", "app"],
    ]) {
      const r = await run(box, args);
      expect(r.exitCode, args.join(" ")).toBe(1);
      expect(r.out).toMatch(/^error: projects\.yaml: /);
    }
    expect((await readProjectList(box.configRepo)).projects).toEqual([]);
  });
});

async function addAs(
  box: Sandbox,
  repo: string,
  alias: string,
  extra: string[] = [],
  confirm?: (q: string) => Promise<boolean>,
) {
  return run(
    box,
    ["project", "add", repo, "--provider", "file", "--alias", alias, ...extra],
    undefined,
    confirm ? { confirm } : {},
  );
}

/** A box whose config folder is a different, empty one but shares the data directory (and so the database). */
function withConfigAt(box: Sandbox, configRepo: string): Sandbox {
  return {
    ...box,
    configRepo,
    env: { ...box.env, env: { ...box.env.env, ARGONYX_CONFIG_REPO: configRepo } },
  };
}

function countRows(dbFile: string): { projects: number; events: number } {
  if (!existsSync(dbFile)) return { projects: 0, events: 0 };
  const db = new DatabaseSync(dbFile);
  try {
    const count = (table: string) =>
      (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
    return { projects: count("projects"), events: count("project_events") };
  } finally {
    db.close();
  }
}

describe("project alias and identity (vibe-arg-19)", () => {
  it("criterion 1: the repository path goes into the project's record and nothing is written to paths.json", async () => {
    const box = await ready();
    const repo = await makeRepo(box.root, "rec");
    expect((await addAs(box, repo, "rec")).exitCode).toBe(0);
    const [record] = (await readProjectList(box.configRepo)).projects;
    expect(resolve(record?.path as string)).toBe(resolve(repo));
    expect(existsSync(legacyPathsFile(box.env))).toBe(false);
  });

  it("criterion 2: a path is registered only when projects.yaml has a record for it, and then nothing changes", async () => {
    const box = await ready();
    const repo = await makeRepo(box.root, "same");
    // A leftover paths.json that names the repository does not make it registered.
    await mkdir(dirname(legacyPathsFile(box.env)), { recursive: true });
    await writeFile(
      legacyPathsFile(box.env),
      JSON.stringify({ projects: { stale: { path: repo } } }),
    );
    expect((await addAs(box, repo, "same")).exitCode).toBe(0);
    const before = await readFile(join(box.configRepo, "projects.yaml"), "utf8");
    const again = await addAs(box, repo, "same");
    expect(again.exitCode).toBe(0);
    expect(again.out).toMatch(/already registered/);
    expect(await readFile(join(box.configRepo, "projects.yaml"), "utf8")).toBe(before);
  });

  it("criterion 4: project add without --alias fails, writes nothing, and says what an alias is", async () => {
    const box = await ready();
    const repo = await makeRepo(box.root, "noalias");
    const { out, exitCode } = await run(box, ["project", "add", repo, "--provider", "file"]);
    expect(exitCode).toBe(1);
    expect(out).toMatch(/--alias is required/);
    expect(out).toContain("projects/<alias>/");
    expect(out).toMatch(/branches/);
    expect((await readProjectList(box.configRepo)).projects).toEqual([]);
    expect(countRows(box.dbFile)).toEqual({ projects: 0, events: 0 });
    expect(await readExclude(repo)).not.toContain(".argonyx/worktrees/");
  });

  it("criterion 5: an alias already in projects.yaml is refused, and so is an invalid one, with nothing written", async () => {
    const box = await ready();
    const a = await makeRepo(box.root, "first");
    const c = await makeRepo(box.root, "third");
    expect((await addAs(box, a, "arg")).exitCode).toBe(0);
    const before = await readFile(join(box.configRepo, "projects.yaml"), "utf8");
    const rows = countRows(box.dbFile);
    for (const bad of ["Bad", "1abc", "a", "toolongalias"]) {
      const r = await addAs(box, c, bad);
      expect(r.exitCode, bad).toBe(1);
      expect(r.out).toMatch(/invalid/);
    }
    const dup = await addAs(box, c, "arg");
    expect(dup.exitCode).toBe(1);
    expect(dup.out).toMatch(/already used/);
    expect(await readFile(join(box.configRepo, "projects.yaml"), "utf8")).toBe(before);
    expect(countRows(box.dbFile)).toEqual(rows);
  });

  it("criterion 6: registration records the repository's root commit in the registered event", async () => {
    const box = await ready();
    const repo = await makeRepo(box.root, "rooted");
    const [root] = await gitFake.rootCommits(repo);
    expect((await addAs(box, repo, "rooted")).exitCode).toBe(0);
    const store = openStore(box.dbFile);
    expect(store.projectByAlias("rooted")?.rootCommit).toBe(root);
    store.close();
  });

  it("criterion 7: init into a new folder and add with the same alias reuses the project_id and changes no database row", async () => {
    const box = await ready();
    const repo = await makeRepo(box.root, "moved", { "go.mod": "module x\n" });
    expect((await addAs(box, repo, "arg")).exitCode).toBe(0);
    const [first] = (await readProjectList(box.configRepo)).projects;
    const rows = countRows(box.dbFile);

    const next = withConfigAt(box, join(box.root, "argonyx-config"));
    expect((await run(next, ["init"])).exitCode).toBe(0);
    expect((await readProjectList(next.configRepo)).projects).toEqual([]);
    const second = await addAs(next, repo, "arg");
    expect(second.exitCode).toBe(0);
    const [moved] = (await readProjectList(next.configRepo)).projects;
    expect(moved?.project_id).toBe(first?.project_id);
    expect(moved?.alias).toBe("arg");
    expect(resolve(moved?.path as string)).toBe(resolve(repo));
    expect(existsSync(join(next.configRepo, "projects", "arg", "settings.yaml"))).toBe(true);
    expect(countRows(box.dbFile)).toEqual(rows);
  });

  it("criterion 8: an alias whose recorded root commit differs from the repository is refused, and nothing is written", async () => {
    const box = await ready();
    const one = await makeRepo(box.root, "one");
    const other = await makeRepo(box.root, "other", { "other.txt": "a different history" });
    expect((await addAs(box, one, "arg")).exitCode).toBe(0);
    const next = withConfigAt(box, join(box.root, "second-config"));
    expect((await run(next, ["init"])).exitCode).toBe(0);
    const rows = countRows(box.dbFile);
    const r = await addAs(next, other, "arg");
    expect(r.exitCode).toBe(1);
    expect(r.out).toMatch(/different project/);
    expect((await readProjectList(next.configRepo)).projects).toEqual([]);
    expect(existsSync(join(next.configRepo, "projects", "arg"))).toBe(false);
    expect(countRows(box.dbFile)).toEqual(rows);
  });

  describe("shallow history (review comment on vibe-arg-19 D3-D5)", () => {
    it("a shallow checkout records no root commit and says identity is unconfirmed", async () => {
      const box = await ready();
      const repo = await makeRepo(box.root, "shallow");
      gitFake.repoAt(repo).shallow = true;
      const r = await addAs(box, repo, "shal");
      expect(r.exitCode).toBe(0);
      expect(r.out).toMatch(/shallow/);
      const store = openStore(box.dbFile);
      expect(store.projectByAlias("shal")?.project.alias).toBe("shal");
      expect(store.projectByAlias("shal")?.rootCommit).toBeUndefined();
      store.close();
    });

    it("a shallow checkout of a project with a recorded root commit goes to the prompt, never to the different-project refusal", async () => {
      const box = await ready();
      const full = await makeRepo(box.root, "full");
      expect((await addAs(box, full, "arg")).exitCode).toBe(0);
      const next = withConfigAt(box, join(box.root, "shallow-config"));
      expect((await run(next, ["init"])).exitCode).toBe(0);
      // Same alias, a checkout whose oldest fetched commit is not the recorded root.
      const clone = await makeRepo(box.root, "clone", { "other.txt": "different oldest commit" });
      gitFake.repoAt(clone).shallow = true;
      const refused = await addAs(next, clone, "arg");
      expect(refused.exitCode).toBe(1);
      expect(refused.out).not.toMatch(/different project/);
      expect(refused.out).toContain("--reuse");
      const rows = countRows(box.dbFile);
      const reused = await addAs(next, clone, "arg", ["--reuse"]);
      expect(reused.exitCode).toBe(0);
      expect((await readProjectList(next.configRepo)).projects[0]?.project_id).toBe(
        (await readProjectList(box.configRepo)).projects[0]?.project_id,
      );
      expect(countRows(box.dbFile)).toEqual(rows);
    });
  });

  describe("criterion 9: an alias in the database with no recorded root commit", () => {
    async function legacy() {
      const box = await ready();
      const store = openStore(box.dbFile);
      store.registerProject({ projectId: "old-id", alias: "taken", name: "Old Name" });
      store.close();
      const repo = await makeRepo(box.root, "legacy");
      return { box, repo };
    }

    it("without confirmation or --reuse it writes nothing and says how to proceed", async () => {
      const { box, repo } = await legacy();
      const before = await readFile(join(box.configRepo, "projects.yaml"), "utf8");
      const rows = countRows(box.dbFile);
      const r = await addAs(box, repo, "taken");
      expect(r.exitCode).toBe(1);
      expect(r.out).toContain("--reuse");
      expect(r.out).toContain("old-id");
      expect(await readFile(join(box.configRepo, "projects.yaml"), "utf8")).toBe(before);
      expect(await readExclude(repo)).not.toContain(".argonyx/worktrees/");
      expect(countRows(box.dbFile)).toEqual(rows);
    });

    it("a declined prompt writes nothing; the prompt shows alias, project_id, name and created date", async () => {
      const { box, repo } = await legacy();
      const asked: string[] = [];
      const r = await addAs(box, repo, "taken", [], async (q) => {
        asked.push(q);
        return false;
      });
      expect(r.exitCode).toBe(1);
      expect(asked).toHaveLength(1);
      for (const part of ["taken", "old-id", "Old Name", String(new Date().getFullYear())]) {
        expect(asked[0]).toContain(part);
      }
      expect((await readProjectList(box.configRepo)).projects).toEqual([]);
    });

    it("an accepted prompt reuses the project_id and changes no database row", async () => {
      const { box, repo } = await legacy();
      const rows = countRows(box.dbFile);
      const r = await addAs(box, repo, "taken", [], async () => true);
      expect(r.exitCode).toBe(0);
      const [record] = (await readProjectList(box.configRepo)).projects;
      expect(record?.project_id).toBe("old-id");
      expect(countRows(box.dbFile)).toEqual(rows);
    });

    it("--reuse confirms without a prompt", async () => {
      const { box, repo } = await legacy();
      const r = await addAs(box, repo, "taken", ["--reuse"], async () => {
        throw new Error("must not prompt");
      });
      expect(r.exitCode).toBe(0);
      expect((await readProjectList(box.configRepo)).projects[0]?.project_id).toBe("old-id");
    });
  });
});

describe("init and a leftover paths.json (vibe-arg-19 criterion 10)", () => {
  it("removes it, reports it, and changes no database row", async () => {
    const box = await sandbox();
    roots.push(box.root);
    await mkdir(dirname(legacyPathsFile(box.env)), { recursive: true });
    await writeFile(legacyPathsFile(box.env), "{}");
    const { out, exitCode } = await run(box, ["init"]);
    expect(exitCode).toBe(0);
    expect(existsSync(legacyPathsFile(box.env))).toBe(false);
    expect(out).toContain(legacyPathsFile(box.env));
    expect(existsSync(box.dbFile)).toBe(false);
  });

  it("clears nothing when the folder already lists projects", async () => {
    const box = await ready();
    const repo = await makeRepo(box.root, "listed");
    expect((await addAs(box, repo, "lst")).exitCode).toBe(0);
    await mkdir(dirname(legacyPathsFile(box.env)), { recursive: true });
    await writeFile(legacyPathsFile(box.env), "{}");
    const rows = countRows(box.dbFile);
    const r = await run(box, ["init"]);
    expect(r.exitCode).toBe(1);
    expect(existsSync(legacyPathsFile(box.env))).toBe(true);
    expect((await readProjectList(box.configRepo)).projects).toHaveLength(1);
    expect(countRows(box.dbFile)).toEqual(rows);
  });
});
