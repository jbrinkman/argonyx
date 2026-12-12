import { join, resolve } from "node:path";
import { expect, test } from "vitest";
import { makeToolPolicy, scopedToolPolicy } from "../../src/guards/tool-policy.js";

const root = resolve("/work/tree");
const call = (toolName: string, path?: string) => ({
  toolCallId: "c",
  toolName,
  input: path === undefined ? {} : { path },
});
const policy = makeToolPolicy({
  worktreePath: root,
  protectedPaths: [".github/**", "secrets/**"],
  taskScope: ["src/**"],
});

test("[tool-policy] an in-scope write passes", () => {
  expect(policy(call("write", "src/a.ts"))).toEqual({ allow: true });
  expect(policy(call("edit", join(root, "src", "b.ts")))).toEqual({ allow: true });
});

test("[tool-policy] a write to a protected path is denied with a reason", () => {
  const d = policy(call("write", ".github/workflows/ci.yml"));
  expect(d).toMatchObject({ allow: false });
  expect(JSON.stringify(d)).toContain("protected");
});

test("[tool-policy] a write outside the task scope is denied with a reason", () => {
  const d = policy(call("edit", "docs/readme.md"));
  expect(d).toMatchObject({ allow: false });
  expect(JSON.stringify(d)).toContain("task scope");
});

test("[tool-policy] path traversal and absolute paths outside the worktree are denied", () => {
  expect(policy(call("write", "../outside.ts"))).toMatchObject({ allow: false });
  expect(policy(call("write", "src/../../outside.ts"))).toMatchObject({ allow: false });
  expect(policy(call("write", resolve("/etc/passwd")))).toMatchObject({ allow: false });
  expect(policy(call("write", ".."))).toMatchObject({ allow: false });
});

test("[tool-policy] a file whose name starts with two dots is inside the worktree", () => {
  const open = makeToolPolicy({ worktreePath: root, protectedPaths: [] });
  expect(open(call("write", "..notes.txt"))).toEqual({ allow: true });
});

test("[tool-policy] other tools pass, and a write without a path is denied", () => {
  expect(policy(call("read", "../../etc/passwd"))).toEqual({ allow: true });
  expect(policy(call("bash"))).toEqual({ allow: true });
  expect(policy(call("write"))).toMatchObject({ allow: false });
});

test("[tool-policy] without a task scope only the worktree and protected paths are checked", () => {
  const open = makeToolPolicy({ worktreePath: root, protectedPaths: ["secrets/**"] });
  expect(open(call("write", "anywhere/x.ts"))).toEqual({ allow: true });
  expect(open(call("write", "secrets/k"))).toMatchObject({ allow: false });
});

test("[tool-policy] scopedToolPolicy applies protected paths, and a task scope when given one", () => {
  const ctx = { worktreePath: root };
  const scoped = scopedToolPolicy([".github/**"], ["src/**"]);
  expect(scoped(call("write", "src/a.ts"), ctx)).toEqual({ allow: true });
  expect(scoped(call("write", "docs/a.md"), ctx)).toMatchObject({ allow: false });
  expect(scoped(call("write", ".github/ci.yml"), ctx)).toMatchObject({ allow: false });
  const unscoped = scopedToolPolicy([".github/**"]);
  expect(unscoped(call("write", "docs/a.md"), ctx)).toEqual({ allow: true });
  expect(unscoped(call("write", ".github/ci.yml"), ctx)).toMatchObject({ allow: false });
});
