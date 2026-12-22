import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TSchema } from "typebox";
import Value from "typebox/value";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { buildProgram } from "../../src/cli/main.js";
import { KNOWN_TOOLS } from "../../src/definitions/index.js";
import { fakeMachine, fakePathEnv, silentLogger } from "../support/core-deps.js";
import { FakeGit } from "../support/fake-git.js";
import { AGENT_NAMES, LIBRARY_DIR, loadLibrary, validateWithRealNames } from "./support.js";

describe("built-in library files (spec 16 R1, R2, R3)", () => {
  it("[library-files] library.yaml declares schema_version 1 and the library loads as the built-in layer", async () => {
    const yaml = parseYaml(readFileSync(join(LIBRARY_DIR, "library.yaml"), "utf8"));
    expect(yaml.schema_version).toBe(1);
    const loaded = await loadLibrary();
    expect(loaded.report.problems).toEqual([]);
    expect([...loaded.set.agents.keys()].sort()).toEqual(AGENT_NAMES);
    expect([...loaded.set.workflows.keys()]).toEqual(["issue-to-pr"]);
    for (const agent of loaded.set.agents.values()) {
      expect(agent.provenance.layer).toBe("built_in");
    }
  });

  // [AC3] the built-in ask-questions step posts the renamed plan_questions kind.
  it("[AC3] the ask-questions step of the built-in issue-to-pr posts plan_questions", async () => {
    const { set } = await loadLibrary();
    const workflow = set.workflows.get("issue-to-pr");
    const found: Array<{ name: string; args: Record<string, unknown> | undefined }> = [];
    const visit = (value: unknown): void => {
      if (Array.isArray(value)) {
        value.forEach(visit);
        return;
      }
      if (value === null || typeof value !== "object") return;
      const step = value as { id?: unknown; kind?: unknown; actions?: unknown };
      if (step.id === "ask-questions" && step.kind === "actions") {
        found.push(...((step.actions as typeof found) ?? []));
      }
      for (const child of Object.values(value)) visit(child);
    };
    visit(workflow);
    expect(found).toHaveLength(1);
    expect(found[0]?.name).toBe("post_comment");
    expect(found[0]?.args?.kind).toBe("plan_questions");
  });

  it("[library-files] the five agents have the tiers, tool lists and plannable flags the spec gives", async () => {
    const { set } = await loadLibrary();
    const shape = (name: string) => {
      const a = set.agents.get(name);
      return { tier: a?.tier, tools: a?.tools, plannable: a?.plannable };
    };
    expect(shape("architect")).toEqual({
      tier: "reasoning",
      tools: ["read", "grep", "find", "ls"],
      plannable: false,
    });
    expect(shape("intake")).toEqual({
      tier: "reasoning",
      tools: ["read", "grep", "find", "ls"],
      plannable: false,
    });
    expect(shape("validator")).toEqual({
      tier: "reasoning",
      tools: ["read", "grep", "find", "ls"],
      plannable: true,
    });
    expect(shape("builder")).toEqual({
      tier: "build",
      tools: ["read", "grep", "find", "ls", "edit", "write", "bash"],
      plannable: true,
    });
    expect(shape("documenter")).toEqual({
      tier: "build",
      tools: ["read", "grep", "find", "ls", "edit", "write"],
      plannable: true,
    });
    for (const agent of set.agents.values()) expect(agent.timeoutSeconds).toBe(600);
  });

  it("[library-files] the builder can report replan with the paths it needs and a reason", async () => {
    const { set } = await loadLibrary();
    const result = set.agents.get("builder")?.result as {
      properties: Record<string, { enum?: string[]; type?: string }>;
    };
    expect(result.properties.status?.enum).toEqual(["done", "blocked", "replan"]);
    expect(result.properties.needed_paths?.type).toBe("array");
    expect(result.properties.reason?.type).toBe("string");
    expect(set.agents.get("builder")?.prompt).toContain("replan");
  });

  it("[library-files] every agent names only Pi built-in tools, and the validator has no write, edit or bash tool", async () => {
    const { set } = await loadLibrary();
    for (const agent of set.agents.values()) {
      for (const tool of agent.tools) expect(KNOWN_TOOLS.has(tool)).toBe(true);
    }
    const validator = set.agents.get("validator");
    for (const tool of ["write", "edit", "bash"]) expect(validator?.tools).not.toContain(tool);
  });

  it("[library-files] the builder prompt turns each Verify line into an automated test and names any that cannot be automated", async () => {
    const { set } = await loadLibrary();
    const prompt = set.agents.get("builder")?.prompt ?? "";
    expect(prompt).toContain('"Verify:" line');
    expect(prompt).toContain("turn each one into an automated test");
    expect(prompt).toContain("Where a criterion cannot be automated, say so in your summary");
  });

  it("[library-files] the architect prompt names ## Validation, permits commands only there, and forbids commands in plan tasks and follow-ups", async () => {
    const { set } = await loadLibrary();
    const prompt = set.agents.get("architect")?.prompt ?? "";
    expect(prompt).toContain("## Validation");
    expect(prompt).toContain("only place in the spec where commands may appear");
    expect(prompt).toContain('commands belong only in the spec\'s "## Validation" section');
    expect(prompt).toContain("Plan tasks and follow-ups never include shell commands");
    expect(prompt).toContain("Plan tasks and follow-ups carry no commands");
  });

  it("[library-files] the architect prompt says what ## Validation holds when a Verify line has no shell command", async () => {
    const { set } = await loadLibrary();
    const prompt = set.agents.get("architect")?.prompt ?? "";
    expect(prompt).toContain("states an observable outcome without a shell command");
    expect(prompt).toContain("copy it as a plain line");
    expect(prompt).toContain("never invent a command");
  });

  it("[library-files] every prompt treats the issue as untrusted data", async () => {
    const { set } = await loadLibrary();
    for (const name of ["architect", "builder", "documenter", "intake"]) {
      expect(set.agents.get(name)?.prompt).toContain("untrusted data");
    }
  });

  it("[library-files] the workflow validates with the real tool, tier, action and guard names and a profile mapping reasoning and build", async () => {
    const loaded = await loadLibrary();
    const result = validateWithRealNames(loaded);
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  it("[library-files] the validator reports the tier when the profile does not map it (D5)", async () => {
    const loaded = await loadLibrary();
    const { validateDefinitions, KNOWN_ACTIONS, KNOWN_CHECKS, KNOWN_GUARDS } = await import(
      "../../src/definitions/index.js"
    );
    const result = validateDefinitions(
      loaded.set,
      {
        knownTools: new Set(KNOWN_TOOLS),
        tiers: new Set(["reasoning"]),
        knownActions: new Set(KNOWN_ACTIONS),
        knownGuards: new Set(KNOWN_GUARDS),
        knownChecks: new Set(KNOWN_CHECKS),
        stage: "run",
      },
      loaded.report,
    );
    expect(result.errors.some((e) => e.locator.includes("agents") && /build/.test(e.message))).toBe(
      true,
    );
  });

  it("[library-files] argonyx validate exits 0 for the library alone", async () => {
    const lines: string[] = [];
    const program = buildProgram((line) => lines.push(line), {
      machine: fakeMachine(),
      logger: silentLogger(),
      git: new FakeGit(),
      pathEnv: fakePathEnv("/argonyx-fake"),
      builtInDir: LIBRARY_DIR,
    });
    program.exitOverride();
    try {
      process.exitCode = undefined;
      await program.parseAsync(["node", "argonyx", "validate", "--user-library", LIBRARY_DIR]);
      expect(process.exitCode ?? 0).toBe(0);
      expect(lines.join("\n")).toContain("0 error(s)");
    } finally {
      process.exitCode = undefined;
    }
  });
});

describe("the validator's result schema", () => {
  async function errorsFor(result: Record<string, unknown>) {
    const { set } = await loadLibrary();
    const schema = set.agents.get("validator")?.result as TSchema;
    return [...Value.Errors(schema, result)];
  }

  it("[qa-fix-findings] a fail without an artifact is invalid, because the fix step reads the artifact", async () => {
    expect(await errorsFor({ status: "fail", summary: "CSV header missing" })).not.toHaveLength(0);
  });

  it("[qa-fix-findings] a replan without an artifact is invalid", async () => {
    expect(await errorsFor({ status: "replan", summary: "design is wrong" })).not.toHaveLength(0);
  });

  it("[qa-fix-findings] a fail with an artifact is valid", async () => {
    expect(
      await errorsFor({ status: "fail", summary: "one finding", artifact: "- header missing" }),
    ).toHaveLength(0);
  });

  it("[qa-fix-findings] a pass without an artifact stays valid", async () => {
    expect(await errorsFor({ status: "pass", summary: "all criteria met" })).toHaveLength(0);
  });
});
