import { createHash } from "node:crypto";
import type { Profile, UserSettings } from "./user-settings.js";

export interface ResolvedProfile {
  name: string;
  tiers: Record<string, string>;
}

export type ProfileResult = { ok: true; profile: ResolvedProfile } | { ok: false; error: string };

/** Precedence: `--profile` flag, then `ARGONYX_PROFILE`, then `active_profile`. */
export function resolveProfile(
  settings: Pick<UserSettings, "active_profile" | "profiles">,
  sources: { flag?: string | undefined; env?: string | undefined },
): ProfileResult {
  const name =
    [sources.flag, sources.env].find((v) => v !== undefined && v !== "") ?? settings.active_profile;
  const profile: Profile | undefined = Object.hasOwn(settings.profiles, name)
    ? settings.profiles[name]
    : undefined;
  if (!profile) {
    const known = Object.keys(settings.profiles);
    return {
      ok: false,
      error: `unknown profile "${name}" (defined: ${known.length === 0 ? "none" : known.join(", ")})`,
    };
  }
  return { ok: true, profile: { name, tiers: { ...profile.tiers } } };
}

function canonical(profile: ResolvedProfile): string {
  const tiers = Object.fromEntries(
    Object.entries(profile.tiers).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  return JSON.stringify({ name: profile.name, tiers });
}

/** Canonical JSON and its sha-256, stored on the run. Key order does not matter. */
export function snapshotProfile(profile: ResolvedProfile): { json: string; hash: string } {
  const json = canonical(profile);
  return { json, hash: createHash("sha256").update(json).digest("hex") };
}

/** True when `allowed_models` is empty or lists the model. */
export function isModelAllowed(
  settings: Pick<UserSettings, "allowed_models">,
  model: string,
): boolean {
  return settings.allowed_models.length === 0 || settings.allowed_models.includes(model);
}

/** Tiers an agent set uses that the profile does not map. */
export function missingTiers(profile: ResolvedProfile, required: Iterable<string>): string[] {
  return [...new Set(required)].filter((tier) => !Object.hasOwn(profile.tiers, tier)).sort();
}
