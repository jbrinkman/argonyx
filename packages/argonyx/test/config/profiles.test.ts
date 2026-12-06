import { describe, expect, it } from "vitest";
import {
  isModelAllowed,
  missingTiers,
  resolveProfile,
  snapshotProfile,
} from "../../src/config/profiles.js";
import { DEFAULT_USER_SETTINGS, type UserSettings } from "../../src/config/user-settings.js";

const settings: UserSettings = {
  ...DEFAULT_USER_SETTINGS,
  active_profile: "work",
  profiles: {
    work: { tiers: { reasoning: "a/big", build: "a/small" } },
    home: { tiers: { reasoning: "b/big", build: "b/small" } },
    env: { tiers: { reasoning: "c/big" } },
  },
};

describe("profiles (spec 08 R4)", () => {
  it("precedence is flag, then ARGONYX_PROFILE, then active_profile", () => {
    const pick = (flag?: string, env?: string) => {
      const r = resolveProfile(settings, { flag, env });
      return r.ok ? r.profile.name : r.error;
    };
    expect(pick("home", "env")).toBe("home");
    expect(pick(undefined, "env")).toBe("env");
    expect(pick()).toBe("work");
  });

  it("an unknown profile returns an error value naming it", () => {
    const r = resolveProfile(settings, { flag: "nope" });
    expect(r).toEqual({ ok: false, error: expect.stringContaining('"nope"') });
  });

  it("the snapshot hash is stable for equal profiles and changes when a tier changes", () => {
    const a = snapshotProfile({ name: "p", tiers: { reasoning: "x/1", build: "x/2" } });
    const sameOrderSwapped = snapshotProfile({
      name: "p",
      tiers: { build: "x/2", reasoning: "x/1" },
    });
    const changed = snapshotProfile({ name: "p", tiers: { reasoning: "x/1", build: "x/3" } });
    expect(sameOrderSwapped).toEqual(a);
    expect(changed.hash).not.toBe(a.hash);
    expect(a.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("allowed_models empty allows any model and a non-empty list rejects others", () => {
    expect(isModelAllowed({ allowed_models: [] }, "any/model")).toBe(true);
    expect(isModelAllowed({ allowed_models: ["a/big"] }, "a/big")).toBe(true);
    expect(isModelAllowed({ allowed_models: ["a/big"] }, "z/other")).toBe(false);
  });

  it("missingTiers lists tiers the profile does not map", () => {
    const r = resolveProfile(settings, { flag: "env" });
    if (!r.ok) throw new Error("profile");
    expect(missingTiers(r.profile, ["reasoning", "build", "build", "cheap"])).toEqual([
      "build",
      "cheap",
    ]);
  });
});
