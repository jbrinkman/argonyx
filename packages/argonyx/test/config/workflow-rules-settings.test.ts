import { describe, expect, it } from "vitest";
import { parseProjectSettings } from "../../src/config/project-settings.js";

describe("project settings: workflow_rules (workflow security validator)", () => {
  it("settings with no validator keys parse with an empty workflow_rules default and no warnings", () => {
    const parsed = parseProjectSettings({ routing: { default: "issue-to-pr" } });
    expect(parsed.settings.workflow_rules).toEqual({});
    expect(parsed.warnings).toEqual([]);
    expect(parsed.errors).toEqual([]);
  });

  it("an absent settings file also defaults workflow_rules to empty", () => {
    const parsed = parseProjectSettings(undefined);
    expect(parsed.settings.workflow_rules).toEqual({});
    expect(parsed.warnings).toEqual([]);
    expect(parsed.errors).toEqual([]);
  });

  it("raising a known rule to error exposes error for that rule", () => {
    const parsed = parseProjectSettings({
      workflow_rules: { run_input_as_named_input: "error" },
    });
    expect(parsed.settings.workflow_rules.run_input_as_named_input).toBe("error");
    expect(parsed.errors).toEqual([]);
    expect(parsed.warnings).toEqual([]);
  });

  it("an unknown rule id yields exactly one warning and zero errors", () => {
    const parsed = parseProjectSettings({
      workflow_rules: { no_such_rule: "error" },
    });
    expect(parsed.warnings).toHaveLength(1);
    expect(parsed.warnings[0]).toMatch(/no_such_rule/);
    expect(parsed.errors).toEqual([]);
    expect(parsed.settings.workflow_rules).not.toHaveProperty("no_such_rule");
  });

  it("an unknown top-level key yields a warning and zero errors", () => {
    const parsed = parseProjectSettings({ not_a_real_key: true });
    expect(parsed.warnings).toHaveLength(1);
    expect(parsed.warnings[0]).toMatch(/not_a_real_key/);
    expect(parsed.errors).toEqual([]);
  });

  it("a severity other than warning or error is a shape error and is dropped", () => {
    const parsed = parseProjectSettings({
      workflow_rules: { run_input_as_named_input: "fatal" },
    });
    expect(parsed.errors).toHaveLength(1);
    expect(parsed.errors[0]).toMatch(/run_input_as_named_input/);
    expect(parsed.settings.workflow_rules).not.toHaveProperty("run_input_as_named_input");
  });

  it("an unknown rule id with a non-string value still only warns, so settings keep loading (review)", () => {
    const parsed = parseProjectSettings({ workflow_rules: { future_rule: true } });
    expect(parsed.warnings).toHaveLength(1);
    expect(parsed.warnings[0]).toMatch(/future_rule/);
    expect(parsed.errors).toEqual([]);
    expect(parsed.settings.workflow_rules).not.toHaveProperty("future_rule");
  });

  it("a known rule id with a non-string value is a shape error and is dropped (review)", () => {
    const parsed = parseProjectSettings({ workflow_rules: { run_input_as_named_input: true } });
    expect(parsed.errors).toHaveLength(1);
    expect(parsed.errors[0]).toMatch(/run_input_as_named_input/);
    expect(parsed.settings.workflow_rules).not.toHaveProperty("run_input_as_named_input");
  });
});
