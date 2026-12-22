import { expect, test } from "vitest";
import type { Gate } from "../../src/config/project-settings.js";
import {
  commandGuard,
  gateListGuard,
  gatesRunGuard,
  gatesVerifyGuard,
} from "../../src/guards/gate-guards.js";
import { createGuardRegistry } from "../../src/guards/registry.js";
import { fakeMachine } from "../support/core-deps.js";
import { fake, fakeCommands } from "../support/fake-commands.js";
import { FakeGit } from "../support/fake-git.js";
import { write } from "../support/fake-repo-fixture.js";
import { SETTINGS_LABEL } from "../support/settings-label.js";
import { guardRig } from "./support.js";

const exec = fakeCommands();
const node = fake;
const OK: Gate = { name: "lint", run: node("ok") };
const BAD: Gate = { name: "tests", run: node("fail", "assertion_error") };

test("[gate-guards] a final list that is missing or empty fails with no_gates_configured", async () => {
  const rig = guardRig();
  const v = await gateListGuard("final", rig.repo.git, fakeMachine(exec)).evaluate(
    await rig.input(),
  );
  expect(v.outcome).toBe("fail");
  expect(v.reason).toContain("no_gates_configured");
  // The gates are read from the config folder, so the message must not send the operator to a
  // repository file or a branch.
  expect(v.reason).toContain(SETTINGS_LABEL);
  expect(v.reason).not.toMatch(/default branch|\.argonyx\/settings\.yaml/);
});

test("[gate-guards] an empty after_each_task list passes with a recorded warning", async () => {
  const rig = guardRig();
  const v = await gateListGuard("after_each_task", rig.repo.git, fakeMachine(exec)).evaluate(
    await rig.input(),
  );
  expect(v.outcome).toBe("pass");
  expect(v.reason).toContain("warning");
  expect(rig.h.warnings.join("\n")).toContain("after_each_task");
});

test("[gate-guards] a list whose gates all pass passes, and failing gates retry with exit code and output", async () => {
  const pass = guardRig({ gates: { after_each_task: [], final: [OK] } });
  expect(
    (await gateListGuard("final", pass.repo.git, fakeMachine(exec)).evaluate(await pass.input()))
      .outcome,
  ).toBe("pass");
  const fail = guardRig({ gates: { after_each_task: [], final: [OK, BAD] } });
  const v = await gateListGuard("final", fail.repo.git, fakeMachine(exec)).evaluate(
    await fail.input(),
  );
  expect(v.outcome).toBe("retry");
  expect(v.reason).toContain("tests");
  expect(v.reason).toContain("exit code 3");
  expect(v.reason).toContain("assertion_error");
});

test("[gate-guards] gate runs are recorded in the audit store with the step", async () => {
  const rig = guardRig({ gates: { after_each_task: [], final: [OK] } });
  await gateListGuard("final", rig.repo.git, fakeMachine(exec)).evaluate(await rig.input());
  const rows = rig.h.store.exportRun(rig.h.runId)?.gate_runs ?? [];
  expect(rows.map((r) => r.name)).toEqual(["lint"]);
});

test("[gate-guards] a timed-out gate emits a gate_timeout_seconds limit notice naming gate, timeout, and where to change it", async () => {
  const slow: Gate = { name: "slow", run: node("sleep"), timeout_seconds: 1 };
  const rig = guardRig({ gates: { after_each_task: [], final: [slow] } });
  const v = await gateListGuard("final", rig.repo.git, fakeMachine(exec)).evaluate(
    await rig.input(),
  );
  expect(v.outcome).toBe("retry");
  const notice = rig.h.warnings.find((w) => w.includes("gate_timeout_seconds")) ?? "";
  expect(notice).toContain("slow");
  expect(notice).toContain("1 seconds");
  expect(notice).toContain(`${SETTINGS_LABEL}: gates.final[0].timeout_seconds`);
  expect(notice).not.toContain("default branch");
  expect(notice).toContain("To change it:");
}, 20_000);

test("[gate-guards] gates_run passes gate_results to the agent through addInputs", async () => {
  const rig = guardRig({ gates: { after_each_task: [], final: [OK, BAD] } });
  const v = await gatesRunGuard("final", rig.repo.git, fakeMachine(exec)).evaluate(
    await rig.input({ phase: "pre" }),
  );
  expect(v.outcome).toBe("pass");
  expect(v.addInputs?.gate_results).toContain("lint: passed");
  expect(v.addInputs?.gate_results).toContain("tests: FAILED");
});

test("[gate-guards] a step with gates: final cannot pass while a gate failed; the post guard retries with the instruction to report fail", async () => {
  const rig = guardRig({ gates: { after_each_task: [], final: [BAD] } });
  const pre = await rig.input({ phase: "pre" });
  await gatesRunGuard("final", rig.repo.git, fakeMachine(exec)).evaluate(pre);
  const post = await gatesVerifyGuard("final").evaluate(
    await rig.input({ stepId: pre.stepId, result: { status: "pass" } }),
  );
  expect(post.outcome).toBe("retry");
  expect(post.reason).toContain("the reported status must be fail");
  const honest = await gatesVerifyGuard("final").evaluate(
    await rig.input({ stepId: pre.stepId, result: { status: "fail" } }),
  );
  expect(honest.outcome).toBe("pass");
});

test("[gate-guards] passing gates let any reported status through gates_verify", async () => {
  const rig = guardRig({ gates: { after_each_task: [], final: [OK] } });
  const pre = await rig.input({ phase: "pre" });
  await gatesRunGuard("final", rig.repo.git, fakeMachine(exec)).evaluate(pre);
  const post = await gatesVerifyGuard("final").evaluate(
    await rig.input({ stepId: pre.stepId, result: { status: "pass" } }),
  );
  expect(post.outcome).toBe("pass");
});

test("[gate-guards] gates_run:final with no gates fails with no_gates_configured, so QA cannot pass", async () => {
  const rig = guardRig();
  const v = await gatesRunGuard("final", rig.repo.git, fakeMachine(exec)).evaluate(
    await rig.input({ phase: "pre" }),
  );
  expect(v.outcome).toBe("fail");
  expect(v.reason).toContain("no_gates_configured");
});

test("[gate-guards] gates_verify without a prior gates_run fails safe", async () => {
  const rig = guardRig({ gates: { after_each_task: [], final: [OK] } });
  const v = await gatesVerifyGuard("final").evaluate(await rig.input());
  expect(v.outcome).toBe("fail");
});

test("[gate-guards] a command guard runs through the same runner and verdict mapping", async () => {
  const rig = guardRig();
  const ok = await commandGuard(
    { name: "check", run: node("ok") },
    rig.repo.git,
    fakeMachine(exec),
  ).evaluate(await rig.input());
  expect(ok.outcome).toBe("pass");
  const bad = await commandGuard(
    { name: "check", run: node("fail", "nope") },
    rig.repo.git,
    fakeMachine(exec),
  ).evaluate(await rig.input());
  expect(bad).toMatchObject({ outcome: "retry" });
  expect(bad.reason).toContain("nope");
  const modifies = await commandGuard(
    { name: "fmt", run: node("write", "a.txt") },
    rig.repo.git,
    fakeMachine(exec),
  ).evaluate(await rig.input());
  expect(modifies.outcome).toBe("retry");
  expect(modifies.reason).toContain("changed the worktree");
});

test("[gate-guards] a command guard with whenChanged is skipped when nothing matches", async () => {
  const rig = guardRig();
  const guard = commandGuard(
    { name: "ts", run: node("fail"), whenChanged: ["src/**"] },
    rig.repo.git,
    fakeMachine(exec),
  );
  expect((await guard.evaluate(await rig.input())).outcome).toBe("pass");
  write(rig.repo.dir, "src/new.ts", "x");
  expect((await guard.evaluate(await rig.input())).outcome).toBe("retry");
});

test("[registry] the registry resolves every MVP guard name and returns undefined for others", () => {
  const registry = createGuardRegistry({ git: new FakeGit(), machine: fakeMachine() });
  const names = [
    "schema",
    "scope",
    "no_binaries",
    "gates.after_each_task",
    "gates.final",
    "gates_run:final",
    "gates_run:after_each_task",
    "gates_verify:final",
    "gates_verify:after_each_task",
  ];
  for (const name of names) expect(registry.resolve(name)?.name).toBe(name);
  expect(registry.resolve({ command: { name: "x", run: "echo" } })?.name).toBe("command:x");
  for (const name of ["nope", "gates.other", "gates_run:other", "issue_body", "toString"]) {
    expect(registry.resolve(name)).toBeUndefined();
  }
});

test("[registry] guards from other specs are resolved by name through extra", () => {
  const issueBody = {
    name: "issue_body",
    evaluate: async () => ({ outcome: "pass", reason: "" }) as const,
  };
  const registry = createGuardRegistry({
    git: new FakeGit(),
    machine: fakeMachine(),
    extra: { issue_body: issueBody },
  });
  expect(registry.resolve("issue_body")).toBe(issueBody);
});

test("[registry] it resolves exactly the known guard names, except issue_body which spec 11 adds", async () => {
  const { KNOWN_GUARDS, KNOWN_GUARD_PREFIXES } = await import(
    "../../src/definitions/known-names.js"
  );
  const registry = createGuardRegistry({ git: new FakeGit(), machine: fakeMachine() });
  for (const name of KNOWN_GUARDS) {
    if (name === "issue_body") continue;
    expect(registry.resolve(name), name).toBeDefined();
  }
  for (const prefix of KNOWN_GUARD_PREFIXES) {
    expect(registry.resolve(`${prefix}final`), prefix).toBeDefined();
  }
});

test("[gate-guards] secrets in a failing gate's output reach neither the verdict reason nor the agent's gate_results", async () => {
  const leak: Gate = { name: "leak", run: node("fail", "API_TOKEN=abcd1234efgh5678") };
  const rig = guardRig({ gates: { after_each_task: [], final: [leak] } });
  const post = await gateListGuard("final", rig.repo.git, fakeMachine(exec)).evaluate(
    await rig.input(),
  );
  expect(post.reason).not.toContain("abcd1234efgh5678");
  const pre = await gatesRunGuard("final", rig.repo.git, fakeMachine(exec)).evaluate(
    await rig.input({ phase: "pre" }),
  );
  expect(pre.addInputs?.gate_results).not.toContain("abcd1234efgh5678");
  expect(pre.addInputs?.gate_results).toContain("[REDACTED]");
});

test("[gate-guards] a replan result passes the gate list guard without running the gates", async () => {
  const rig = guardRig({ gates: { after_each_task: [BAD], final: [] } });
  const input = await rig.input({ result: { status: "replan", summary: "s" } });
  const v = await gateListGuard("after_each_task", rig.repo.git, fakeMachine(exec)).evaluate(input);
  expect(v.outcome).toBe("pass");
  expect(v.reason).toContain("replan");
  // A done result over the same failing gate still retries.
  const done = await rig.input({ result: { status: "done", summary: "s" } });
  expect(
    (await gateListGuard("after_each_task", rig.repo.git, fakeMachine(exec)).evaluate(done))
      .outcome,
  ).toBe("retry");
});
