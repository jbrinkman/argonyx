import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FsSource } from "../../src/definitions/sources.js";
import { tempDir } from "../db/helpers.js";

function write(root: string, rel: string, content: string): void {
  const full = join(root, rel);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, content);
}

function text(file: { bytes: Uint8Array }): string {
  return Buffer.from(file.bytes).toString("utf8");
}

describe("FsSource (spec 04 R2)", () => {
  it("lists definition names per kind and reads a definition's files, with LF line endings", async () => {
    const root = tempDir();
    write(root, "agents/builder/agent.md", "---\r\nname: builder\r\n---\r\nbody\r\n");
    write(root, "agents/builder/evals/rubric.md", "rubric\n");
    write(root, "agents/planner/agent.md", "x");
    write(root, "skills/tdd/SKILL.md", "skill");
    write(root, "workflows/default/workflow.yaml", "name: default\n");
    const source = new FsSource(root);
    expect(await source.list("agent")).toEqual(["builder", "planner"]);
    expect(await source.list("skill")).toEqual(["tdd"]);
    expect(await source.list("workflow")).toEqual(["default"]);
    const files = await source.readDir("agent", "builder");
    expect(files.map((f) => f.path)).toEqual(["agent.md", "evals/rubric.md"]);
    expect(text(files[0] as { bytes: Uint8Array })).toBe("---\nname: builder\n---\nbody\n");
  });

  it("lists nothing for a missing root or kind directory", async () => {
    const source = new FsSource(join(tempDir(), "absent"));
    expect(await source.list("agent")).toEqual([]);
  });
});
