import { join } from "node:path";
import { expect, test } from "vitest";
import { RunScheduler } from "../../src/runs/scheduler.js";

test("[scheduler] capacity honors the global cap", () => {
  const s = new RunScheduler({ globalCap: 2, perProjectCap: () => 5 });
  expect(s.tryAcquire("a").ok).toBe(true);
  expect(s.tryAcquire("b").ok).toBe(true);
  const third = s.tryAcquire("c");
  expect(third).toMatchObject({ ok: false, cap: "global", running: 2, value: 2 });
  if (!third.ok) expect(third.setting).toContain("concurrency.global");
});

test("[scheduler] capacity honors the lower of the project cap and the global cap", () => {
  const s = new RunScheduler({ globalCap: 3, perProjectCap: (p) => (p === "a" ? 1 : 9) });
  expect(s.tryAcquire("a").ok).toBe(true);
  const second = s.tryAcquire("a");
  expect(second).toMatchObject({ ok: false, cap: "project", running: 1, value: 1 });
  if (!second.ok) expect(second.setting).toContain("concurrency.per_project");
  // A project cap above the global cap is lowered to it: b is stopped by the global cap at 3.
  expect(s.tryAcquire("b").ok).toBe(true);
  expect(s.tryAcquire("b").ok).toBe(true);
  expect(s.tryAcquire("b")).toMatchObject({ ok: false, cap: "global", value: 3 });
});

test("[scheduler] a released run (paused or finished) does not count against either cap", () => {
  const s = new RunScheduler({ globalCap: 1, perProjectCap: () => 1 });
  expect(s.tryAcquire("a").ok).toBe(true);
  expect(s.tryAcquire("a").ok).toBe(false);
  s.release("a");
  expect(s.running()).toBe(0);
  expect(s.tryAcquire("a").ok).toBe(true);
});

test("[scheduler] the per-project cap is read at acquire time, so a settings change applies", () => {
  let cap = 1;
  const s = new RunScheduler({ globalCap: 5, perProjectCap: () => cap });
  expect(s.tryAcquire("a").ok).toBe(true);
  expect(s.tryAcquire("a").ok).toBe(false);
  cap = 2;
  expect(s.tryAcquire("a").ok).toBe(true);
});

test("[scheduler] release never goes below zero", () => {
  const s = new RunScheduler({ globalCap: 1, perProjectCap: () => 1 });
  s.release("a");
  expect(s.running()).toBe(0);
  expect(s.running("a")).toBe(0);
});

test("[scheduler] a refusal names where the cap that stopped the run came from", () => {
  const s = new RunScheduler({
    globalCap: 5,
    perProjectCap: (p) => (p === "a" ? { value: 1, source: "project_settings" } : 1),
  });
  s.tryAcquire("a");
  s.tryAcquire("b");
  const fromProject = s.tryAcquire("a");
  expect(fromProject).toMatchObject({ ok: false, cap: "project", source: "project_settings" });
  if (!fromProject.ok)
    expect(fromProject.setting).toContain(join("projects", "<alias>", "settings.yaml"));
  if (!fromProject.ok) expect(fromProject.setting).not.toContain(".argonyx/settings.yaml");
  // A plain number is the user's setting.
  expect(s.tryAcquire("b")).toMatchObject({ ok: false, cap: "project", source: "user_settings" });
  const g = new RunScheduler({ globalCap: 1, perProjectCap: () => 5 });
  g.tryAcquire("a");
  expect(g.tryAcquire("b")).toMatchObject({ ok: false, cap: "global", source: "user_settings" });
});
