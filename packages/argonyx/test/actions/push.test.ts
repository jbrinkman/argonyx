import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { actionRig } from "./rig.js";

describe("commit_and_push (R3)", () => {
  test("a worktree with uncommitted changes fails with uncommitted_changes and the file list, and makes no commit", async () => {
    const rig = await actionRig();
    writeFileSync(join(rig.ctx.worktreePath, "new.txt"), "x\n");
    const out = await rig.run("commit_and_push");
    expect(out).toMatchObject({
      ok: false,
      detail: { reason: "uncommitted_changes", files: ["new.txt"] },
    });
    expect(rig.git.calls.some((c) => c.method === "commit")).toBe(false);
    expect(rig.git.calls.some((c) => c.method === "push")).toBe(false);
  });

  test("a clean worktree proceeds and pushes the run branch to origin", async () => {
    const rig = await actionRig();
    expect(await rig.run("commit_and_push")).toMatchObject({ ok: true });
    expect(rig.remote.heads.get("arg/1-add-export")).toBe(rig.branchSha());
    expect(rig.intents().find((i) => i.action_key === "push")).toMatchObject({
      state: "done",
      effect_ref: rig.branchSha(),
    });
  });

  test("a push whose remote already equals HEAD performs no push", async () => {
    const rig = await actionRig();
    rig.remote.heads.set("arg/1-add-export", rig.branchSha());
    expect(await rig.run("commit_and_push")).toMatchObject({ ok: true });
    expect(rig.git.calls.filter((c) => c.method === "push")).toHaveLength(0);
  });

  test("a repeat after a successful push performs no second push", async () => {
    const rig = await actionRig();
    await rig.run("commit_and_push");
    await rig.run("commit_and_push");
    expect(rig.git.calls.filter((c) => c.method === "push")).toHaveLength(1);
    expect(rig.intents().filter((i) => i.action_key === "push")).toHaveLength(1);
  });

  test("a remote branch at a different commit fails with branch_exists_diverged and is not overwritten", async () => {
    const other = "f".repeat(40);
    const rig = await actionRig({ remoteBranchAt: other });
    const out = await rig.run("commit_and_push");
    expect(out).toMatchObject({ ok: false, detail: { reason: "branch_exists_diverged" } });
    expect(rig.remote.heads.get("arg/1-add-export")).toBe(other);
    expect(rig.git.calls.some((c) => c.method === "push")).toBe(false);
  });

  test("a refused push is push_failed with the redacted git message", async () => {
    const rig = await actionRig();
    rig.repo.failPush("origin", "remote: denied token=hunter2hunter2");
    const out = await rig.run("commit_and_push");
    expect(out).toMatchObject({ ok: false, detail: { reason: "push_failed" } });
    expect(JSON.stringify(out)).not.toContain("hunter2hunter2");
    expect(rig.intents().find((i) => i.action_key === "push")?.state).toBe("failed");
    // A later call tries again.
    rig.repo.failPush("origin", null);
    expect(await rig.run("commit_and_push")).toMatchObject({ ok: true });
  });

  test("the push names only the remote and the branch: no force, no token in any argument", async () => {
    const rig = await actionRig();
    await rig.run("commit_and_push");
    const push = rig.git.calls.find((c) => c.method === "push");
    expect(push?.args.slice(1)).toEqual(["origin", "arg/1-add-export"]);
    expect(JSON.stringify(push)).not.toMatch(/--force|-f\b|token|https?:\/\/[^"]*@/i);
  });

  test("with requiresPush false no push is attempted and the intent is recorded done with the head SHA", async () => {
    const rig = await actionRig({ requiresPush: false });
    expect(await rig.run("commit_and_push")).toMatchObject({ ok: true });
    expect(rig.git.calls.some((c) => c.method === "push")).toBe(false);
    expect(rig.git.calls.some((c) => c.method === "lsRemoteHead")).toBe(false);
    expect(rig.intents().find((i) => i.action_key === "push")).toMatchObject({
      state: "done",
      effect_ref: rig.branchSha(),
    });
  });
});
