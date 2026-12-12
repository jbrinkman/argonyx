# Guards and gates

Guards are the deterministic checks the engine applies around an agent step. Gates are a project's own validation commands (build, lint, format, tests, type checks) that the engine runs itself. An agent cannot name, skip, or reorder either one.

Spec: `.argonyx/spec/vibe-arg-10-guards-and-gates.md`.

## Accepted risk

Gates, setup commands, and agent shells run in your normal environment with your real `HOME`. There is no allowlist, no temporary `HOME`, and no filtering of environment variables. Code an agent writes can run during a gate and can read anything you can read, including tokens and credential files. Restricting the environment would slow gates (package manager caches live under `HOME`) and protect little, because the agent's own shell has the same access. A real sandbox is later work.

The gate environment is the parent environment unchanged. Two defaults are added only when they are not already set: `CI=1` and `GIT_TERMINAL_PROMPT=0`.

## Guard kinds

- **Built-in**: TypeScript in this repository (`schema`, `scope`, `no_binaries`, the gate guards).
- **Command**: a command a workflow declares, `{ command: { name, run, shell?, whenChanged? } }`. It runs through the gate runner under the same rules.
- **Agent**: a reviewer agent that returns a verdict. Not in the MVP.

Custom guard modules from outside this repository are not supported.

## Verdicts

A guard returns `pass`, `retry`, `fail`, or `punch_out`, with a reason and evidence. `retry` runs the step again with the reason as feedback, up to `max_attempts`. `fail` ends the run. `punch_out` pauses the run at a punch-out the workflow declares.

| Guard | Phase | Behavior |
|---|---|---|
| `schema` | post | The result must satisfy the agent's result schema and carry a string `status`; otherwise `retry` with the errors. |
| `scope` | post | A change to a path in `protected_paths` is `fail`. A change outside the task scope is `retry`. Paths under `.argonyx/worktrees/` and the run's own spec file are ignored. |
| `no_binaries` | post | A NUL byte in the first 8000 bytes of an added or modified file is `retry` naming the file. |
| `gates.after_each_task`, `gates.final` | post | Run the list. Any failing gate is `retry`. An empty `final` list is `fail` (`no_gates_configured`); an empty `after_each_task` list passes with a warning. |
| `gates_run:<list>` | pre | Runs the list before the agent and gives the agent the results as the `gate_results` input. |
| `gates_verify:<list>` | post | `retry` when a gate failed and the agent reported a `status` other than `fail`. |
| `pause_on_replan:<punch-out>` | post | `punch_out` at the named punch-out when the result's `status` is `replan`, before any commit. For a step no engine route acts on a builder's replan request for; only `execute_plan` does. List it after `scope` and `no_binaries` and before the gates: the pause is a final verdict, so an edit outside the scope must be rejected first, or it would be absorbed into the next attempt's baseline and committed after approval. |

A step written as `gates: <list>` expands to the `gates_run` and `gates_verify` pair. A step cannot report `pass` over a failing gate. The agent's own account of its test results is self-attestation and is never trusted over a gate result.

The `scope` and `no_binaries` guards compare a snapshot taken once per step, before its first attempt, with one taken after each attempt. A file flagged on an earlier attempt is therefore still judged on a retry. A missing snapshot fails the guard.

## Gate rules

1. **Gates come only from the config folder.** A project's gates and setup commands are read from `projects/<alias>/settings.yaml` in the config folder when the watcher starts, never from the project repository or the worktree a run is changing. The folder is outside every repository and worktree. An agent cannot edit the checks that apply to its own run. The `run` text is the only command text the engine executes from a project; it is never built from issue text or agent output.
2. **A gate may not change the worktree.** The engine snapshots the worktree before and after each gate. If the two differ, the gate fails with `worktree_modified` and the changed paths, even when the command exited 0. Run formatters in check mode. Files covered by `.gitignore` (build output, `node_modules`) do not count. The engine does not revert the change.
3. **Gates run with a timeout.** The default is 600 seconds, set per gate with `timeout_seconds` and not above the `step_timeout_seconds` ceiling. On expiry the process tree is killed (`SIGTERM`, then `SIGKILL` after 5 seconds, or at once when the gate is finalized first) and the gate fails. A gate is finalized when its shell exits and its output has drained for 1.5 seconds, so a background process cannot outlive it. A limit notice names the gate, its timeout, where it was set, and how to change it.

Until a project's settings file has gates, a run cannot pass the QA step. This fails safe.

## Gate shape

```yaml
gates:
  after_each_task:
    - { name: lint, run: pnpm lint, when_changed: ["src/**"] }
  final:
    - name: test
      run: |
        pnpm build
        pnpm test
      timeout_seconds: 900
```

- `run` is one command or a multi-line script. The default shell is `sh -ec`, which gives `set -e`.
- `shell` is `sh`, `bash`, `pwsh`, or `cmd`. Any other value fails the gate. Where `sh` is not on `PATH` and no `shell` is set, the gate fails with "no default shell; set `shell:` on the gate".
- `when_changed` is a list of path globs. The gate runs only when a path changed since the run's base commit matches.

Output is captured (the last 1 MiB is kept), redacted by the store, and stored as a payload. The gate result keeps the last 4000 characters for feedback. Each run records a `gate_runs` row.

## Setup commands

A project's `setup` list runs once per new worktree, before any agent starts (called by the run lifecycle). Setup entries use the same shell handling, environment, timeout, and worktree rule, stop at the first failure, and are recorded as `setup:<name>`. Setup may create ignored files but must not change tracked files, so use `--frozen-lockfile`, `npm ci`, and similar. A project whose git hooks are created by its install (Husky's `prepare` script, for example) must run that install in `setup`, or commits in a worktree run without those hooks.

## Commits

Every commit Argonyx makes runs the project's git hooks (never `--no-verify`) under the identity `Argonyx <argonyx@users.noreply.local>` with signing off. The agent writes the message, and `validateCommitMessage` checks it first for fast feedback. The project's own `commit-msg` hook stays the authority, and its output comes back to the agent as feedback. A rejected commit leaves the changes staged.

## Tool policy

`makeToolPolicy` denies `write` and `edit` calls whose path is outside the worktree, matches `protected_paths`, or is outside the task scope. It is an early, best-effort check. The post `scope` guard is the authority, because a shell tool can change files without a write tool.

## Known limits

- The scope guard compares file hashes, not intent. A builder that changes an in-scope file badly passes it.
- There are no agent guards, hooks, sentinel files, or tested bypass attempts yet.
