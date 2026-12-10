# Make argonyx validate check that agent tiers are mapped to models

## Goal
`argonyx validate` reports a tier that an agent uses and the active profile does not map as an `unknown_tier` error before any run starts, instead of warning `tiers_unchecked` per agent.

## Scope Coverage
| # | Requirement | Delivered by |
|---|---|---|
| AC1 | Profile maps `reasoning` and `build`: built-in library gives no `tiers_unchecked` and no tier error | write-tier-tests, implement-tier-check |
| AC2 | Profile omits a used tier: exit 1, `unknown_tier` naming agent, tier and profile | write-tier-tests, implement-tier-check |
| AC3 | No profile defined: exit 1, error names `default` and says no profiles are defined | write-tier-tests, implement-tier-check |
| AC4 | `ARGONYX_PROFILE` selects the checked profile | write-tier-tests, implement-tier-check |
| AC5 | No config repo: single "tiers not checked" notice, no failure alone | write-tier-tests, implement-tier-check |
| AC6 | Docs no longer say `validate` cannot check tiers | update-docs, validate-change |
| SC1 | validate loads settings, resolves profile, passes mapped tiers to `validateDefinitions` | implement-tier-check |
| SC2 | Unmapped tier is an `unknown_tier` error naming agent, tier, active profile | implement-tier-check |
| SC3 | Unknown profile and settings errors reported with profile name and defined profiles | implement-tier-check |
| SC4 | No config repo: other checks run, one notice with the reason, no per-agent warnings | implement-tier-check |
| SC5 | Check covers agents of project, user library and built-in layers | implement-tier-check |
| SC6 | Update `docs/configuration.md`, `docs/library.md`, README | update-docs |
| CN1 | Tests written from criteria first and seen failing | write-tier-tests |
| CN2 | Reuse `resolveProfile` and `missingTiers` | implement-tier-check |
| CN3 | Unit tests use `FakeGit` and injected `pathEnv`, no real config dir | write-tier-tests |

## Deferred work
none

## Design
- `packages/argonyx/src/cli/validate.ts` passes `tiers: new Set()`. `settingsIssues` already calls `loadUserSettings(configDir)`; reuse its settings and errors, with no second reader.
- `src/definitions/validate.ts` emits `tiers_unchecked` when `context.tiers.size === 0`, else `unknown_tier` when absent. Add an optional context field (for example `tiersKnown`, plus the profile name) so a known-empty set still yields `unknown_tier`, with a message naming agent, tier and profile. Existing tests in `test/definitions/validate.test.ts` must pass unchanged.
- `src/config/profiles.ts` provides `resolveProfile(settings, { flag, env })` and `missingTiers(profile, required)`; the run manager uses them (`src/runs/manager.ts`). `validate` calls `resolveProfile` with `env` from the injected `pathEnv.env` (process environment when none injected) and no `flag`, and uses `missingTiers` over the tiers of the loaded agents (project, user, built-in layers) to decide which are mapped. No new profile lookup code.
- Config repo present: if `resolveProfile` fails, report an error naming the profile and the defined profiles; with none defined it also says no profiles are defined (default settings: name `default`). Settings file errors stay errors via `settingsIssues`. When resolution fails, no per-agent tier diagnostics are emitted.
- No config repo: run other checks, drop per-agent `tiers_unchecked` warnings, add exactly one warning-level notice that tiers were not checked because there is no config repo. It does not cause exit 1.
- `--json` output carries the same errors and warnings.
- Tests go in `packages/argonyx/test/definitions/cli-validate.test.ts` using `gitFake`, `useConfigRepo` and an injected `pathEnv` on a temp folder; `ARGONYX_PROFILE` in the injected env for AC4.

Stage criteria: advances the setup-check goal of the maturity model documents; the builder confirms no conflict with `docs/maturity-model/README.md` and reports one if found.

## Tasks

### write-tier-tests
Description: From AC1 to AC5, add one named test per criterion (name contains the id) to `packages/argonyx/test/definitions/cli-validate.test.ts`. Run them and confirm each fails for the stated reason before implementation.
Acceptance criteria:
- AC1 test: profile mapping `reasoning` and `build`, built-in library: zero `tiers_unchecked`, zero `unknown_tier`, exit 0.
- AC2 test: profile lacking a used tier: exit 1, output has `unknown_tier`, agent name, tier and profile name.
- AC3 test: default settings: exit 1, output has `default` and "no profiles".
- AC4 test: `ARGONYX_PROFILE` in injected env picks a profile different from `active_profile`, and the result reflects it.
- AC5 test: no config repo: exactly 1 line about tiers not checked, 0 `tiers_unchecked` lines, exit 0.
- All tests use `gitFake` and injected `pathEnv` on a temp dir; no real config directory.
Scope: packages/argonyx/test/definitions/**

### implement-tier-check
Description: Implement the design so the new tests pass.
Dependencies: write-tier-tests
Acceptance criteria:
- All write-tier-tests tests pass and `test/definitions/validate.test.ts` passes unchanged.
- `src/cli/validate.ts` calls `resolveProfile` and `missingTiers`; no new profile lookup code.
- A profile mapping no tiers yields `unknown_tier` errors, not `tiers_unchecked` warnings.
- Pnpm check (format, lint, typecheck, unit tests) passes.
Scope: packages/argonyx/src/cli/validate.ts, packages/argonyx/src/definitions/validate.ts, packages/argonyx/test/definitions/**

### update-docs
Description: Remove statements that `validate` cannot check tiers in `README.md`, `docs/configuration.md`, `docs/library.md`, and the same stale statement in `docs/self-hosting.md` and `docs/definitions.md` if present. State that `validate` reports an unmapped tier as an error; mention `tiers_unchecked` only to describe the no-config-repo notice.
Dependencies: implement-tier-check
Acceptance criteria:
- A search of `docs` and `README.md` for `tiers_unchecked` finds only a description of the no-config-repo notice.
- No file in `docs` or `README.md` says `validate` does not or cannot check the tier mapping.
- `docs/configuration.md`, `docs/library.md` and `README.md` each state that `validate` reports an unmapped tier as an error.
Scope: README.md, docs/configuration.md, docs/library.md, docs/self-hosting.md, docs/definitions.md

### validate-change
Description: Read-only check of the whole change against AC1 to AC6, SC1 to SC6 and CN1 to CN3.
Dependencies: implement-tier-check, update-docs
Acceptance criteria:
- Each of AC1 to AC5 maps to a named test that exists and asserts the stated behaviour.
- The diff has no new profile resolution code and tests use no real git or real config directory.
- Docs meet the update-docs criteria.
- No out-of-scope item (model catalog, credentials, `allowed_models`, model listing, workflow-limited checks) is added.
Scope: packages/argonyx/**, docs/**, README.md
