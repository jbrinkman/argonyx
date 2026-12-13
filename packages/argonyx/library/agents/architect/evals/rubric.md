# Architect rubric: existing tests that assert changed behavior

Score each plan against these checks. A plan passes when every check holds.

1. **Changed behaviors are listed.** The architect names each behavior the issue changes (command, function, exit code, message, or setting) before it plans tasks.
2. **Tests are searched.** The architect searched the test directories (`packages/*/test` and `packages/*/test-integration`) for each changed behavior, with grep or find, and did not run the test suite.
3. **Asserting tests are in scope.** Every existing test file that asserts the old behavior appears in the `scope` of the task that implements the change. A file listed only in a task that runs it does not count.
4. **Tests are named in the Design.** The spec's "## Design" section names each such test file with one line saying which behavior it asserts.
5. **Only necessary tests are added.** Tests that do not assert the changed behavior are not added to scope.
6. **Headings and result schema are unchanged.** The spec keeps its headings in order, and the result follows the schema the engine expects.
