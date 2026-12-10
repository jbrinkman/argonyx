import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  formatLimitNotice,
  LIMIT_KEYS,
  type LimitKey,
  type LimitNotice,
} from "../../src/engine/notices.js";

const keys = Object.keys(LIMIT_KEYS) as LimitKey[];

function example(key: LimitKey, extra: Partial<LimitNotice> = {}): LimitNotice {
  return {
    key,
    scope: "run arg-26-r1, step execute/add-export (agent builder)",
    value: 600,
    source: "agent",
    locator: "agents/builder/agent.md: timeout_seconds",
    ceiling: 7200,
    effect: "the step was stopped and counted as a failed attempt",
    adjust: [],
    ...extra,
  };
}

describe("[limit-notices] every limit key is described", () => {
  test.each(keys)(
    "%s has a title, a unit, what it limits, an adjust instruction, and a formatted example",
    (key) => {
      const d = LIMIT_KEYS[key];
      expect(d.title.length).toBeGreaterThan(0);
      expect(d.unit.length).toBeGreaterThan(0);
      expect(d.what.length).toBeGreaterThan(0);
      expect(d.adjust.length).toBeGreaterThan(0);
      for (const line of d.adjust) expect(line.length).toBeGreaterThan(0);

      const text = formatLimitNotice(example(key));
      const lines = text.split("\n");
      expect(lines[0]).toBe(`LIMIT HIT: ${d.title} (${key})`);
      expect(lines[1]).toMatch(/^Where: run arg-26-r1/);
      expect(lines[2]).toBe(
        `Limit: 600 ${d.unit}, set by agents/builder/agent.md: timeout_seconds (ceiling 7200)`,
      );
      expect(lines[3]).toMatch(/^Effect: /);
      expect(lines[4]).toMatch(/^To change it: /);
      expect(text).toContain(d.adjust[0] as string);
    },
  );
});

test("[limit-notices] the documented step timeout example is reproduced in the fixed shape", () => {
  const text = formatLimitNotice(
    example("step_timeout_seconds", {
      scope: "run arg-26-r1, step execute/add-export/attempt2 (agent builder)",
      effect:
        "the step was stopped after 600 seconds and counted as a failed attempt; 1 attempt remains.",
    }),
  );
  expect(text).toBe(
    [
      "LIMIT HIT: step timeout (step_timeout_seconds)",
      "Where: run arg-26-r1, step execute/add-export/attempt2 (agent builder)",
      "Limit: 600 seconds, set by agents/builder/agent.md: timeout_seconds (ceiling 7200)",
      "Effect: the step was stopped after 600 seconds and counted as a failed attempt; 1 attempt remains.",
      "To change it: set timeout_seconds on the step or in the agent file, or raise limits.defaults.step_timeout_seconds in settings.yaml. The most it can be set to is limits.ceilings.step_timeout_seconds (7200).",
    ].join("\n"),
  );
});

test("[limit-notices] advice that names the project settings file names the one in the config folder", () => {
  const advice = keys.flatMap((k) => LIMIT_KEYS[k].adjust).join("\n");
  expect(advice).not.toContain(".argonyx/settings.yaml");
  expect(LIMIT_KEYS.gate_timeout_seconds.adjust.join("\n")).toContain(
    join("projects", "<alias>", "settings.yaml"),
  );
  expect(LIMIT_KEYS.concurrency_per_project.adjust.join("\n")).toContain(
    join("projects", "<alias>", "settings.yaml"),
  );
});

test("[limit-notices] a notice contains no secret", () => {
  const text = formatLimitNotice(
    example("max_attempts", {
      effect: "failed with token=abcd1234efgh and sk-abcdefghijklmnopqrstuvwxyz",
    }),
  );
  expect(text).not.toContain("abcd1234efgh");
  expect(text).not.toContain("sk-abcdefghijklmnopqrstuvwxyz");
  expect(text).toContain("[REDACTED]");
});

test("[limit-notices] a limit without a ceiling omits the ceiling clause", () => {
  const text = formatLimitNotice(example("max_replans", { ceiling: undefined } as never));
  expect(text).not.toContain("ceiling");
  expect(text).not.toContain("The most it can be set to");
});
