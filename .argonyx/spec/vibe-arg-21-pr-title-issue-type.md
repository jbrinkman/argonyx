# Derive the PR title type from the issue

Issue: #101
Epic: mvp

## Goal

The delivered PR title describes the issue being implemented, even when the spec or all task commits happen to be documentation.

## Decisions

Normalize provider-neutral issue type and labels with trimming and case folding. A recognized explicit issue type wins; otherwise check labels in this order: `bug` or `fix` → `fix`, `enhancement` or `feature` → `feat`, `documentation` or `docs` → `docs`. Without a recognized signal, use `chore`.

## Scope Coverage

| Requirement | Design and validation |
| --- | --- |
| AC1–AC2: Use the issue and ignore plan and task commit types | Action test with an enhancement and different recorded plans and fake task commits |
| AC3: Deterministic selection, including no signal | Input tests for each mapping, explicit type, mixed labels and fallback |
| AC4: Valid and at most 72 characters | Keep the existing title tests and run the generated action title through the Conventional Commit validator |
| AC5: Architect instructions | Built-in definition describes the optional field as legacy and directs new plans to omit it |
| AC6: Documentation | Document the source, precedence and fallback in `docs/actions.md` |

## Deferred work

none

## Design

Snapshot the canonical type in the run input when building it from the issue. The title action consumes only the canonical type, defaulting to `chore` for a legacy input that lacks it. The existing plan envelope still accepts `commit_type` so operator copies and stored plan results remain valid, but title generation ignores it. Subject formatting, task commits and existing PRs are unchanged.

## Tasks and relevant files

1. Write the failing fixture and delivery tests in `packages/argonyx/test/runs/` and `packages/argonyx/test/actions/`.
2. Derive and forward the type in `src/runs/run-input.ts`, `src/engine/types.ts` and `src/actions/pull-request.ts`.
3. Update the built-in architect and `docs/actions.md`; verify the title action still uses only the fake code host in unit tests.

```argonyx-plan
tasks:
  - id: title-source
    agent: builder
    description: Derive the delivered PR type from the issue snapshot.
    dependencies: []
    acceptance_criteria:
      - The same issue produces the same title across different plan and task commit types.
    scope:
      - packages/argonyx/src/actions/pull-request.ts
      - packages/argonyx/src/engine/types.ts
      - packages/argonyx/src/runs/run-input.ts
      - packages/argonyx/test/actions/pull-request.test.ts
      - packages/argonyx/test/actions/delivery.e2e.test.ts
      - packages/argonyx/test/actions/rig.ts
      - packages/argonyx/test/runs/run-input.test.ts
      - packages/argonyx/test/library/consistency.test.ts
      - packages/argonyx/library/agents/architect/agent.md
      - docs/actions.md
  - id: validate-title-source
    agent: validator
    description: Review the mapping, legacy plan compatibility and unchanged title formatting.
    dependencies: [title-source]
    acceptance_criteria:
      - The existing title rules still pass and the issue-to-type mapping is tested.
    scope: []
```

## Validation

Run the focused action and input tests, then `pnpm check`. These are hermetic checks, not a live workflow qualification.

## Stage criteria

Advances S4.4 (end-to-end delivered artifact quality) by validating the title at the delivery action and S4.5 (traceability of step output) by deriving its type from the run's issue snapshot rather than an unrelated plan field.

## Risks

For issues with conflicting type labels, the fixed priority intentionally ignores label order. Older operator definitions can still emit the legacy field and need no migration.
