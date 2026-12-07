import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { nodeExec } from "../../src/config/exec.js";
import type { Gate } from "../../src/config/project-settings.js";
import type { GateRunInput } from "../../src/db/repositories/checks.js";
import { runGates } from "../../src/gates/runner.js";
import { tempRepo, write } from "./git-fixture.js";

const SCRIPT = join(import.meta.dirname, "fake-gate.mjs");
const node = (...args: string[]) => `node "${SCRIPT}" ${args.join(" ")}`;

function setup(files?: Record<string, string>) {
  const repo = tempRepo(files);
  const rows: GateRunInput[] = [];
  const run = (gates: Gate[], extra: Partial<Parameters<typeof runGates>[0]> = {}) =>
    runGates({
      gates,
      worktreePath: repo.dir,
      baseSha: repo.base,
      exec: nodeExec,
      recorder: { recordGateRun: (r) => void rows.push(r) },
      stepId: "s1",
      ...extra,
    });
  return { repo, rows, run };
}

test("[gate-runner] a gate that exits 0 and leaves the worktree alone passes", async () => {
  const { run } = setup();
  const [r] = await run([{ name: "ok", run: node("ok") }]);
  expect(r).toMatchObject({ ran: true, passed: true, exitCode: 0, worktreeUnchanged: true });
  expect(r?.output).toContain("all good");
});

test("[gate-runner] a gate that exits 0 but modifies a tracked file fails with worktree_modified", async () => {
  const { run } = setup();
  const [r] = await run([{ name: "fmt", run: node("write", "a.txt") }]);
  expect(r).toMatchObject({
    passed: false,
    exitCode: 0,
    worktreeUnchanged: false,
    reason: "worktree_modified",
    changedPaths: ["a.txt"],
  });
});

test("[gate-runner] a gate that creates a non-ignored file fails; one that writes only ignored files passes", async () => {
  const { run } = setup();
  const [created] = await run([{ name: "gen", run: node("write", "gen.txt") }]);
  expect(created).toMatchObject({ passed: false, reason: "worktree_modified" });
  const { run: run2 } = setup();
  const [ignored] = await run2([{ name: "build", run: node("write", "ignored/out.js") }]);
  expect(ignored).toMatchObject({ passed: true, worktreeUnchanged: true });
});

test("[gate-runner] a gate that exceeds its timeout is killed and fails with timedOut", async () => {
  const { run } = setup();
  const [r] = await run([{ name: "slow", run: node("sleep"), timeout_seconds: 1 }], {
    killGraceMs: 200,
  });
  expect(r).toMatchObject({
    passed: false,
    timedOut: true,
    reason: "timed_out",
    timeoutSeconds: 1,
  });
  expect(r?.durationMs).toBeLessThan(10_000);
});

test("[gate-runner] a gate with when_changed is skipped when no changed path matches and run when one does", async () => {
  const { run, repo } = setup({ "src/a.ts": "a\n", "docs/x.md": "x\n" });
  const gate: Gate = { name: "ts", run: node("ok"), when_changed: ["src/**"] };
  const [skipped] = await run([gate]);
  expect(skipped).toMatchObject({ ran: false, passed: true });
  write(repo.dir, "docs/x.md", "changed\n");
  expect((await run([gate]))[0]).toMatchObject({ ran: false });
  write(repo.dir, "src/a.ts", "changed\n");
  expect((await run([gate]))[0]).toMatchObject({ ran: true, passed: true });
});

test("[gate-runner] stopOnFail stops at the first failure by default and continues when false", async () => {
  const gates: Gate[] = [
    { name: "one", run: node("fail") },
    { name: "two", run: node("ok") },
  ];
  expect((await setup().run(gates)).map((r) => r.name)).toEqual(["one"]);
  expect((await setup().run(gates, { stopOnFail: false })).map((r) => r.name)).toEqual([
    "one",
    "two",
  ]);
});

test("[gate-runner] setup entries run in order, stop at the first failure, and are recorded as setup:<name>", async () => {
  const { run, rows } = setup();
  const results = await run(
    [
      { name: "install", run: node("write", "ignored/node_modules/x") },
      { name: "bad", run: node("fail") },
      { name: "never", run: node("ok") },
    ],
    { kind: "setup" },
  );
  expect(results.map((r) => [r.name, r.passed])).toEqual([
    ["setup:install", true],
    ["setup:bad", false],
  ]);
  expect(rows.map((r) => r.name)).toEqual(["setup:install", "setup:bad"]);
});

test("[gate-runner] a setup command that modifies a tracked file fails under the worktree rule", async () => {
  const { run } = setup();
  const [r] = await run([{ name: "lock", run: node("write", "a.txt") }], { kind: "setup" });
  expect(r).toMatchObject({ name: "setup:lock", passed: false, reason: "worktree_modified" });
});

test("[gate-runner] a gate sees the parent environment and the real HOME", async () => {
  const { run } = setup();
  process.env.ARGONYX_TEST_MARKER = "visible";
  try {
    const [r] = await run([{ name: "env", run: node("env") }]);
    expect(r?.output).toContain("MARKER=visible");
    expect(r?.output).toContain(`HOME=${process.env.HOME ?? ""}`);
    expect(r?.output).toContain("CI=");
  } finally {
    delete process.env.ARGONYX_TEST_MARKER;
  }
});

test("[gate-runner] every run records a gate_runs row with the output, exit code, and shell", async () => {
  const { run, rows } = setup();
  await run(
    [
      { name: "ok", run: node("ok") },
      { name: "bad", run: node("fail", "nope") },
    ],
    {
      stopOnFail: false,
    },
  );
  expect(rows).toHaveLength(2);
  expect(rows[0]).toMatchObject({ name: "ok", exitCode: 0, shell: "sh", worktreeUnchanged: true });
  expect(rows[0]?.output).toContain("all good");
  expect(rows[1]).toMatchObject({ name: "bad", exitCode: 3, timedOut: false });
});

test("[gate-runner] the result keeps the last 4000 characters of output", async () => {
  const { run, rows } = setup();
  const [r] = await run([{ name: "noisy", run: node("noisy", "9000") }]);
  expect(r?.output.length).toBe(4000);
  expect(rows[0]?.output?.length).toBeGreaterThan(8000);
});

test("[gate-runner] an unknown shell fails the gate and runs nothing", async () => {
  const { run, repo } = setup();
  const marker = join(repo.dir, "ignored", "ran");
  const [r] = await run([{ name: "x", run: node("write", `"${marker}"`), shell: "fish" }]);
  expect(r).toMatchObject({ passed: false, reason: "no_shell" });
  expect(existsSync(marker)).toBe(false);
});

test("[gate-runner] a gate that leaves a background process holding its output finishes when the shell exits", async () => {
  const { run } = setup();
  const [r] = await run([{ name: "bg", run: node("bg"), timeout_seconds: 30 }]);
  expect(r).toMatchObject({ passed: true, exitCode: 0, timedOut: false });
  expect(r?.output).toContain("started");
  expect(r?.durationMs).toBeLessThan(6000);
}, 20_000);

test("[gate-runner] secrets in gate output are redacted from the result tail", async () => {
  const { run } = setup();
  const [r] = await run([{ name: "leak", run: node("fail", "API_TOKEN=abcd1234efgh5678") }]);
  expect(r?.output).toContain("[REDACTED]");
  expect(r?.output).not.toContain("abcd1234efgh5678");
});

test("[gate-runner] shell: cmd runs a script with a quoted path on Windows and fails to start elsewhere", async () => {
  const { run } = setup();
  const [r] = await run([{ name: "cmd", run: node("ok"), shell: "cmd" }]);
  if (process.platform === "win32") {
    expect(r).toMatchObject({ passed: true, exitCode: 0 });
    expect(r?.output).toContain("all good");
  } else {
    expect(r).toMatchObject({ passed: false, reason: "spawn_failed" });
  }
});

test("[gate-runner] a descendant that ignores SIGTERM is killed when the gate times out", async () => {
  const { run } = setup();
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
