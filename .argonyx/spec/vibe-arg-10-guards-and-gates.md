# vibe-arg-10: Guards and gates

Status: draft for owner review
Issue: #11
Epic: mvp
Depends on: vibe-arg-09
Read first: `.argonyx/spec/README.md`

## 1. Goal

Supply the deterministic checks the engine applies between steps: the built-in guards (`schema`, `scope`, `no_binaries`), the gate runner that executes a project's own validation commands under strict rules, the gate-aware guards, command guards, a worktree snapshot utility, and the scope-aware tool policy. After this spec, a builder agent's output is checked by engine code that the agent cannot name, skip, or reorder, and a project's gates run from the default branch's settings so an agent cannot weaken the checks that apply to its own run.

## 2. Decisions

| # | Decision |
|---|---|
| D1 | Three guard kinds exist: built-in (TypeScript in this repo), command (a project's gates and any workflow-declared command, authored by a human and reviewed in Git), and agent (a reviewer agent returning a verdict). Only built-in and command guards are in the MVP. Custom guard modules from outside this repo are not supported. |
| D2 | A guard returns `pass`, `retry`, `fail`, or `punch_out` with a reason and structured evidence. `retry` re-runs the step with the feedback, up to `max_attempts`. |
| D3 | Plans carry no commands. LLM-authored shell commands run by the engine are a prompt-injection path from untrusted issue text. Scope checks are the structured plan `scope` field plus the `scope` guard and a project-level list of protected paths. |
| D4 | Each project defines its own gates in `.argonyx/settings.yaml`, read from the default branch through git, so an agent in a worktree cannot edit the gates that apply to its run. Gates are only code validation (build, lint, format, tests, type checks) by convention and documentation. There is no `kind` field. |
| D5 | A gate is `{ name, run, shell?, when_changed? }`. `run` is a single command or a multi-line script; a block scalar runs as one script, and `sh` scripts run with `set -e`. `shell` is optional (for example `pwsh` on Windows). `when_changed` is a list of path globs; the gate runs only if the diff touches them. Two lists: `after_each_task` and `final`. |
| D6 | Three rules are enforced regardless of the command: a gate may not change the worktree (checked after each gate, so format checks must run in check mode), gates run with a timeout, and gates come only from the default branch's settings. Owner decision: gates run in the user's normal environment with the real home directory, with no allowlist, temporary `HOME`, or secret filtering, because restricting the environment is security theater when agent shells run with the same access and it makes gates slow (package manager caches live under `HOME`). The risk is accepted and a real sandbox is later work. |
| D7 | Gates run by the engine; an agent's report of its own test results is self-attestation and is never trusted over a gate result. |
| D8 | Until gates are committed to the default branch, a run cannot pass the QA step. This fails safe. |

## 3. Scope Coverage

| # | Requirement | Delivered by |
|---|---|---|
| R1 | Worktree snapshot and diff utility used by the guards and the gate runner | `snapshot` |
| R2 | Built-in guards `schema`, `scope`, `no_binaries` | `builtin-guards` |
| R3 | Gate runner with shell handling, `when_changed`, the gate environment, timeout, output capture, and the worktree-unchanged check | `gate-runner` |
| R4 | Gate guards: `gates.after_each_task`, `gates.final`, and the `gates_run` and `gates_verify` pair for steps with `gates:` | `gate-guards` |
| R5 | Command guards from workflow declarations | `gate-guards` |
| R6 | The guard registry with the MVP guard names | `registry` |
| R7 | The scope-aware tool policy for `beforeToolCall` | `tool-policy` |
| R8 | Gate runs, guard results, and evidence recorded in the audit store | `gate-runner`, `builtin-guards` |
| R9 | Commit helper that runs the project's git hooks, and the Conventional Commit message validator | `commit-helper` |

## 4. Deferred work

none. Non-goals: agent guards and adversarial review, hooks and sentinel files, custom guard modules, bypass-test suites (later work), blocking on failing evals.

## 5. Design

**Location.** `packages/argonyx/src/guards/{registry.ts,schema.ts,scope.ts,no-binaries.ts,gate-guards.ts,tool-policy.ts,index.ts}` and `src/gates/{runner.ts,shell.ts,env.ts,snapshot.ts,globs.ts}`. New dependency: `picomatch` (MIT) for glob matching, justified in the PR.

**Snapshot (`gates/snapshot.ts`).** `snapshotWorktree(worktreePath, exec): Promise<WorktreeSnapshot>` where `WorktreeSnapshot = { head: string; files: Record<string, string> }`. `head` is `git rev-parse HEAD`. `files` maps each path reported by `git status --porcelain=v1 -z --untracked-files=all` (which respects ignore rules, so ignored build output is not listed) to the hash from `git hash-object --stdin-paths` for existing files, or `"deleted"`. `diffSnapshots(before, after): string[]` returns the sorted paths whose entry differs or that appear in only one, plus paths changed between `before.head` and `after.head` through `git diff --name-only <before> <after>`. All git calls use `execFile` with argument arrays. `changedSinceBase(worktreePath, baseSha, exec)` returns the paths changed relative to the run's base commit (`git diff --name-only <baseSha>` plus untracked files); gates use it for `when_changed`.

**Built-in guards.** Each implements `Guard` from spec 09.

- **`schema`** (post): re-validates the stored result envelope against the agent's `result` schema and requires a string `status`. Invalid: `retry` with the validation errors as the reason.
- **`scope`** (post, for steps that change files): `changed = diffSnapshots(input.snapshotBefore, snapshotAfter)`. A path matching a project `protected_paths` glob is a hard violation: `fail` with the paths as evidence (a protected path is a boundary, not a mistake to retry). A path outside the active task `scope` globs (`input.taskScope`, absent means no scope check) is `retry` with the offending paths listed. Paths under `.argonyx/worktrees/` and the engine's own spec files are ignored. No change at all is `pass`.
- **`no_binaries`** (post): for each added or modified path in `changed`, read the first 8000 bytes; a NUL byte marks it binary. Any binary file is `retry` naming the files. There is no allowlist in the MVP.

**Gate runner (`gates/runner.ts`).** `runGates({ gates, worktreePath, baseSha, projectSettings, exec, recorder, signal })` runs the listed gates in order, stopping at the first failure only when a `stopOnFail` option is true (default true) and returns `GateRunResult[]` (`{ name, ran, passed, exitCode, durationMs, timedOut, worktreeUnchanged, output }`).

For each gate: skip with `ran: false` when `when_changed` is set and no changed path (from `changedSinceBase`) matches any glob; take a worktree snapshot; resolve the shell (`shell.ts`); run; take a second snapshot; compare.

- **Shell (`shell.ts`).** Default `sh`: `execFile("sh", ["-ec", script])`, which gives `set -e`; for a single-line `run` the same call is used. `shell: pwsh` runs `pwsh -NoProfile -NonInteractive -Command <script>`; `shell: cmd` runs `cmd /d /s /c <script>`; `shell: bash` runs `bash -ec <script>`. Any other value is a validation error at load. If `sh` is not on `PATH` (for example on Windows without Git for Windows) and no `shell` is given, the gate fails with the message "no default shell; set `shell:` on the gate". The `run` text comes from the default branch settings and is the only command text the engine ever executes from a project; it is never built from issue text or agent output.
- **Environment (`env.ts`).** The child environment is the parent environment unchanged, including the real `HOME`, so package manager caches and tool configuration work and gates stay fast. Only two non-interactive defaults are added when not already set: `CI=1` and `GIT_TERMINAL_PROMPT=0`. There is no allowlist, no temporary `HOME`, and no filtering of variable names. Accepted risk (owner decision): agent-written code that runs during a gate, like the builder's own shell, can read anything the user can read, including tokens and credential files. A real sandbox is later work. `docs/guards-and-gates.md` states this plainly.
- **Timeout.** Per-gate `timeout_seconds` (default 600, not above the `step_timeout_seconds` ceiling); on expiry the process tree is killed (`SIGTERM`, then `SIGKILL` after 5 seconds) and the gate fails with `timedOut`.
- **Output.** stdout and stderr are captured (capped at 1 MiB, keeping the tail), redacted by the store on write, and stored as a payload; the result keeps the last 4000 characters for feedback.
- **Worktree rule.** If the two snapshots differ the gate fails with reason `worktree_modified` and the changed paths as evidence, even when the command exited 0. The engine does not revert the change.
- Each run records a `gate_runs` row: name, command hash, shell, exit code, duration, timed-out flag, output hash, and `worktree_unchanged`.

**Setup commands.** `runGates` also runs a project's `setup` list (`kind: "setup"`), once per new worktree, called by spec 13 before the engine starts. Setup entries use the same shell handling, environment, and timeout as gates (default 600 seconds, per-entry `timeout_seconds`, with the same limit notice naming the setup command), stop at the first failure, and are recorded as `gate_runs` rows named `setup:<name>` under a `setup` step. The worktree-unchanged rule applies: setup may create ignored files (`node_modules`, build caches) and must not modify tracked or non-ignored files, so a setup command that rewrites a lockfile fails (use `--frozen-lockfile`, `npm ci`, and similar). Setup commands come only from the default branch settings, so an agent cannot change them. Setup runs once per worktree, not on resume. It runs on every new run, which costs an install each time; package manager caches under the user's real `HOME` keep this fast.

**Gate guards (`guards/gate-guards.ts`).**

- `gates.after_each_task` and `gates.final` (post guards): load the named list from `projectSettings.gates`, run it, and return `pass` when every ran gate passed, else `retry` with a reason listing each failing gate, its exit code, and the output tail. An empty or missing list returns `fail` with reason `no_gates_configured` for `final` (D8) and `pass` with a recorded warning for `after_each_task`.
- Missing or empty list rule for the pair: `gates_run:final` returns `fail` with reason `no_gates_configured` (D8), and `gates_run:after_each_task` passes with a recorded warning, so a step written as `gates: final` cannot pass QA until gates are committed.
- `gates_run:<list>` (pre) and `gates_verify:<list>` (post): the pair that an agent step's `gates: <list>` shorthand expands to. The pre guard runs the list before the agent, returns `pass` with `addInputs: { gate_results: <formatted results> }` so the agent sees them, and stores the results. The post guard returns `retry` (reason "gates failed; the reported status must be fail") when the stored results show any failing gate and the agent's result `status` is not `fail`, and `pass` otherwise. A step cannot report `pass` over a failing gate.
- **Command guard** (`{ command: { name, run, shell?, when_changed? } }` in a workflow): runs through the same runner with the same three rules and the same verdict mapping.

**Registry (`guards/registry.ts`).** `createGuardRegistry(): GuardRegistry` resolves the names `schema`, `scope`, `no_binaries`, `gates.after_each_task`, `gates.final`, `gates_run:<list>`, `gates_verify:<list>`, command objects, and `issue_body` (the factory is exported by spec 11, which adds it to this registry); unknown names return `undefined` (the definition validator rejects them first, through `knownGuards`).

**Commit helper (`gates/commit.ts`) and message validator (`gates/commit-message.ts`).** Decided with the owner: every commit Argonyx makes must pass the project's lint, format, and commit-message checks, so commits run the project's git hooks (no `--no-verify`), and commit messages are written by the agent, not by the engine.

`validateCommitMessage(message): { ok: boolean; findings: string[] }` is a pure check that gives the agent fast feedback before git runs: the header matches `^(feat|fix|refactor|docs|test|perf|build|ci|chore|style|revert)(\([^()\r\n]+\))?!?: \S.*$`, is at most 100 characters, does not end with a period, and its subject does not start with an uppercase letter unless the first word is an acronym (second character also uppercase); a body, if any, is separated from the header by a blank line and each line is at most 100 characters. The project's own `commit-msg` hook (for example commitlint with a scope list) remains the authority and its output is returned as feedback if it rejects the message.

`commitAccepted(worktreePath, message): Promise<CommitResult>` where `CommitResult = { ok: true; sha?: string; skipped?: boolean } | { ok: false; reason: "no_message" | "invalid_message" | "commit_failed"; feedback: string }`:

1. If `git status --porcelain` is empty, return `{ ok: true, skipped: true }` (no commit).
2. If `message` is missing or blank, fail `no_message` with feedback "set commit_message in your result". If `validateCommitMessage` fails, fail `invalid_message` with its findings.
3. `git add -A`, then `git -c user.name=Argonyx -c user.email=argonyx@users.noreply.local -c commit.gpgsign=false commit -F -` with the message on standard input, through `execFile` with argument arrays and the gate environment (the user's normal environment plus `GIT_TERMINAL_PROMPT=0`). No `--no-verify`: the project's hooks run. The commit has the 600-second gate timeout and the process tree is killed on expiry.
4. A non-zero exit (a lint or format hook, a commit-msg hook, or git itself) fails `commit_failed` with the redacted last 4000 characters of the output as feedback. Staged changes are left in the worktree for the agent's next attempt.
5. Success returns the new commit SHA.

Hooks run only if the project's hook setup exists in the worktree. Git skips a missing hooks directory silently, and a project whose hook tool creates its hooks during install (for example Husky's `prepare` script) gets them in a worktree only after that install has run there. The project's `setup` list (below) is how the install runs in every new worktree before any agent starts.

**Tool policy (`guards/tool-policy.ts`).** `makeToolPolicy({ worktreePath, protectedPaths, taskScope? })` returns `(call) => ToolDecision` for the engine's `beforeToolCall`. For tools named `write` or `edit`, take the `path` argument, resolve it against the worktree, and deny with a reason when the resolved path is outside the worktree, matches `protected_paths`, or is outside `taskScope` when one is set. Other tools pass. The policy is an early, best-effort check; the post `scope` guard is the authority because a shell tool can change files without a write tool.

**Hooks this spec relies on, already present in specs 08 and 09:** spec 09's `GuardInput` has `snapshotBefore?: WorktreeSnapshot` and `taskScope?: string[]`; `GuardVerdict` has `addInputs?`; `EngineDeps` has `snapshot?`, `projectSettings`, and `toolPolicy?`; `RunContext` has `baseSha`; the engine's agent step takes one snapshot per step, before its first attempt, when `deps.snapshot` is set and passes it to every attempt (so a file a guard flagged earlier is still judged on a retry), merges `addInputs`, and expands a step's `gates: <list>` into the `gates_run` and `gates_verify` pair. Spec 08's gate schema has `timeout_seconds`. This spec supplies the implementations and wires them into the engine.

## 6. Relevant Files

`packages/argonyx/src/guards/*`, `packages/argonyx/src/gates/*`, `packages/argonyx/test/guards/**`, `packages/argonyx/test/gates/**` (temporary git repository fixtures, fake gate scripts), `docs/guards-and-gates.md`.

## 7. Step-by-step breakdown

1. Implement the snapshot utility with tests, including ignored files and deletions.
2. Implement the shell, environment, and glob helpers.
3. Implement the gate runner with every rule.
4. Implement the built-in guards.
5. Implement the gate guards, the command guard, and the registry.
6. Implement the tool policy.
7. Integrate with the engine (the spec 09 amendments) and write an end-to-end engine test with a scripted builder.
8. Write the documentation.

## 8. Machine-readable plan

```argonyx-plan
version: "1.0"
tasks:
  - id: snapshot
    agent: builder
    description: Implement snapshotWorktree, diffSnapshots, and changedSinceBase using git through execFile.
    dependencies: []
    acceptance_criteria:
      - Edits, additions, deletions, and committed changes are all reported; ignored files are not
      - Paths with spaces and non-ASCII characters are handled through NUL-separated output
    scope:
      - packages/argonyx/src/gates/snapshot.ts
      - packages/argonyx/test/gates
  - id: helpers
    agent: builder
    description: Implement shell resolution, the gate environment builder (the parent environment plus the CI and GIT_TERMINAL_PROMPT defaults), and glob matching with picomatch.
    dependencies: []
    acceptance_criteria:
      - The gate child environment equals the parent environment, with the real HOME, except that CI=1 and GIT_TERMINAL_PROMPT=0 are set when not already set
      - An unknown shell value is rejected; a missing sh with no shell set produces the no-default-shell message
    scope:
      - packages/argonyx/src/gates
      - packages/argonyx/test/gates
  - id: gate-runner
    agent: builder
    description: Implement runGates with when_changed, shell execution, timeout and process-tree kill, output capture, the worktree-unchanged rule, and gate_runs recording.
    dependencies: [snapshot, helpers]
    acceptance_criteria:
      - A gate that exits 0 but modifies a tracked or non-ignored file fails with worktree_modified; one that writes only ignored files passes
      - A gate that exceeds its timeout is killed and fails with timedOut, and a limit notice for gate_timeout_seconds names the gate, its timeout, where it was set, and where to change it
      - A gate with when_changed is skipped when no changed path matches and run when one does
      - Setup entries run in order with the gate environment and timeout, stop at the first failure, are recorded as gate_runs named setup:<name>, and a setup command that modifies a tracked file fails under the worktree rule while one that writes only ignored files passes
      - A gate sees the parent's environment (no variables are removed) and runs with the real HOME, so cached dependencies are reused
      - Every run records a gate_runs row with the output hash
    scope:
      - packages/argonyx/src/gates
      - packages/argonyx/test/gates
  - id: builtin-guards
    agent: builder
    description: Implement the schema, scope, and no_binaries guards.
    dependencies: [snapshot]
    acceptance_criteria:
      - A protected path change fails; an out-of-scope but unprotected change retries with the paths listed; an in-scope change passes
      - A binary file added by the agent triggers no_binaries retry naming the file
      - An invalid stored envelope triggers schema retry with the errors
    scope:
      - packages/argonyx/src/guards
      - packages/argonyx/test/guards
  - id: gate-guards-and-registry
    agent: builder
    description: Implement the gate guards, the gates_run and gates_verify pair, command guards, and the guard registry.
    dependencies: [gate-runner, builtin-guards]
    acceptance_criteria:
      - A final list that is missing or empty fails with no_gates_configured
      - A step with gates: final cannot complete with status pass while a gate failed; the post guard retries with the instruction to report fail
      - gate_results are passed to the agent through addInputs
      - The registry resolves every MVP guard name and returns undefined for others
    scope:
      - packages/argonyx/src/guards
      - packages/argonyx/test/guards
  - id: commit-helper
    agent: builder
    description: Implement validateCommitMessage and commitAccepted with hooks enabled, the fixed Argonyx identity, signing disabled, the message on standard input, and hook output returned as feedback.
    dependencies: [helpers]
    acceptance_criteria:
      - validateCommitMessage accepts valid Conventional Commit messages including scopes, breaking marks, and bodies and rejects an unknown type, a missing colon, an uppercase sentence-case subject, a trailing period, a header over 100 characters, and a body line over 100 characters
      - commitAccepted with a clean tree returns skipped and makes no commit
      - A missing or invalid message fails without running git commit
      - A repository with a failing pre-commit hook makes commitAccepted fail commit_failed with the hook output as feedback and leaves the changes staged; with passing hooks it returns the SHA
      - The command never includes --no-verify and sets the Argonyx identity and commit.gpgsign=false
    scope:
      - packages/argonyx/src/gates/commit.ts
      - packages/argonyx/src/gates/commit-message.ts
      - packages/argonyx/test/gates
  - id: tool-policy
    agent: builder
    description: Implement makeToolPolicy for write and edit tools.
    dependencies: [helpers]
    acceptance_criteria:
      - Writes outside the worktree, to protected paths, or outside the task scope are denied with a reason; in-scope writes pass
      - Path traversal such as ../ and absolute paths outside the worktree are denied
    scope:
      - packages/argonyx/src/guards/tool-policy.ts
      - packages/argonyx/test/guards
  - id: engine-integration
    agent: builder
    description: Wire snapshotWorktree, the guard registry, the tool policy, and commitAccepted into the engine through the spec 09 hooks and write an end-to-end engine test with a scripted builder and a temporary repository.
    dependencies: [gate-guards-and-registry, tool-policy, commit-helper]
    acceptance_criteria:
      - The engine takes one snapshot per step before its first attempt, merges addInputs, expands gates shorthand, and uses the tool policy
      - A scripted builder that edits a protected path fails the run with the origin step recorded; one that edits an in-scope file and passes gates completes
    scope:
      - packages/argonyx/src/engine
      - packages/argonyx/test
  - id: docs
    agent: documenter
    description: Write docs/guards-and-gates.md covering guard kinds, verdicts, the gate rules, the environment limits, and the self-attestation rule.
    dependencies: [engine-integration]
    acceptance_criteria:
      - The accepted risk is stated plainly: gates and agent shells run with the user's full environment and home, and a real sandbox is later work
      - The document explains that gates come only from the default branch
    scope:
      - docs/guards-and-gates.md
  - id: validate
    agent: validator
    description: Run every validation command and verify each acceptance criterion.
    dependencies: [docs]
    acceptance_criteria:
      - Every validation command passes on Node 24 and 26 on all three operating systems
    scope: []
```

## 9. Validation

```
pnpm install --frozen-lockfile
pnpm build
pnpm --filter @argonyx/argonyx test
pnpm check
pnpm audit --audit-level=high
```

## 10. Stage criteria

Advances S4.2 (deterministic checks positioned between steps, automated with no human review between steps) and S4.3 (a guard verdict can punch out, and `fail` is separate from a punch-out). It does not provide adversarial review agents, hooks, or sentinel files, and it has no tested bypass attempts yet.

## 11. Risks and notes

- Accepted risk: gates run with the user's environment and home, the same access the builder's shell has. This was chosen over a restricted environment, which would slow gates (caches live under `HOME`) while protecting little. A real sandbox is later work.
- A gate that legitimately writes non-ignored files (a generated file) fails the worktree rule; the fix belongs in the project's `.gitignore` or the gate command, which is the intended pressure.
- Hooks in a fresh worktree: a hook tool that installs its hooks during dependency install (Husky's `prepare` script sets `core.hooksPath` to a generated, git-ignored directory) has no hooks in a new worktree until the install has run there, and git skips missing hooks silently. The project's `setup` list closes this: a project that uses install-time hooks must put its install in `setup`. A project whose `setup` omits the install can still see a commit pass without its hooks having run.
- The scope guard compares file hashes, not intent; a builder that changes an in-scope file badly passes it. Quality is the validator's and the evals' job.
