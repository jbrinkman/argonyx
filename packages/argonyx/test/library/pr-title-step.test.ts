import { readdirSync } from "node:fs";
import { join } from "node:path";
import type { TSchema } from "typebox";
import Value from "typebox/value";
import { describe, expect, it } from "vitest";
import type { Step } from "../../src/definitions/schemas.js";
import { LIBRARY_DIR, loadLibrary } from "./support.js";

function flat(steps: Step[], into: Step[] = []): Step[] {
  for (const step of steps) {
    into.push(step);
    if (step.kind === "loop") flat(step.steps, into);
  }
  return into;
}

describe("pr-title step in issue-to-pr (issue arg-101, AC1, AC2, CN2)", () => {
  it("[pr-title] AC1: step pr-title runs the validator between the qa loop and deliver, with no inputs and the pr_changes and schema guards", async () => {
    const { set } = await loadLibrary();
    const workflow = set.workflows.get("issue-to-pr");
    if (!workflow) throw new Error("no issue-to-pr workflow");
    const ids = workflow.steps.map((s) => s.id);
    expect(ids.indexOf("qa")).toBeGreaterThan(-1);
    expect(ids.indexOf("pr-title")).toBe(ids.indexOf("qa") + 1);
    expect(ids.indexOf("deliver")).toBe(ids.indexOf("pr-title") + 1);
    const step = flat(workflow.steps).find((s) => s.id === "pr-title");
    expect(step).toMatchObject({
      kind: "agent",
      agent: "validator",
      guards: { pre: ["pr_changes"], post: ["schema"] },
    });
    expect(step && "inputs" in step).toBe(false);
  });

  it("[pr-title] AC1: deliver's open_pull_request takes its title from pr-title", async () => {
    const { set } = await loadLibrary();
    const deliver = set.workflows.get("issue-to-pr")?.steps.find((s) => s.id === "deliver");
    const actions = (deliver as unknown as { actions: unknown[] }).actions;
    expect(actions).toContainEqual({ name: "open_pull_request", args: { from: "pr-title" } });
  });

  it("[pr-title] AC2: the validator result schema accepts title as an optional string", async () => {
    const { set } = await loadLibrary();
    const result = set.agents.get("validator")?.result as TSchema;
    const props = (result as unknown as { properties: Record<string, unknown> }).properties;
    expect(props.title).toMatchObject({ type: "string" });
    expect((result as unknown as { required: string[] }).required).not.toContain("title");
    expect(Value.Check(result, { status: "pass", summary: "ok", title: "feat: add export" })).toBe(
      true,
    );
    expect(Value.Check(result, { status: "pass", summary: "ok" })).toBe(true);
    expect(Value.Check(result, { status: "pass", summary: "ok", title: 42 })).toBe(false);
  });

  it("[pr-title] AC2: a pass without artifact stays valid", async () => {
    const { set } = await loadLibrary();
    const result = set.agents.get("validator")?.result as TSchema;
    expect(Value.Check(result, { status: "pass", summary: "all criteria met" })).toBe(true);
    expect(Value.Check(result, { status: "fail", summary: "no" })).toBe(false);
  });

  it("[pr-title] AC2: the validator prompt has a PR title mode that names changed_files, the title field and the 72-character limit", async () => {
    const { set } = await loadLibrary();
    const prompt = set.agents.get("validator")?.prompt ?? "";
    expect(prompt).toContain('inputs include "changed_files" and neither "plan" nor "spec"');
    expect(prompt).toContain('"title"');
    expect(prompt).toContain("at most 72 characters");
    expect(prompt).toContain("no commit messages, plan or spec");
  });

  it("[pr-title] CN2: no agent definition was added to the library", async () => {
    const { set } = await loadLibrary();
    const dirs = readdirSync(join(LIBRARY_DIR, "agents"), { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
    expect(dirs).toEqual(["architect", "builder", "documenter", "intake", "validator"]);
    expect([...set.agents.keys()].sort()).toEqual(dirs);
  });
});

describe("architect commit_type wording (issue arg-101, AC3)", () => {
  it("[pr-title] AC3: the architect no longer ties commit_type to the spec-file commit or the PR title", async () => {
    const { set } = await loadLibrary();
    const prompt = set.agents.get("architect")?.prompt ?? "";
    const line = prompt.split("\n").find((l) => l.includes('"commit_type"')) ?? "";
    expect(line).not.toBe("");
    expect(line).not.toMatch(/spec|pull request|PR title|title/i);
  });
});
