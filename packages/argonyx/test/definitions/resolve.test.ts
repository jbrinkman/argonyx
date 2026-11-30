import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { loadDefinitions, plannableAgents } from "../../src/definitions/resolve.js";
import { FsSource, GitRefSource } from "../../src/definitions/sources.js";
import { agentMd, layerDir, libraryYaml, put, skillMd } from "./fixtures.js";

function builtIn(): string {
  const root = layerDir();
  put(root, "library.yaml", libraryYaml(1));
  return root;
}

async function load(layers: { project?: string; user?: string; builtIn: string }, version = 1) {
  return loadDefinitions({
    ...(layers.project ? { project: new FsSource(layers.project) } : {}),
    ...(layers.user ? { user: new FsSource(layers.user) } : {}),
    builtIn: new FsSource(layers.builtIn),
    expectedLibrarySchemaVersion: version,
  });
}

describe("loadDefinitions layering (spec 04 R3, D3)", () => {
  it("lets a project definition override a same-named user definition, which overrides a built-in", async () => {
    const b = builtIn();
    const u = layerDir();
    const p = layerDir();
    put(b, "agents/builder/agent.md", agentMd("builder", { prompt: "built-in prompt" }));
    put(u, "agents/builder/agent.md", agentMd("builder", { prompt: "user prompt" }));
    put(p, "agents/builder/agent.md", agentMd("builder", { prompt: "project prompt" }));

    const all = await load({ project: p, user: u, builtIn: b });
    expect(all.set.agents.get("builder")?.provenance.layer).toBe("project");
    expect(all.set.agents.get("builder")?.prompt.trim()).toBe("project prompt");

    const noProject = await load({ user: u, builtIn: b });
    expect(noProject.set.agents.get("builder")?.provenance.layer).toBe("user");

    const onlyBuiltIn = await load({ builtIn: b });
    expect(onlyBuiltIn.set.agents.get("builder")?.provenance.layer).toBe("built_in");
  });

  it("merges different names across layers and per kind", async () => {
    const b = builtIn();
    const p = layerDir();
    put(b, "agents/a/agent.md", agentMd("a"));
    put(b, "skills/tdd/SKILL.md", skillMd("tdd"));
    put(p, "agents/c/agent.md", agentMd("c"));
    put(p, "workflows/w/workflow.yaml", "name: w\nsteps:\n  - id: s\n    agent: a\n");
    const { set } = await load({ project: p, builtIn: b });
    expect([...set.agents.keys()].sort()).toEqual(["a", "c"]);
    expect([...set.skills.keys()]).toEqual(["tdd"]);
    expect([...set.workflows.keys()]).toEqual(["w"]);
    expect(set.skills.get("tdd")?.body.trim()).toBe("Skill body.");
  });

  it("records provenance: layer, locator, and both hashes", async () => {
    const b = builtIn();
    put(b, "agents/a/agent.md", agentMd("a"));
    const { set } = await load({ builtIn: b });
    const provenance = set.agents.get("a")?.provenance;
    expect(provenance?.layer).toBe("built_in");
    expect(provenance?.locator).toContain("agents");
    expect(provenance?.contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(provenance?.statusHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("changes an agent's status_hash and not its content_hash when a referenced skill changes", async () => {
    const make = async (skillBody: string) => {
      const b = builtIn();
      put(b, "agents/a/agent.md", agentMd("a", { skills: ["tdd"] }));
      put(b, "skills/tdd/SKILL.md", skillMd("tdd", skillBody));
      return (await load({ builtIn: b })).set.agents.get("a")?.provenance;
    };
    const one = await make("v1");
    const two = await make("v2");
    expect(two?.contentHash).toBe(one?.contentHash);
    expect(two?.statusHash).not.toBe(one?.statusHash);
  });

  it("changes a workflow's status_hash when a referenced agent changes", async () => {
    const make = async (prompt: string) => {
      const b = builtIn();
      put(b, "agents/a/agent.md", agentMd("a", { prompt }));
      put(b, "workflows/w/workflow.yaml", "name: w\nsteps:\n  - id: s\n    agent: a\n");
      return (await load({ builtIn: b })).set.workflows.get("w")?.provenance;
    };
    const one = await make("one");
    const two = await make("two");
    expect(two?.contentHash).toBe(one?.contentHash);
    expect(two?.statusHash).not.toBe(one?.statusHash);
  });

  it("records the user library's commit SHA when it is read through git", async () => {
    const b = builtIn();
    const repo = layerDir();
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
    git("init", "-q", "-b", "main");
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "t");
    git("config", "commit.gpgsign", "false");
    put(repo, "agents/u/agent.md", agentMd("u"));
    git("add", "-A");
    git("commit", "-q", "-m", "init");
    const loaded = await loadDefinitions({
      user: new GitRefSource({ repoPath: repo, ref: "main" }),
      builtIn: new FsSource(b),
      expectedLibrarySchemaVersion: 1,
    });
    const sha = git("rev-parse", "main");
    expect(loaded.set.libraryCommitSha).toBe(sha);
    expect(loaded.set.agents.get("u")?.provenance.commitSha).toBe(sha);
    expect(loaded.set.agents.get("u")?.provenance.layer).toBe("user");
  });
});

describe("loadDefinitions library version (R6, D10)", () => {
  it("returns a fatal problem with the restart message on a schema_version mismatch", async () => {
    const b = layerDir();
    put(b, "library.yaml", libraryYaml(2));
    const { report } = await load({ builtIn: b }, 1);
    const problem = report.problems.find((p) => p.code === "library_version_mismatch");
    expect(problem?.fatal).toBe(true);
    expect(problem?.message).toMatch(/restart Argonyx/i);
  });

  it("returns a fatal problem when library.yaml has no schema_version", async () => {
    const b = layerDir();
    put(b, "library.yaml", "other: 1\n");
    const { report } = await load({ builtIn: b });
    expect(report.problems.some((p) => p.fatal === true)).toBe(true);
  });

  it("accepts a matching version", async () => {
    const { report } = await load({ builtIn: builtIn() });
    expect(report.problems).toEqual([]);
  });
});

describe("loadDefinitions problems (R1, D11)", () => {
  it("does not let one bad file prevent other files from loading", async () => {
    const b = builtIn();
    put(b, "agents/good/agent.md", agentMd("good"));
    put(b, "agents/nofront/agent.md", "no front matter here\n");
    put(b, "agents/badyaml/agent.md", "---\nname: [unclosed\n---\nbody\n");
    put(b, "agents/notools/agent.md", agentMd("notools", { tools: "none" }));
    put(b, "workflows/broken/workflow.yaml", "steps: 3\n");
    put(b, "skills/emptydir/README.md", "no SKILL.md\n");
    const { set, report } = await load({ builtIn: b });
    expect([...set.agents.keys()]).toEqual(["good"]);
    expect(report.problems.length).toBeGreaterThanOrEqual(5);
    for (const problem of report.problems) {
      expect(problem.locator).toContain("built_in");
    }
    expect(
      report.problems.some((p) => p.locator.includes("notools") && p.message.includes("tools")),
    ).toBe(true);
  });

  it("loads a definition saved with a UTF-8 BOM instead of reporting missing_front_matter (review nit)", async () => {
    const b = builtIn();
    put(b, "agents/bom/agent.md", `﻿${agentMd("bom")}`);
    const { set, report } = await load({ builtIn: b });
    expect([...set.agents.keys()]).toEqual(["bom"]);
    expect(report.problems.map((p) => p.code)).not.toContain("missing_front_matter");
  });

  it("reports unknown front-matter keys as warnings with a locator", async () => {
    const b = builtIn();
    put(b, "agents/a/agent.md", agentMd("a", { extra: "flavor: mint" }));
    const { set, report } = await load({ builtIn: b });
    expect(set.agents.has("a")).toBe(true);
    expect(
      report.warnings.some((w) => w.message.includes("flavor") && w.locator.includes("a")),
    ).toBe(true);
    expect(report.problems).toEqual([]);
  });

  it("reports a name that differs from its directory name and skips the definition (review)", async () => {
    const b = builtIn();
    put(b, "agents/foo/agent.md", agentMd("bar"));
    put(b, "agents/ok/agent.md", agentMd("ok"));
    put(b, "skills/s1/SKILL.md", skillMd("other"));
    put(b, "workflows/wf/workflow.yaml", "name: different\nsteps:\n  - id: s\n    agent: ok\n");
    const { set, report } = await load({ builtIn: b });
    expect([...set.agents.keys()]).toEqual(["ok"]);
    expect(set.skills.size).toBe(0);
    expect(set.workflows.size).toBe(0);
    const mismatches = report.problems.filter((p) => p.code === "name_directory_mismatch");
    expect(mismatches).toHaveLength(3);
    expect(mismatches.some((p) => p.message.includes('"foo"') && p.message.includes('"bar"'))).toBe(
      true,
    );
  });

  it("lets a lower layer's definition take over when a higher layer's name mismatches its directory (review)", async () => {
    const b = builtIn();
    const p = layerDir();
    put(b, "agents/foo/agent.md", agentMd("foo", { prompt: "built-in prompt" }));
    put(p, "agents/foo/agent.md", agentMd("bar"));
    const { set, report } = await load({ project: p, builtIn: b });
    expect(set.agents.get("foo")?.provenance.layer).toBe("built_in");
    expect(report.problems.some((x) => x.code === "name_directory_mismatch")).toBe(true);
  });
});

describe("builtInLibraryHash and plannableAgents (R3, R8)", () => {
  it("hashes the built-in files and changes when one changes", async () => {
    const b = builtIn();
    put(b, "agents/a/agent.md", agentMd("a"));
    const one = (await load({ builtIn: b })).set.builtInLibraryHash;
    expect(one).toMatch(/^[0-9a-f]{64}$/);
    expect((await load({ builtIn: b })).set.builtInLibraryHash).toBe(one);
    put(b, "agents/a/agent.md", agentMd("a", { prompt: "changed" }));
    expect((await load({ builtIn: b })).set.builtInLibraryHash).not.toBe(one);
  });

  it("lists plannable agents sorted by name with their descriptions", async () => {
    const b = builtIn();
    put(b, "agents/zed/agent.md", agentMd("zed", { plannable: true }));
    put(b, "agents/alpha/agent.md", agentMd("alpha", { plannable: true }));
    put(b, "agents/hidden/agent.md", agentMd("hidden"));
    const { set } = await load({ builtIn: b });
    expect(plannableAgents(set)).toEqual([
      { name: "alpha", description: "alpha agent" },
      { name: "zed", description: "zed agent" },
    ]);
  });
});
