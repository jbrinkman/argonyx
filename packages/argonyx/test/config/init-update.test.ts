import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseLibraryLock } from "../../src/config/library-lock.js";
import { acquireWatchLock } from "../../src/watcher/lock.js";
import { removeDir } from "../support/providers/file-support.js";
import { run, sandbox } from "./cli-helpers.js";

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) await removeDir(roots.pop() as string);
});

const AGENT = (extra = "") =>
  `---\nname: alpha\ndescription: Does alpha things.\ntier: build\ntools: [read]\n---\nYou are alpha.${extra}\n`;

/** A built-in library with one agent, one skill and one workflow. */
async function fixtureLibrary(root: string): Promise<string> {
  const dir = join(root, "builtin");
  await mkdir(join(dir, "agents", "alpha"), { recursive: true });
  await mkdir(join(dir, "skills", "sk", "evals"), { recursive: true });
  await mkdir(join(dir, "workflows", "flow"), { recursive: true });
  await writeFile(join(dir, "library.yaml"), "schema_version: 1\ndescription: test\n");
  await writeFile(join(dir, "agents", "alpha", "agent.md"), AGENT());
  await writeFile(
    join(dir, "skills", "sk", "SKILL.md"),
    "---\nname: sk\ndescription: A skill.\n---\nBody.\n",
  );
  await writeFile(join(dir, "skills", "sk", "evals", "rubric.md"), "rubric\n");
  await writeFile(join(dir, "workflows", "flow", "workflow.yaml"), "name: flow\nsteps: []\n");
  return dir;
}

async function setup() {
  const box = await sandbox();
  roots.push(box.root);
  const builtIn = await fixtureLibrary(box.root);
  const go = (args: string[]) => run(box, args, undefined, { builtInDir: builtIn });
  return { box, builtIn, go };
}

async function snapshot(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const walk = async (rel: string): Promise<void> => {
    for (const e of await readdir(join(dir, rel), { withFileTypes: true })) {
      const next = rel === "" ? e.name : `${rel}/${e.name}`;
      if (e.isDirectory()) await walk(next);
      else out[next] = await readFile(join(dir, next), "utf8");
    }
  };
  await walk("");
  return out;
}

async function lockOf(configDir: string) {
  return parseLibraryLock(await readFile(join(configDir, "library.lock.yaml"), "utf8")).lock;
}

describe("init copies the built-in library (vibe-arg-18 criterion 6)", () => {
  it("creates the folder with a copy of every built-in, a fork record in each, and a lock with both hashes", async () => {
    const { box, go } = await setup();
    const { exitCode } = await go(["init"]);
    expect(exitCode).toBe(0);
    const names = (await readdir(box.configRepo)).sort();
    expect(names).toEqual(
      [
        "agents",
        "library.lock.yaml",
        "projects",
        "projects.yaml",
        "settings.yaml",
        "skills",
        "workflows",
      ].sort(),
    );
    const agent = await readFile(join(box.configRepo, "agents", "alpha", "agent.md"), "utf8");
    expect(agent).toMatch(
      /forked_from:\n {2}name: alpha\n {2}layer: built_in\n {2}content_hash: [0-9a-f]{64}\n/,
    );
    expect(agent).toContain("You are alpha.");
    expect(
      await readFile(join(box.configRepo, "workflows", "flow", "workflow.yaml"), "utf8"),
    ).toMatch(/^forked_from:/m);
    expect(await readFile(join(box.configRepo, "skills", "sk", "evals", "rubric.md"), "utf8")).toBe(
      "rubric\n",
    );
    const lock = await lockOf(box.configRepo);
    expect(lock.map((e) => `${e.kind}/${e.name}`)).toEqual([
      "agent/alpha",
      "skill/sk",
      "workflow/flow",
    ]);
    for (const e of lock) {
      expect(e.upstream_hash).toMatch(/^[0-9a-f]{64}$/);
      expect(e.installed_hash).toMatch(/^[0-9a-f]{64}$/);
      // The copy carries forked_from, so it differs from the built-in it came from.
      expect(e.installed_hash).not.toBe(e.upstream_hash);
    }
    const fork = agent.match(/content_hash: ([0-9a-f]{64})/)?.[1];
    expect(fork).toBe(lock.find((e) => e.name === "alpha")?.upstream_hash);
  });

  it("update list reports nothing as needing action right after init and writes nothing", async () => {
    const { box, go } = await setup();
    await go(["init"]);
    const before = await snapshot(box.configRepo);
    const { out, exitCode } = await go(["update", "list"]);
    expect(exitCode).toBe(0);
    expect(out).toMatch(/up to date|nothing/i);
    expect(await snapshot(box.configRepo)).toEqual(before);
  });
});

describe("update list and update (vibe-arg-18 criteria 6 and 7)", () => {
  async function diverged() {
    const ctx = await setup();
    await ctx.go(["init"]);
    // Operator edits the skill; the built-in agent and the skill both change upstream.
    await writeFile(
      join(ctx.box.configRepo, "skills", "sk", "SKILL.md"),
      "---\nname: sk\ndescription: Mine.\n---\nMine.\n",
    );
    await writeFile(
      join(ctx.builtIn, "skills", "sk", "SKILL.md"),
      "---\nname: sk\ndescription: Theirs.\n---\nTheirs.\n",
    );
    await writeFile(join(ctx.builtIn, "agents", "alpha", "agent.md"), AGENT(" Now better."));
    // The operator edits the workflow only; upstream did not change it.
    await writeFile(
      join(ctx.box.configRepo, "workflows", "flow", "workflow.yaml"),
      "name: flow\nsteps: []\n# mine\n",
    );
    return ctx;
  }

  it("update list prints each definition that is not current with its state and the files that differ, and writes nothing", async () => {
    const { box, go } = await diverged();
    const before = await snapshot(box.configRepo);
    const { out, exitCode } = await go(["update", "list"]);
    expect(exitCode).toBe(0);
    expect(out).toMatch(/agent\/alpha\s+update available/);
    expect(out).toMatch(/skill\/sk\s+conflict/);
    expect(out).toContain("SKILL.md");
    expect(out).toMatch(/workflow\/flow\s+modified/);
    expect(await snapshot(box.configRepo)).toEqual(before);
    const json = JSON.parse((await go(["update", "list", "--json"])).out) as Array<{
      kind: string;
      name: string;
      state: string;
    }>;
    expect(json.find((r) => r.name === "sk")?.state).toBe("conflict");
  });

  it("update applies only what is safe, leaves modified and conflicting definitions alone, and prints conflicts before writing", async () => {
    const { box, go } = await diverged();
    const before = await snapshot(box.configRepo);
    const { out, exitCode } = await go(["update"]);
    expect(exitCode).toBe(0);
    const after = await snapshot(box.configRepo);
    expect(after["agents/alpha/agent.md"]).toContain("Now better.");
    expect(after["skills/sk/SKILL.md"]).toBe(before["skills/sk/SKILL.md"]);
    expect(after["workflows/flow/workflow.yaml"]).toBe(before["workflows/flow/workflow.yaml"]);
    expect(out).toMatch(/updated agent\/alpha/);
    expect(out.indexOf("conflict")).toBeGreaterThanOrEqual(0);
    expect(out.indexOf("conflict")).toBeLessThan(out.indexOf("updated agent/alpha"));
    // The update brought alpha current: the copy still records the fork.
    expect(after["agents/alpha/agent.md"]).toMatch(/forked_from:/);
    const again = (await go(["update", "list"])).out;
    expect(again).not.toMatch(/agent\/alpha/);
  });

  it("update restores a missing definition and copies a new built-in", async () => {
    const { box, builtIn, go } = await setup();
    await go(["init"]);
    await removeDir(join(box.configRepo, "agents", "alpha"));
    await mkdir(join(builtIn, "agents", "beta"), { recursive: true });
    await writeFile(join(builtIn, "agents", "beta", "agent.md"), AGENT().replace("alpha", "beta"));
    const { out } = await go(["update"]);
    expect(out).toMatch(/restored agent\/alpha/);
    expect(out).toMatch(/added agent\/beta/);
    expect((await readdir(join(box.configRepo, "agents"))).sort()).toEqual(["alpha", "beta"]);
  });

  it("--take-upstream replaces one conflicting definition and keeps the old copy under the backup folder", async () => {
    const { box, go } = await diverged();
    const { exitCode } = await go(["update", "skill/sk", "--take-upstream"]);
    expect(exitCode).toBe(0);
    expect(await readFile(join(box.configRepo, "skills", "sk", "SKILL.md"), "utf8")).toContain(
      "Theirs.",
    );
    const stamps = await readdir(join(box.configRepo, ".backup"));
    expect(stamps).toHaveLength(1);
    const kept = await readFile(
      join(box.configRepo, ".backup", stamps[0] as string, "skills", "sk", "SKILL.md"),
      "utf8",
    );
    expect(kept).toContain("Mine.");
    expect((await go(["update", "list"])).out).not.toMatch(/skill\/sk/);
  });

  it("--keep-mine records the current built-in as the new base so the conflict stops", async () => {
    const { box, go } = await diverged();
    const mine = await readFile(join(box.configRepo, "skills", "sk", "SKILL.md"), "utf8");
    expect((await go(["update", "skill/sk", "--keep-mine"])).exitCode).toBe(0);
    expect(await readFile(join(box.configRepo, "skills", "sk", "SKILL.md"), "utf8")).toBe(mine);
    expect((await go(["update", "list"])).out).not.toMatch(/skill\/sk\s+conflict/);
  });

  it("--keep-mine leaves the copy modified, so a later built-in change is a conflict and update never overwrites it", async () => {
    const { box, builtIn, go } = await diverged();
    const mine = await readFile(join(box.configRepo, "skills", "sk", "SKILL.md"), "utf8");
    await go(["update", "skill/sk", "--keep-mine"]);
    expect((await go(["update", "list"])).out).toMatch(/skill\/sk\s+modified/);
    await writeFile(
      join(builtIn, "skills", "sk", "SKILL.md"),
      "---\nname: sk\ndescription: Again.\n---\nAgain.\n",
    );
    expect((await go(["update", "list"])).out).toMatch(/skill\/sk\s+conflict/);
    await go(["update"]);
    expect(await readFile(join(box.configRepo, "skills", "sk", "SKILL.md"), "utf8")).toBe(mine);
  });

  it("--keep-mine resolves an operator-made definition that has a built-in's name but no lock entry, and keeps it", async () => {
    const { box, builtIn, go } = await setup();
    // No init: the config folder holds only the operator's own skill, named like a built-in.
    await mkdir(join(box.configRepo, "skills", "sk"), { recursive: true });
    const mineText = "---\nname: sk\ndescription: Mine.\n---\nMine.\n";
    await writeFile(join(box.configRepo, "skills", "sk", "SKILL.md"), mineText);
    expect((await go(["update", "list"])).out).toMatch(/skill\/sk\s+conflict/);
    const { out, exitCode } = await go(["update", "skill/sk", "--keep-mine"]);
    expect(exitCode).toBe(0);
    expect(out).not.toMatch(/Nothing to update/);
    expect(await readFile(join(box.configRepo, "skills", "sk", "SKILL.md"), "utf8")).toBe(mineText);
    expect((await go(["update", "list"])).out).not.toMatch(/skill\/sk\s+conflict/);
    // Edit detection is kept: a later built-in change is a conflict, never a silent overwrite.
    await writeFile(
      join(builtIn, "skills", "sk", "SKILL.md"),
      "---\nname: sk\ndescription: Again.\n---\nAgain.\n",
    );
    expect((await go(["update", "list"])).out).toMatch(/skill\/sk\s+conflict/);
  });

  it("a safe update keeps the operator's edit to a copied eval and still delivers new built-in evals", async () => {
    const { box, builtIn, go } = await setup();
    await go(["init"]);
    const rubric = join(box.configRepo, "skills", "sk", "evals", "rubric.md");
    await writeFile(rubric, "my rubric\n");
    // The built-in changes, so the copy (SKILL.md untouched) is `update available`.
    await writeFile(
      join(builtIn, "skills", "sk", "SKILL.md"),
      "---\nname: sk\ndescription: A skill.\n---\nBody v2.\n",
    );
    await writeFile(join(builtIn, "skills", "sk", "evals", "rubric.md"), "upstream rubric v2\n");
    await mkdir(join(builtIn, "skills", "sk", "evals", "cases"), { recursive: true });
    await writeFile(join(builtIn, "skills", "sk", "evals", "cases", "one.md"), "case\n");
    expect((await go(["update"])).exitCode).toBe(0);
    expect(await readFile(join(box.configRepo, "skills", "sk", "SKILL.md"), "utf8")).toContain(
      "Body v2.",
    );
    expect(await readFile(rubric, "utf8")).toBe("my rubric\n");
    expect(
      await readFile(join(box.configRepo, "skills", "sk", "evals", "cases", "one.md"), "utf8"),
    ).toBe("case\n");
  });

  it("a flag on a definition that is not a conflict exits 1 and changes nothing", async () => {
    const { box, go } = await diverged();
    const before = await snapshot(box.configRepo);
    const { exitCode } = await go(["update", "agent/alpha", "--take-upstream"]);
    expect(exitCode).toBe(1);
    expect(await snapshot(box.configRepo)).toEqual(before);
  });

  it("names a definition that does not exist as an error and changes nothing", async () => {
    const { box, go } = await diverged();
    const before = await snapshot(box.configRepo);
    const { out, exitCode } = await go(["update", "agent/nope"]);
    expect(exitCode).toBe(1);
    expect(out).toContain("agent/nope");
    expect(await snapshot(box.configRepo)).toEqual(before);
  });

  it("refuses to run while the watch lock is held", async () => {
    const { box, go } = await diverged();
    const before = await snapshot(box.configRepo);
    const dataDir = join(box.root, "data", "argonyx");
    const lock = await acquireWatchLock(dataDir);
    try {
      const { out, exitCode } = await go(["update"]);
      expect(exitCode).toBe(1);
      expect(out).toMatch(/stop/i);
      expect(await snapshot(box.configRepo)).toEqual(before);
    } finally {
      if (lock.ok) await lock.release();
    }
  });

  it("on a config folder with no lock file copies every built-in", async () => {
    const { box, go } = await setup();
    await mkdir(box.configRepo, { recursive: true });
    await writeFile(join(box.configRepo, "settings.yaml"), "");
    const { exitCode } = await go(["update"]);
    expect(exitCode).toBe(0);
    expect((await lockOf(box.configRepo)).map((e) => e.name)).toEqual(["alpha", "sk", "flow"]);
    expect((await readdir(join(box.configRepo, "agents"))).sort()).toEqual(["alpha"]);
  });

  it("never replaces a definition the operator made themselves under a built-in's name", async () => {
    const { box, go } = await setup();
    await mkdir(join(box.configRepo, "agents", "alpha"), { recursive: true });
    await writeFile(join(box.configRepo, "settings.yaml"), "");
    await writeFile(join(box.configRepo, "agents", "alpha", "agent.md"), "mine\n");
    const { out } = await go(["update"]);
    expect(out).toMatch(/conflict/);
    expect(await readFile(join(box.configRepo, "agents", "alpha", "agent.md"), "utf8")).toBe(
      "mine\n",
    );
  });
});
