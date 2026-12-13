import { describe, expect, it } from "vitest";
import { type LimitKey, resolveLimits } from "../../src/config/limits.js";
import { parseProjectSettings } from "../../src/config/project-settings.js";
import { DEFAULT_USER_SETTINGS } from "../../src/config/user-settings.js";
import type { AgentDoc, WorkflowDoc } from "../../src/definitions/schemas.js";
import { SETTINGS_LABEL } from "../support/settings-label.js";

const ALL: LimitKey[] = [
  "max_step_executions",
  "max_attempts",
  "max_iterations",
  "max_rounds",
  "step_timeout_seconds",
  "max_replans",
  "review_max_iterations",
  "max_result_retries",
  "follow_up_limit",
  "gate_timeout_seconds",
  "concurrency_global",
  "concurrency_per_project",
  "max_consecutive_interruptions",
  "max_delivery_attempts",
];
const user = DEFAULT_USER_SETTINGS;
const workflow = (limits: WorkflowDoc["limits"], policies?: WorkflowDoc["policies"]) => ({
  doc: { kind: "workflow", name: "w", steps: [], punchOuts: {}, limits, policies } as WorkflowDoc,
  locator: "workflows/w/workflow.yaml",
});
const agent = (timeoutSeconds?: number) => ({
  doc: { kind: "agent", name: "builder", timeoutSeconds } as AgentDoc,
  locator: "agents/builder/agent.md",
});

describe("resolveLimits (spec 08 D12)", () => {
  it("returns value, source, locator for every limit key", () => {
    const limits = resolveLimits({ userSettings: user });
    for (const key of ALL) {
      expect(limits[key], key).toMatchObject({
        value: expect.any(Number),
        source: expect.any(String),
        locator: expect.any(String),
      });
    }
    expect(limits.step_timeout_seconds).toEqual({
      value: 600,
      source: "user_settings",
      locator: "settings.yaml: limits.defaults.step_timeout_seconds",
      ceiling: 7200,
    });
    expect(limits.concurrency_per_project.value).toBe(10);
  });

  it("the lowest value wins, and the locator names the file and key that set it", () => {
    const project = parseProjectSettings({ limits: { max_attempts: 2 } }).settings;
    const limits = resolveLimits({
      userSettings: user,
      projectSettings: project,
      workflow: workflow({ maxAttempts: 4, maxRounds: 1 }),
    });
    expect(limits.max_attempts).toMatchObject({
      value: 2,
      source: "project_settings",
      locator: `${SETTINGS_LABEL}: limits.max_attempts`,
    });
    expect(limits.max_rounds).toMatchObject({
      value: 1,
      source: "workflow",
      locator: "workflows/w/workflow.yaml: limits.max_rounds",
    });
  });

  it("a value above the ceiling is clamped to it", () => {
    const limits = resolveLimits({ userSettings: user, workflow: workflow({ maxAttempts: 99 }) });
    expect(limits.max_attempts.value).toBe(3);
    const clamped = resolveLimits({
      userSettings: {
        ...user,
        limits: { ...user.limits, ceilings: { ...user.limits.ceilings, max_attempts: 2 } },
      },
    });
    expect(clamped.max_attempts.value).toBe(2);
  });

  it("the step timeout base is the step, else the agent, else the default; workflow and project only lower it", () => {
    expect(
      resolveLimits({ userSettings: user, agent: agent(900) }).step_timeout_seconds,
    ).toMatchObject({
      value: 900,
      source: "agent",
      locator: "agents/builder/agent.md: timeout_seconds",
    });
    expect(
      resolveLimits({
        userSettings: user,
        agent: agent(900),
        step: { timeoutSeconds: 1200, locator: "workflows/w/workflow.yaml: steps[0]" },
      }).step_timeout_seconds,
    ).toMatchObject({ value: 1200, source: "step" });
    // A workflow value above the base does not raise it.
    expect(
      resolveLimits({
        userSettings: user,
        agent: agent(900),
        workflow: workflow({ stepTimeoutSeconds: 2000 }),
      }).step_timeout_seconds.value,
    ).toBe(900);
    expect(
      resolveLimits({
        userSettings: user,
        agent: agent(900),
        workflow: workflow({ stepTimeoutSeconds: 300 }),
      }).step_timeout_seconds,
    ).toMatchObject({ value: 300, source: "workflow" });
    // The ceiling is the absolute maximum.
    expect(
      resolveLimits({ userSettings: user, agent: agent(99999) }).step_timeout_seconds.value,
    ).toBe(7200);
  });

  it("review, gate, and cap limits report their own sources", () => {
    const project = parseProjectSettings({
      concurrency: { per_project: 2 },
      gates: { final: [{ name: "check", run: "x", timeout_seconds: 120 }] },
    }).settings;
    const limits = resolveLimits({
      userSettings: user,
      projectSettings: project,
      workflow: workflow({}, { p: { review: { agent: "r", maxIterations: 2 } } }),
    });
    expect(limits.review_max_iterations).toMatchObject({
      value: 2,
      source: "step",
      locator: "workflows/w/workflow.yaml: policies.p.review.max_iterations",
    });
    expect(limits.gate_timeout_seconds).toMatchObject({
      value: 120,
      source: "gate",
      locator: `${SETTINGS_LABEL}: gates.final[0].timeout_seconds`,
    });
    expect(limits.concurrency_per_project).toMatchObject({ value: 2, source: "project_settings" });
  });

  it("max_delivery_attempts defaults to 3 from user settings, and a user value of 5 resolves to 5", () => {
    expect(resolveLimits({ userSettings: user }).max_delivery_attempts).toEqual({
      value: 3,
      source: "user_settings",
      locator: "settings.yaml: max_delivery_attempts",
    });
    expect(
      resolveLimits({ userSettings: { ...user, max_delivery_attempts: 5 } }).max_delivery_attempts,
    ).toMatchObject({ value: 5, source: "user_settings" });
  });
});
