import { readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import type { Gate } from "../src/config/project-settings.js";
import type { Machine } from "../src/core/machine.js";
import { nodeProcessRunner } from "../src/gates/process.js";
import { runGates } from "../src/gates/runner.js";
import { tempRepo } from "../test/support/fake-repo-fixture.js";

// The gate runner against real shells and real processes. The unit tests script the runner
// (`test/support/fake-commands.ts`); this suite checks what only a real process can show. Git is
// not under test here, so the repository is the in-memory `FakeGit` over a real directory.

const SCRIPT = join(import.meta.dirname, "support", "fake-gate.mjs");
const node = (...args: string[]) => `node "${SCRIPT}" ${args.join(" ")}`;

/** The real machine view: this process's environment, with a real process runner. */
function realMachine(): Machine {
  return {
    env: process.env,
    platform: process.platform,
    tmpDir: tmpdir(),
    processRunner: nodeProcessRunner({ platform: process.platform }),
  };
}

function run(gates: Gate[], extra: Partial<Parameters<typeof runGates>[0]> = {}) {
  const repo = tempRepo();
  return runGates({
    gates,
    worktreePath: repo.dir,
    baseSha: repo.base,
    git: repo.git,
    recorder: { recordGateRun: () => {} },
    stepId: "s1",
    machine: realMachine(),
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

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Reads the two pids the command writes once its descendant has started. */
async function waitForPids(path: string): Promise<[number, number]> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    try {
      const values = readFileSync(path, "utf8").trim().split(/\s+/).map(Number);
      if (values.length === 2 && values.every((v) => Number.isInteger(v) && v > 0)) {
        return [values[0] as number, values[1] as number];
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`pids were not written to ${path}`);
}

test("[gate-runner:real] an aborted command and its descendants are gone when the process runner resolves", async () => {
  const pidFile = join(tmpdir(), `argonyx-abort-${process.pid}-${Date.now()}.pid`);
  // The command starts a descendant, writes both pids, then hangs. No outer shell: the script is one argument.
  const script = [
    'const { spawn } = require("node:child_process");',
    'const { writeFileSync } = require("node:fs");',
    'const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });',
    `writeFileSync(${JSON.stringify(pidFile)}, process.pid + " " + child.pid);`,
    "setInterval(() => {}, 1000);",
  ].join("\n");
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );
  const controller = new AbortController();
  const pending = nodeProcessRunner({ platform: process.platform })({
    file: process.execPath,
    args: ["-e", script],
    cwd: tmpdir(),
    env,
    timeoutMs: 60_000,
    signal: controller.signal,
  });
  let pids: [number, number] | undefined;
  try {
    pids = await waitForPids(pidFile);
    const abortedAt = Date.now();
    controller.abort();
    const result = await pending;
    // Well inside the 5 s grace period: a taskkill that ran to its bound must not pass.
    expect(Date.now() - abortedAt).toBeLessThan(4000);
    expect(result).toMatchObject({ aborted: true, timedOut: false });
    // Windows has no reaping delay and its taskkill is awaited, so both pids must already be gone
    // when the process runner resolves. POSIX gets a short allowance for init to reap the killed processes.
    if (process.platform !== "win32") {
      const deadline = Date.now() + 3000;
      while (pids.some(isAlive) && Date.now() < deadline)
        await new Promise((r) => setTimeout(r, 50));
    }
    expect(pids.map(isAlive)).toEqual([false, false]);
  } finally {
    controller.abort();
    await pending;
    for (const pid of pids ?? []) {
      if (isAlive(pid)) process.kill(pid, "SIGKILL");
    }
    rmSync(pidFile, { force: true });
  }
}, 30_000);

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
