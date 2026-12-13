import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadUserSettings, parseUserSettings } from "../../src/config/user-settings.js";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true });
});
function repoWith(settings?: string): string {
  const dir = mkdtempSync(join(tmpdir(), "argonyx-cfg-"));
  dirs.push(dir);
  if (settings !== undefined) writeFileSync(join(dir, "settings.yaml"), settings);
  return dir;
}

const D14 = {
  concurrency: { global: 10, per_project: 10 },
  polling: { poll_interval_minutes: 1, poll_max_backoff_minutes: 15 },
  limits: {
    defaults: {
      max_step_executions: 200,
      max_attempts: 3,
      max_iterations: 3,
      max_rounds: 3,
      step_timeout_seconds: 600,
    },
    ceilings: {
      max_step_executions: 500,
      max_attempts: 5,
      max_iterations: 5,
      max_rounds: 5,
      step_timeout_seconds: 7200,
    },
  },
  max_replans: 2,
  follow_up_limit: 5,
  max_consecutive_interruptions: 3,
  max_delivery_attempts: 3,
};

describe("user settings (spec 08 R3)", () => {
  it("an empty file yields the spec D14 defaults", async () => {
    const { settings, errors, warnings } = await loadUserSettings(repoWith(""));
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
    expect(settings).toMatchObject(D14);
    expect(settings.allowed_models).toEqual([]);
    expect(settings.provider_extensions).toEqual([]);
  });

  it("a missing file yields the same defaults", async () => {
    const { settings, errors } = await loadUserSettings(repoWith());
    expect(errors).toEqual([]);
    expect(settings).toMatchObject(D14);
  });

  it("an unknown key warns and is not an error", () => {
    const { warnings, errors } = parseUserSettings({ surprise: 1, limits: { nope: 2 } });
    expect(errors).toEqual([]);
    expect(warnings).toEqual(["surprise: unknown key", "limits.nope: unknown key"]);
  });

  it("a default above its ceiling is an error", () => {
    const { errors } = parseUserSettings({ limits: { defaults: { max_attempts: 9 } } });
    expect(errors).toEqual(["limits.defaults.max_attempts: 9 is above the ceiling 5"]);
  });

  it("a non-integer poll interval is an error, as is a value below 1", () => {
    expect(parseUserSettings({ polling: { poll_interval_minutes: 1.5 } }).errors).toHaveLength(1);
    expect(parseUserSettings({ polling: { poll_interval_minutes: 0 } }).errors).toHaveLength(1);
  });

  it("a backoff below the interval is an error", () => {
    const { errors } = parseUserSettings({
      polling: { poll_interval_minutes: 5, poll_max_backoff_minutes: 2 },
    });
    expect(errors).toEqual([
      "polling.poll_max_backoff_minutes: must be at least poll_interval_minutes",
    ]);
  });

  it("a type error is an error and the default stays in place", () => {
    const { errors, settings } = parseUserSettings({ max_replans: "two" });
    expect(errors).toEqual(["max_replans: must be an integer of at least 0"]);
    expect(settings.max_replans).toBe(2);
  });

  it("settings absent from an old file take their defaults without error", async () => {
    const { settings, errors } = await loadUserSettings(
      repoWith("active_profile: work\nconcurrency:\n  global: 4\n"),
    );
    expect(errors).toEqual([]);
    expect(settings.active_profile).toBe("work");
    expect(settings.concurrency).toEqual({ global: 4, per_project: 10 });
    expect(settings.follow_up_limit).toBe(5);
  });

  it("malformed YAML is an error value, not a throw", async () => {
    const { errors } = await loadUserSettings(repoWith("a: [1\n"));
    expect(errors[0]).toMatch(/invalid YAML/);
  });

  it("unconfirmed-failure settings default to 3 and 5 when absent", async () => {
    const { settings, errors, warnings } = await loadUserSettings(
      repoWith("active_profile: work\n"),
    );
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
    expect(settings.max_consecutive_unconfirmed_failures).toBe(3);
    expect(settings.unconfirmed_failure_backoff_minutes).toBe(5);
  });

  it("max_consecutive_unconfirmed_failures below 0 is an error, as is a back-off below 1", () => {
    const cap = parseUserSettings({ max_consecutive_unconfirmed_failures: -1 });
    expect(cap.errors).toEqual([
      "max_consecutive_unconfirmed_failures: must be an integer of at least 0",
    ]);
    expect(cap.settings.max_consecutive_unconfirmed_failures).toBe(3);
    const backoff = parseUserSettings({ unconfirmed_failure_backoff_minutes: 0 });
    expect(backoff.errors).toEqual([
      "unconfirmed_failure_backoff_minutes: must be an integer of at least 1",
    ]);
    expect(backoff.settings.unconfirmed_failure_backoff_minutes).toBe(5);
  });

  it("an unknown key next to the new settings still warns and is not an error", async () => {
    const { settings, warnings, errors } = await loadUserSettings(
      repoWith("max_consecutive_unconfirmed_failures: 2\nsurprise: 1\n"),
    );
    expect(errors).toEqual([]);
    expect(warnings).toEqual(["surprise: unknown key"]);
    expect(settings.max_consecutive_unconfirmed_failures).toBe(2);
  });

  it("max_delivery_attempts takes a user value of 5, and 0 is rejected by the schema", () => {
    const ok = parseUserSettings({ max_delivery_attempts: 5 });
    expect(ok.errors).toEqual([]);
    expect(ok.settings.max_delivery_attempts).toBe(5);
    const bad = parseUserSettings({ max_delivery_attempts: 0 });
    expect(bad.errors).toEqual(["max_delivery_attempts: must be an integer of at least 1"]);
    expect(bad.settings.max_delivery_attempts).toBe(3);
  });
});
