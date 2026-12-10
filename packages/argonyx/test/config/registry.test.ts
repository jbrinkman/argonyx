import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  appendProjectRecord,
  findCredentialKeys,
  type ProjectRecord,
  readProjectList,
} from "../../src/config/registry.js";
import { makeTempDir, removeDir } from "../support/providers/file-support.js";

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await removeDir(dirs.pop() as string);
});
async function tmp(): Promise<string> {
  const d = await makeTempDir("argonyx-reg-");
  dirs.push(d);
  return d;
}
const record = (over: Partial<ProjectRecord> = {}): ProjectRecord => ({
  project_id: "7f0c",
  name: "argonyx",
  alias: "arg",
  path: "/work/argonyx",
  issue_source: { kind: "github", owner: "o", repo: "r" },
  code_host: { kind: "github", owner: "o", repo: "r" },
  ...over,
});

describe("registry files (spec 08 R6)", () => {
  it("projects.yaml round-trips and preserves unknown keys at every level", async () => {
    const dir = await tmp();
    await writeFile(
      join(dir, "projects.yaml"),
      "future: keep-me\nprojects:\n  - project_id: a1\n    name: one\n    alias: one\n    path: /work/one\n    note: hi\n    issue_source: { kind: file }\n    code_host: { kind: local }\n",
    );
    await appendProjectRecord(dir, record());
    const text = await readFile(join(dir, "projects.yaml"), "utf8");
    expect(text).toContain("future: keep-me");
    expect(text).toContain("note: hi");
    const { projects, errors } = await readProjectList(dir);
    expect(errors).toEqual([]);
    expect(projects.map((p) => p.project_id)).toEqual(["a1", "7f0c"]);
  });

  it("writes atomically: no temporary file is left behind", async () => {
    const dir = await tmp();
    await appendProjectRecord(dir, record());
    expect(await readdir(dir)).toEqual(["projects.yaml"]);
  });

  it("a record carries the repository path, and a record without one is reported (vibe-arg-19 criterion 1)", async () => {
    const dir = await tmp();
    await appendProjectRecord(dir, record({ path: "/work/one" }));
    expect((await readProjectList(dir)).projects[0]?.path).toBe("/work/one");
    await writeFile(
      join(dir, "projects.yaml"),
      "projects:\n  - project_id: a\n    name: n\n    alias: aa\n    issue_source: { kind: file }\n    code_host: { kind: local }\n",
    );
    const { projects, errors } = await readProjectList(dir);
    expect(projects).toEqual([]);
    expect(errors.join()).toMatch(/path/);
  });

  it("a record without a path says which alias lacks it and how to add it (review comment on vibe-arg-19 D1)", async () => {
    const dir = await tmp();
    await writeFile(
      join(dir, "projects.yaml"),
      "projects:\n  - project_id: a\n    name: n\n    alias: aa\n    issue_source: { kind: file }\n    code_host: { kind: local }\n",
    );
    const { errors } = await readProjectList(dir);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('"aa"');
    expect(errors[0]).toContain("path: <repository root>");
    expect(errors[0]).toContain("paths.json");
  });

  it("a record without a path whose alias is not a string returns errors instead of throwing (review comment)", async () => {
    const dir = await tmp();
    await writeFile(
      join(dir, "projects.yaml"),
      "projects:\n  - project_id: a\n    name: n\n    alias: { toString: nope }\n    issue_source: { kind: file }\n    code_host: { kind: local }\n",
    );
    const { projects, errors } = await readProjectList(dir);
    expect(projects).toEqual([]);
    expect(errors.join()).toContain("projects[0]");
    expect(errors.join()).toMatch(/alias/);
  });

  it("a missing file reads as empty", async () => {
    const dir = await tmp();
    expect((await readProjectList(dir)).projects).toEqual([]);
  });

  it("no file contains a credential or a credential reference", async () => {
    const dir = await tmp();
    await expect(
      appendProjectRecord(dir, record({ issue_source: { kind: "github", token: "ghp_x" } })),
    ).rejects.toThrow(/credentials are never stored/);
    await expect(
      appendProjectRecord(
        dir,
        record({ code_host: { kind: "github", auth: { env: "GH_TOKEN" } } }),
      ),
    ).rejects.toThrow(/credentials are never stored/);
    await expect(
      appendProjectRecord(dir, { ...record(), token: "x" } as unknown as ProjectRecord),
    ).rejects.toThrow(/credentials are never stored/);
    expect(await readdir(dir)).toEqual([]);
    expect(findCredentialKeys({ a: { password: 1 }, b: [{ secret_ref: 2 }] })).toEqual([
      "a.password",
      "b[0].secret_ref",
    ]);
  });

  it("a malformed record is reported, not loaded", async () => {
    const dir = await tmp();
    await writeFile(
      join(dir, "projects.yaml"),
      "projects:\n  - project_id: a\n    name: n\n    alias: X\n",
    );
    const { projects, errors } = await readProjectList(dir);
    expect(projects).toEqual([]);
    expect(errors.length).toBeGreaterThan(0);
  });

  it("invalid syntax or a wrong top-level shape in projects.yaml is an error value, not a throw (review comment)", async () => {
    const dir = await tmp();
    for (const text of ["projects: [1\n", "- just\n- a list\n", "projects: nope\n"]) {
      await writeFile(join(dir, "projects.yaml"), text);
      const { projects, errors } = await readProjectList(dir);
      expect(projects).toEqual([]);
      expect(errors[0], text).toMatch(/^projects\.yaml: /);
    }
  });
});
