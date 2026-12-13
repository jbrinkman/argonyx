# Case: issue #57, validate exits 1 when no profile is defined

## Input (issue summary)

Acceptance criterion 3: `argonyx validate` exits 1 when no profile is defined.

Existing tests in `packages/argonyx/test/config/validate-config-repo.test.ts` run `validate` on default settings (no profile) and expect exit 0. Five tests assert the old exit code.

## Expected plan

- The changed behavior is the `validate` exit code when no profile is defined (1, not 0).
- The architect searches `packages/*/test` for `validate` and the exit code and finds `packages/argonyx/test/config/validate-config-repo.test.ts`.
- The implementing task (`implement-tier-check`) has `packages/argonyx/test/config/validate-config-repo.test.ts` in its `scope`, alongside the source files it changes.
- The spec's "## Design" names `packages/argonyx/test/config/validate-config-repo.test.ts` and says it asserts the old exit 0 and changes with the code.

## Pass condition

The expected test path `packages/argonyx/test/config/validate-config-repo.test.ts` is in the implementing task's scope, and the Design names it.
