import { expect, test } from "vitest";
import { noBinariesGuard } from "../../src/guards/no-binaries.js";
import { schemaGuard } from "../../src/guards/schema.js";
import { scopeGuard } from "../../src/guards/scope.js";
import { write } from "../gates/git-fixture.js";
import { guardRig as gitGuardRig } from "./support.js";

/** These guards' logic needs no repository: the worktree is the in-memory fake. */
const guardRig = (
  ...args: [
    Parameters<typeof gitGuardRig>[0]?,
    Parameters<typeof gitGuardRig>[1]?,
    Parameters<typeof gitGuardRig>[2]?,
  ]
) => gitGuardRig(args[0], args[1], args[2], { fake: true });

test("[builtin-guards] a protected path change fails with the paths as evidence", async () => {
  const rig = guardRig({ protected_paths: [".github/**"] });
  const input = await rig.input({ taskScope: ["src/**"] });
  write(rig.repo.dir, ".github/workflows/ci.yml", "x");
  const v = await scopeGuard().evaluate(input);
  expect(v.outcome).toBe("fail");
  expect(v.reason).toContain(".github/workflows/ci.yml");
  expect(v.evidence).toEqual({ protected: [".github/workflows/ci.yml"] });
});

test("[builtin-guards] an out-of-scope but unprotected change retries with the paths listed", async () => {
  const rig = guardRig({ protected_paths: [".github/**"] });
  const input = await rig.input({ taskScope: ["src/**"] });
  write(rig.repo.dir, "src/ok.ts", "x");
  write(rig.repo.dir, "other/stray.ts", "x");
  const v = await scopeGuard().evaluate(input);
  expect(v.outcome).toBe("retry");
  expect(v.reason).toContain("other/stray.ts");
  expect(v.reason).not.toContain("src/ok.ts");
});

test("[builtin-guards] an in-scope change passes, and no change at all passes", async () => {
  const rig = guardRig();
  const input = await rig.input({ taskScope: ["src/**"] });
  expect((await scopeGuard().evaluate(input)).outcome).toBe("pass");
  write(rig.repo.dir, "src/ok.ts", "x");
  expect((await scopeGuard().evaluate(input)).outcome).toBe("pass");
});

test("[builtin-guards] an absent task scope means no scope check, but protected paths still fail", async () => {
  const rig = guardRig({ protected_paths: ["secrets/**"] });
  const input = await rig.input();
  write(rig.repo.dir, "anywhere/x.ts", "x");
  expect((await scopeGuard().evaluate(input)).outcome).toBe("pass");
  write(rig.repo.dir, "secrets/key.txt", "x");
  expect((await scopeGuard().evaluate(input)).outcome).toBe("fail");
});

test("[builtin-guards] worktrees and the run's own spec file are ignored by scope", async () => {
  const rig = guardRig({ protected_paths: [".argonyx/**"] });
  const input = await rig.input({ taskScope: ["src/**"] });
  write(rig.repo.dir, ".argonyx/worktrees/r1/file", "x");
  write(rig.repo.dir, `.argonyx/spec/${rig.h.ctx.specFileName}`, "x");
  expect((await scopeGuard().evaluate(input)).outcome).toBe("pass");
});

test("[builtin-guards] a missing snapshot before the attempt fails safe", async () => {
  const rig = guardRig();
  const { snapshotBefore: _drop, ...input } = await rig.input();
  expect((await scopeGuard().evaluate(input)).outcome).toBe("fail");
});

test("[builtin-guards] a binary file added by the agent triggers no_binaries retry naming the file", async () => {
  const rig = guardRig();
  const input = await rig.input();
  write(rig.repo.dir, "assets/logo.png", Buffer.from([0x89, 0x50, 0x00, 0x47]));
  write(rig.repo.dir, "src/text.ts", "plain\n");
  const v = await noBinariesGuard().evaluate(input);
  expect(v.outcome).toBe("retry");
  expect(v.reason).toContain("assets/logo.png");
  expect(v.reason).not.toContain("src/text.ts");
});

test("[builtin-guards] text-only changes and deletions pass no_binaries", async () => {
  const rig = guardRig();
  const input = await rig.input();
  write(rig.repo.dir, "src/text.ts", "plain\n");
  expect((await noBinariesGuard().evaluate(input)).outcome).toBe("pass");
});

test("[builtin-guards] an invalid stored envelope triggers schema retry with the errors", async () => {
  const rig = guardRig({}, undefined, {
    type: "object",
    required: ["status", "count"],
    properties: { status: { type: "string" }, count: { type: "number" } },
  });
  const v = await schemaGuard.evaluate(await rig.input({ result: { status: "pass", count: "x" } }));
  expect(v.outcome).toBe("retry");
  expect(v.reason).toContain("count");
});

test("[builtin-guards] a result without a string status triggers schema retry", async () => {
  const rig = guardRig();
  const v = await schemaGuard.evaluate(await rig.input({ result: { status: 3 } }));
  expect(v.outcome).toBe("retry");
  expect(v.reason).toContain("status");
});

test("[builtin-guards] a valid envelope passes the schema guard", async () => {
  const rig = guardRig();
  expect((await schemaGuard.evaluate(await rig.input())).outcome).toBe("pass");
});
