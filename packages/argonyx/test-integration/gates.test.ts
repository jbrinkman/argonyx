import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import type { Gate } from "../src/config/project-settings.js";
import { runGates } from "../src/gates/runner.js";
import { tempRepo } from "../test/support/fake-repo-fixture.js";

// The gate runner against real shells and real processes. The unit tests script the runner
// (`test/support/fake-commands.ts`); this suite checks what only a real process can show. Git is
// not under test here, so the repository is the in-memory `FakeGit` over a real directory.

const SCRIPT = join(import.meta.dirname, "support", "fake-gate.mjs");
const node = (...args: string[]) => `node "${SCRIPT}" ${args.join(" ")}`;

function run(gates: Gate[], extra: Partial<Parameters<typeof runGates>[0]> = {}) {
  const repo = tempRepo();
  return runGates({
    gates,
    worktreePath: repo.dir,
    baseSha: repo.base,
    git: repo.git,
    recorder: { recordGateRun: () => {} },
    stepId: "s1",
    ...extra,
  });
}

test("[gate-runner:real] exit codes, output, and the worktree rule hold for a real shell", async () => {
  const [ok, bad, wrote] = await run(
    [
      { name: "ok", run: node("ok") },
      { name: "bad", run: node("fail", "nope") },
      { name: "wrote", run: node("write", "a.txt") },
    ],
    { stopOnFail: false },
  );
  expect(ok).toMatchObject({ passed: true, exitCode: 0 });
  expect(ok?.output).toContain("all good");
  expect(bad).toMatchObject({ passed: false, exitCode: 3 });
  expect(bad?.output).toContain("nope");
  expect(wrote).toMatchObject({ passed: false, reason: "worktree_modified" });
});

test("[gate-runner:real] a gate sees the parent environment and the real HOME", async () => {
  process.env.ARGONYX_TEST_MARKER = "visible";
  try {
    const [r] = await run([{ name: "env", run: node("env") }]);
    expect(r?.output).toContain("MARKER=visible");
    expect(r?.output).toContain(`HOME=${process.env.HOME ?? ""}`);
  } finally {
    delete process.env.ARGONYX_TEST_MARKER;
  }
});

test("[gate-runner:real] a gate that exceeds its timeout is killed and fails with timedOut", async () => {
  const [r] = await run([{ name: "slow", run: node("sleep"), timeout_seconds: 1 }], {
    killGraceMs: 200,
  });
  expect(r).toMatchObject({ passed: false, timedOut: true, reason: "timed_out" });
  expect(r?.durationMs).toBeLessThan(10_000);
});

test("[gate-runner:real] a gate that leaves a background process holding its output finishes when the shell exits", async () => {
  const [r] = await run([{ name: "bg", run: node("bg"), timeout_seconds: 30 }]);
  expect(r).toMatchObject({ passed: true, exitCode: 0, timedOut: false });
  expect(r?.output).toContain("started");
  expect(r?.durationMs).toBeLessThan(6000);
}, 20_000);

test("[gate-runner:real] shell: cmd runs a script with a quoted path on Windows and fails to start elsewhere", async () => {
  const [r] = await run([{ name: "cmd", run: node("ok"), shell: "cmd" }]);
  if (process.platform === "win32") {
    expect(r).toMatchObject({ passed: true, exitCode: 0 });
    expect(r?.output).toContain("all good");
  } else {
    expect(r).toMatchObject({ passed: false, reason: "spawn_failed" });
  }
});

test("[gate-runner:real] a descendant that ignores SIGTERM is killed when the gate times out", async () => {
  const pidFile = join(tmpdir(), `argonyx-stubborn-${process.pid}-${Date.now()}.pid`);
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const [r] = await run([
    { name: "stubborn", run: node("stubborn", `"${pidFile}"`), timeout_seconds: 1 },
  ]);
  expect(r).toMatchObject({ passed: false, timedOut: true });
  const pid = Number(readFileSync(pidFile, "utf8"));
  const deadline = Date.now() + 3000;
  while (alive(pid) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  const survived = alive(pid);
  if (survived) process.kill(pid, "SIGKILL");
  expect(survived).toBe(false);
}, 20_000);
