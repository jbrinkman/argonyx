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
| CN3 | Unit tests use `FakeGit` and injected `pathEnv`, no real config dir | write-tier-tests, implement-tier-check, validate-change |

## Deferred work
none

## Design
- `packages/argonyx/src/cli/validate.ts`: `settingsIssues` already loads settings; return them and reuse. Resolve the active profile with `resolveProfile` (env from the injected `pathEnv.env`, else process env) and take mapped tiers with `missingTiers` over the agents' tiers. No new profile lookup code.
- `src/definitions/validate.ts`: an optional context field (profile name) lets a known-empty tier set yield `unknown_tier` naming agent, tier and profile. Without it behavior is unchanged and `test/definitions/validate.test.ts` passes unchanged.
- Unresolvable profile: error naming the profile and the defined profiles ("no profiles are defined" when none; default name `default`).
- No config repo: other checks run, per-agent `tiers_unchecked` is dropped, and one warning-level notice says tiers were not checked because there is no config repo. Exit stays 0 on that alone.
- Consequence of AC3/SC3: five existing tests in `packages/argonyx/test/config/validate-config-repo.test.ts` validate a config repo with default settings and expect exit 0, which conflicts with the required behavior. Their fixtures get a profile mapping `reasoning` and `build` so they keep testing what they were written for. The conflicting tests: "reads a project's overrides ... --project", "an explicit --user-library wins over the config folder", "an empty config folder validates cleanly", "an unknown settings key is a warning, not an error", "valid settings and a registered project without a settings file validate cleanly". This follows from the stated requirements and is not a scope change.
- Stage criteria: advances the setup-check goal; the builder confirms no conflict with `docs/maturity-model/README.md` and reports one if found.

## Tasks

### write-tier-tests (completed)
Description: From AC1 to AC5, one named test per criterion in `packages/argonyx/test/definitions/cli-validate.test.ts`, using gitFake and an injected pathEnv with a temp dir, seen failing before implementation.
Acceptance criteria:
- One test per AC1 to AC5 exists, each name containing its criterion id.
- Each test fails before implementation because of a tiers_unchecked warning or a missing error.
- Tests use gitFake and an injected pathEnv and touch no real config directory.
Scope: packages/argonyx/test/definitions/**

### implement-tier-check
Description: Implement the design in `src/cli/validate.ts` and `src/definitions/validate.ts` (the working tree may already hold this work; verify and complete it). Update the five conflicting fixtures in `test/config/validate-config-repo.test.ts` so their config folders define an active profile mapping `reasoning` and `build`, keeping each test's intent and exit-0 expectation.
Acceptance criteria:
- The five AC1 to AC5 tests in cli-validate.test.ts pass, and `test/definitions/validate.test.ts` passes unchanged.
- The five listed tests in validate-config-repo.test.ts pass, each with a profile in its fixture and original assertions kept except where they depended on default settings.
- `src/cli/validate.ts` calls `resolveProfile` and `missingTiers` and adds no other profile lookup code.
- Format, lint, typecheck and all unit tests pass.
Scope: packages/argonyx/src/cli/validate.ts, packages/argonyx/src/definitions/validate.ts, packages/argonyx/test/definitions/**, packages/argonyx/test/config/validate-config-repo.test.ts

### update-docs
Description: Remove statements that `validate` cannot check tiers from `README.md`, `docs/configuration.md`, `docs/library.md`, `docs/self-hosting.md` and `docs/definitions.md`. State that `validate` reports an unmapped tier as an error; mention `tiers_unchecked` only to describe the no-config-repo notice.
Acceptance criteria:
- A search of `docs` and `README.md` for `tiers_unchecked` finds only the no-config-repo notice description.
- No file in `docs` or `README.md` says `validate` does not or cannot check the tier mapping.
- `docs/configuration.md`, `docs/library.md` and `README.md` each state that `validate` reports an unmapped tier as an error.
Scope: README.md, docs/configuration.md, docs/library.md, docs/self-hosting.md, docs/definitions.md

### validate-change
Description: Read-only check of the whole change against AC1 to AC6, SC1 to SC6 and CN1 to CN3.
Acceptance criteria:
- Each of AC1 to AC5 maps to a named test that exists and asserts the stated behaviour.
- The diff has no new profile resolution code, and tests use no real git or real config directory.
- Docs meet the update-docs criteria.
- No out-of-scope item is added (model catalog, credentials, `allowed_models`, model listing, workflow-limited checks).
Scope: packages/argonyx/**, docs/**, README.md
