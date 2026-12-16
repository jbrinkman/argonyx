import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { GOOD_ISSUE } from "../issues/fixtures.js";
import { PASS, writes } from "../plan/execute/rig.js";
import { envelope } from "../plan/fixtures.js";
import { waitFor } from "../runs/rig.js";
import type { Reply } from "../support/engine/scripted-agents.js";
import { fakeCommands } from "../support/fake-commands.js";
import { makeWatchRig } from "../watcher/rig.js";
import { LIBRARY_DIR } from "./support.js";

// The shared factory reads Pi's standard configuration files, so no test may reach the real one.
vi.mock("../../src/runs/model-runtime.js", () => ({
  sharedModelRuntime: vi.fn(async () => ({ sentinel: "shared-model-runtime" })),
}));

const SETTINGS = `routing:
  default: issue-to-pr
gates:
  after_each_task:
    - { name: test, run: "fake-gate ok" }
  final:
    - { name: test, run: "fake-gate ok" }
`;
const FREE_FORM = "Please add a CSV export to the report page. Users need the data in a file.";
const TIERS = { reasoning: "fake/reasoning", build: "fake/build", mid: "fake/mid" };
const FAIL: Reply = {
  ok: { status: "fail", summary: "not yet", artifact: "Fix src/report/csv.ts." },
};
const BLOCKED: Reply = {
  ok: {
    status: "blocked",
    risk: "low",
    summary: "The issue does not say which columns to export.",
    questions: ["Which columns belong in the CSV?"],
  },
};
const planReply = (overrides: Record<string, unknown> = {}): Reply => ({
  ok: envelope(overrides),
});
const builder: Reply = writes("src/report/csv.ts", "feat: add the csv writer");
/** Distinct file per call, so a later fix still changes something. */
const fixing: Reply = (spec, call) =>
  writes(`src/report/csv-${call}.ts`, "fix: handle findings")(spec, call, {} as never);

interface Options {
  body?: string;
  script?: Record<string, Reply[]>;
}

async function libraryRig(options: Options = {}) {
  const rig = await makeWatchRig({
    builtInDir: LIBRARY_DIR,
    realActions: true,
    issueBody: options.body ?? GOOD_ISSUE,
    exec: fakeCommands(),
    settingsYaml: SETTINGS,
    userSettings: { profiles: { default: { tiers: TIERS } } },
    script: {
      architect: [planReply()],
      builder: [builder],
      validator: [PASS],
      intake: [{ ok: { status: "ok", summary: "standardized", artifact: GOOD_ISSUE } }],
      ...options.script,
    },
  });
  // The local code host keeps the branch in the repository; present it as a remote-backed host,
  // as GitHub is, so that delivery pushes to the (fake) origin.
  const localHost = rig.project.codeHost;
  const remoteBacked = new Proxy(localHost, {
    get: (target, prop) => (prop === "requiresPush" ? true : Reflect.get(target, prop, target)),
  });
  rig.watched.providers = () => ({
    ok: true,
    issueSource: rig.fx.source,
    codeHost: remoteBacked,
  });
  const runId = () => rig.store.lastRunForIssue("p1", rig.key)?.run_id as string;
  const state = () => rig.store.getRunState(runId());
  const settle = async (want: string) => {
    await waitFor(() => state() === want, `run state ${want} (is ${state()})`);
  };
  const branches = () =>
    [...(rig.git.repoAt(rig.repo).remotes.get("origin")?.heads.keys() ?? [])].filter((b) =>
      b.startsWith("argonyx/"),
    );
  /** Step keys that ran to completion (a skipped step has a `skipped` event and no outcome). */
  const ran = () =>
    (rig.store.exportRun(runId())?.steps ?? [])
      .filter((s) => s.events.some((e) => e.outcome === "completed"))
      .map((s) => s.step_key);
  /** A human answers on the issue and removes needs-human; the watcher resumes the run. */
  const answer = async (text?: string) => {
    await rig.fx.advanceTime();
    if (text) await rig.fx.human.comment(rig.key, text, rig.author);
    await rig.fx.human.removeMarker(rig.key, "needs-human");
    await rig.poll();
  };
  return { rig, runId, state, settle, branches, ran, answer, localHost };
}

test("[e2e-selfhost-readiness] a trigger-marked issue is admitted, planned, built, validated and delivered", async () => {
  const t = await libraryRig();
  await t.rig.poll();
  await t.settle("success");

  // A pushed branch and a review record.
  expect(t.branches()).toHaveLength(1);
  const pr = await t.localHost.findPullRequest(t.branches()[0] as string);
  expect(pr?.url).toBeTruthy();
  // The done marker, no plan summary or pull request comment, and a success outcome.
  expect(await t.rig.markers()).toContain("done");
  const comments = await t.rig.comments();
  expect(comments.some((c) => c.includes("Plan revision:"))).toBe(false);
  expect(comments.some((c) => c.includes("Pull request:"))).toBe(false);
  expect(t.rig.store.exportRun(t.runId())?.events.at(-1)).toMatchObject({
    kind: "finished",
    outcome: "success",
  });
  // The conforming issue skipped intake and update-issue.
  expect(t.rig.scripted.callsFor("intake")).toHaveLength(0);
  expect(t.ran()).not.toContain("update-issue");
  // Every agent the plan used ran with its own tools.
  expect(t.rig.scripted.callsFor("builder").length).toBeGreaterThan(0);
});

test("[e2e-selfhost-readiness] a conforming issue with no Dependencies line skips intake and update-issue", async () => {
  const t = await libraryRig({ body: GOOD_ISSUE.replace("\nDependencies: none\n", "\n") });
  await t.rig.poll();
  await t.settle("success");
  expect(t.rig.scripted.callsFor("intake")).toHaveLength(0);
  expect(t.ran()).not.toContain("update-issue");
});

test("[e2e-selfhost-readiness] a free-form issue is standardized: original kept in a comment, body replaced, plan runs on the standard body", async () => {
  const t = await libraryRig({ body: FREE_FORM });
  await t.rig.poll();
  await t.settle("success");
  expect(t.rig.scripted.callsFor("intake")).toHaveLength(1);
  const issue = await t.rig.fx.source.getIssue(t.rig.key);
  expect(issue?.body.trim()).toBe(GOOD_ISSUE.trim());
  expect((await t.rig.comments()).some((c) => c.includes(FREE_FORM))).toBe(true);
  expect(t.rig.scripted.callsFor("architect")[0]?.task).toContain(
    "Add CSV export to the report page",
  );
});

test("[e2e-selfhost-readiness] a free-form issue lacking information pauses at intake-needs-input with the exact questions, then standardizes after an answer", async () => {
  const questions = ["Which page should the export be on?", "Which file format?"];
  const t = await libraryRig({
    body: FREE_FORM,
    script: {
      intake: [
        { ok: { status: "blocked", summary: "missing details", questions } },
        { ok: { status: "ok", summary: "standardized", artifact: GOOD_ISSUE } },
      ],
    },
  });
  await t.rig.poll();
  await t.settle("paused");
  expect(await t.rig.markers()).toContain("needs-human");
  const posted = (await t.rig.comments()).join("\n");
  for (const q of questions) expect(posted).toContain(q);

  await t.answer("The report page, as CSV.");
  await t.settle("success");
  expect(t.rig.scripted.callsFor("intake")).toHaveLength(2);
  expect(t.rig.scripted.callsFor("intake")[1]?.task).toContain("The report page, as CSV.");
  expect((await t.rig.fx.source.getIssue(t.rig.key))?.body.trim()).toBe(GOOD_ISSUE.trim());
});

test("[e2e-selfhost-readiness] a blocked plan pauses, a human answer plus removing needs-human re-plans with the answer in the run input, and the run completes", async () => {
  const t = await libraryRig({ script: { architect: [BLOCKED, planReply()] } });
  await t.rig.poll();
  await t.settle("paused");
  expect(await t.rig.markers()).toContain("needs-human");
  expect((await t.rig.comments()).join("\n")).toContain("Which columns belong in the CSV?");

  await t.answer("All columns, in table order.");
  await t.settle("success");
  expect(t.rig.scripted.callsFor("architect")).toHaveLength(2);
  expect(t.rig.scripted.callsFor("architect")[1]?.task).toContain("All columns, in table order.");
});

test("[e2e-selfhost-readiness] a high-risk plan does not pause: the run builds, delivers and succeeds with no needs-human marker", async () => {
  const t = await libraryRig({ script: { architect: [planReply({ risk: "high" })] } });
  await t.rig.poll();
  await t.settle("success");
  expect(await t.rig.markers()).not.toContain("needs-human");
  expect(t.rig.scripted.callsFor("builder").length).toBeGreaterThan(0);
  expect(t.ran()).not.toContain("announce-plan");
  expect(t.branches()).toHaveLength(1);
});

test("[e2e-selfhost-readiness] a blocked plan in the built-in workflow posts the numbered questions and pauses at plan-needs-input", async () => {
  const t = await libraryRig({ script: { architect: [BLOCKED] } });
  await t.rig.poll();
  await t.settle("paused");
  expect(await t.rig.markers()).toContain("needs-human");
  const questions = (await t.rig.comments()).find((c) => c.includes("Questions:")) ?? "";
  expect(questions.split("\n")[0]).toBe("[AI] Argonyx paused this issue and needs you to act.");
  expect(questions).toContain("Questions:\n1. Which columns belong in the CSV?");
  expect(t.ran()).toContain("ask-questions");
  // The pause comment opens with the punch-out kind and names the punch-out in its Details.
  const pause = (await t.rig.comments()).find((c) => c.includes("Punch-out: plan-needs-input"));
  expect(pause?.split("\n")[0]).toBe("[AI] Argonyx paused this issue and needs you to act.");
  expect(t.rig.scripted.callsFor("builder")).toHaveLength(0);
  expect(t.branches()).toHaveLength(0);
});

test("[e2e-selfhost-readiness] exhausting the QA loop pauses at qa-failed and approval grants one more round", async () => {
  // Calls: plan review, the plan's validate task, then final validation each round; after the QA
  // loop passes, the pr-title step calls the validator once more (it gets the last reply, PASS).
  const t = await libraryRig({
    script: {
      validator: [PASS, PASS, FAIL, FAIL, FAIL, PASS],
      builder: [builder, fixing],
    },
  });
  await t.rig.poll();
  await t.settle("paused");
  expect(await t.rig.markers()).toContain("needs-human");
  expect(t.rig.scripted.callsFor("validator")).toHaveLength(5);
  expect(t.branches()).toHaveLength(0);

  await t.answer();
  await t.settle("success");
  expect(t.rig.scripted.callsFor("validator")).toHaveLength(7);
  expect(t.branches()).toHaveLength(1);
});

// [library-qa] AC1: a fix that changes nothing, then a failing validation, ends the QA loop at qa-replan.
test("[library-qa] a fix round that changes no files, followed by another failing validation, ends the QA loop at qa-replan", async () => {
  const NO_CHANGE: Reply = {
    ok: {
      status: "done",
      summary: "no code change: the findings concern the spec",
      artifact: "The spec needs a revision of the export criterion.",
      no_change: true,
    },
  };
  // Calls: plan review, the plan's validate task, final validation (fail), the no-change fix, final
  // validation again (fail, the same findings). The loop must stop there, without a third round.
  const t = await libraryRig({
    script: { validator: [PASS, PASS, FAIL, FAIL, PASS], builder: [builder, NO_CHANGE] },
  });
  await t.rig.poll();
  await t.settle("paused");
  expect(await t.rig.markers()).toContain("needs-human");
  expect(t.rig.scripted.callsFor("validator")).toHaveLength(4);
  expect(t.rig.scripted.callsFor("builder")).toHaveLength(2);
  const pause = (await t.rig.comments()).find((c) => c.includes("Punch-out: qa-replan"));
  expect(pause).toContain("The plan or spec needs to change");
  expect(t.branches()).toHaveLength(0);
});

// [library-qa] AC2: a QA failure that a builder fixes keeps its rounds and completes without a pause.
test("[library-qa] a QA failure that a builder fixes completes the loop with no pause", async () => {
  const t = await libraryRig({
    script: { validator: [PASS, PASS, FAIL, PASS, PASS], builder: [builder, fixing] },
  });
  await t.rig.poll();
  await t.settle("success");
  expect(await t.rig.markers()).not.toContain("needs-human");
  expect(t.rig.scripted.callsFor("builder")).toHaveLength(2);
  expect(t.rig.scripted.callsFor("validator")).toHaveLength(5);
  expect(t.branches()).toHaveLength(1);
});

test("[e2e-selfhost-readiness] a replan verdict in QA pauses at qa-replan at once, without a fix or another validation, and validates again after approval", async () => {
  const REPLAN: Reply = {
    ok: {
      status: "replan",
      summary: "the design is wrong",
      artifact: "The export needs a new API.",
    },
  };
  // Calls: plan review, the plan's validate task, final validation (replan), final validation again,
  // then the pr-title step (the last reply, PASS, repeats).
  const t = await libraryRig({ script: { validator: [PASS, PASS, REPLAN, PASS] } });
  await t.rig.poll();
  await t.settle("paused");
  expect(await t.rig.markers()).toContain("needs-human");
  expect(t.rig.scripted.callsFor("validator")).toHaveLength(3);
  expect(t.ran()).not.toContain("fix");
  expect(t.branches()).toHaveLength(0);

  await t.answer("Add the API in a separate issue; keep this one to the writer.");
  await t.settle("success");
  expect(t.rig.scripted.callsFor("validator")).toHaveLength(5);
  expect(t.branches()).toHaveLength(1);
});

test("[e2e-selfhost-readiness] a QA fixer that asks for a replan pauses at qa-replan before committing, then fixes again after approval", async () => {
  const FIX_REPLAN: Reply = {
    ok: {
      status: "replan",
      summary: "the fix needs a file outside the plan",
      needed_paths: ["src/api/**"],
      reason: "the export needs a new API",
    },
  };
  // Calls: plan review, the plan's validate task, final validation (fail), final validation again.
  const t = await libraryRig({
    script: { validator: [PASS, PASS, FAIL, PASS], builder: [builder, FIX_REPLAN, fixing] },
  });
  await t.rig.poll();
  await t.settle("paused");
  expect(await t.rig.markers()).toContain("needs-human");
  expect(t.rig.scripted.callsFor("validator")).toHaveLength(3);
  expect(t.rig.scripted.callsFor("builder")).toHaveLength(2);
  expect(t.branches()).toHaveLength(0);

  await t.answer("Add the API in a separate issue; keep this one to the writer.");
  await t.settle("success");
  expect(t.rig.scripted.callsFor("builder")).toHaveLength(3);
  expect(t.rig.scripted.callsFor("validator")).toHaveLength(5);
  expect(t.branches()).toHaveLength(1);
});

test("[e2e-selfhost-readiness] a QA fixer's replan with an edit outside the plan scope is rejected by scope before the pause", async () => {
  const REQUEST = {
    status: "replan",
    needed_paths: ["src/api/**"],
    reason: "the export needs a new API",
  };
  // Attempt 1 edits outside every task scope and asks for a replan; the scope guard rejects it, so
  // the pause is not reached. Attempt 2 reverts the stray file and asks again, and only then pauses.
  const strays: Reply = writes("docs/outside.md", "fix: x", { ...REQUEST, summary: "needs more" });
  const reverts: Reply = (spec) => {
    rmSync(join(spec.cwd, "docs"), { recursive: true, force: true });
    return { ok: { ...REQUEST, summary: "needs more" } };
  };
  const t = await libraryRig({
    script: { validator: [PASS, PASS, FAIL, PASS], builder: [builder, strays, reverts] },
  });
  await t.rig.poll();
  await t.settle("paused");
  expect(await t.rig.markers()).toContain("needs-human");
  // The build task, the rejected fix attempt, and the clean replan request.
  expect(t.rig.scripted.callsFor("builder")).toHaveLength(3);
  expect(existsSync(join(t.rig.repo, "docs", "outside.md"))).toBe(false);
});

test("[e2e-selfhost-readiness] a rejected punch-out ends the run failed with reason rejected and the failed marker", async () => {
  const t = await libraryRig({ script: { architect: [BLOCKED] } });
  await t.rig.poll();
  await t.settle("paused");
  await t.rig.fx.advanceTime();
  await t.rig.fx.human.removeMarker(t.rig.key, "trigger");
  await t.rig.poll();
  await t.settle("failed");
  expect(t.rig.store.exportRun(t.runId())?.events.at(-1)).toMatchObject({
    kind: "finished",
    outcome: "failed",
    reason: "rejected",
  });
  expect(await t.rig.markers()).toContain("failed");
});

test("[e2e-selfhost-readiness] every run's definitions are recorded with eval status never_evaluated", async () => {
  const t = await libraryRig();
  await t.rig.poll();
  await t.settle("success");
  const defs = t.rig.store.getRunDefinitions(t.runId());
  const builtIn = defs.filter((d) => d.source_layer === "built_in");
  expect(builtIn.map((d) => `${d.kind}:${d.name}`).sort()).toEqual([
    "agent:architect",
    "agent:builder",
    "agent:documenter",
    "agent:intake",
    "agent:validator",
    "workflow:issue-to-pr",
  ]);
  expect(defs.every((d) => d.eval_status === "never_evaluated")).toBe(true);
});
