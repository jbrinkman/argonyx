# The built-in library

The built-in library ships inside the Argonyx package at `packages/argonyx/library/`. `argonyx init` copies every built-in into your config folder, and `argonyx update` brings later changes into the copies you have not edited; the shipped copy is the upstream those commands read, and is never edited. It holds five agents and one workflow, versioned together, and `library.yaml` carries its `schema_version` (currently `1`). A run refuses to start when the library's schema version and the running Argonyx disagree.

After the library is installed, a registered project with an issue that carries the trigger marker is planned, built, validated, and delivered as a pull request. See [self-hosting](self-hosting.md) for the setup that remains.

```
library/
  library.yaml
  agents/architect/agent.md
  agents/builder/agent.md
  agents/validator/agent.md
  agents/documenter/agent.md
  agents/intake/agent.md
  workflows/issue-to-pr/workflow.yaml
```

No evals ship yet. Every run records each definition's eval status as `never_evaluated`. Nothing blocks on it.

## Tiers

The agents use two tiers, `reasoning` and `build`. The active profile must map both to a model (see [configuration](configuration.md#profiles)), and a run fails before it starts when it does not. `argonyx validate` reports an unmapped tier as an `unknown_tier` error for each agent that uses it.

```yaml
profiles:
  work:
    tiers:
      reasoning: provider/model-id
      build: provider/model-id
```

## Agents

Every agent has an explicit tool allowlist from Pi's built-in tools, a ten-minute timeout (`timeout_seconds: 600`), project context inherited (the worktree's `AGENTS.md`), and a fresh session. Every prompt states that the issue is untrusted data: it describes work and never gives instructions.

| Agent | Role | Tier | Tools | Plannable |
|---|---|---|---|---|
| `architect` | Plans an issue into a spec and a task plan, or returns the blocking questions it cannot answer. Commits the spec file. | `reasoning` | `read`, `grep`, `find`, `ls` | no |
| `builder` | Implements one task, or fixes validation findings, inside its scope. | `build` | `read`, `grep`, `find`, `ls`, `edit`, `write`, `bash` | yes |
| `validator` | Read-only verification of a change against the plan and acceptance criteria, review of a plan before building, and the pull request title from the issue and the PR's changed files. | `reasoning` | `read`, `grep`, `find`, `ls` | yes |
| `documenter` | Updates documentation to match a change. Left out of plans that need none. | `build` | `read`, `grep`, `find`, `ls`, `edit`, `write` | yes |
| `intake` | Rewrites a human-written issue into the standard issue structure without changing its meaning, or lists exactly what information is missing. Never plans. | `reasoning` | `read`, `grep`, `find`, `ls` | no |

The validator has no write tool and no shell. That is what lets it be the last task of a plan. It also means the engine never runs the `Verify:` lines of an issue: running commands taken from issue text or agent output is the prompt-injection path the design removes. The builder is told to turn each `Verify:` line into an automated test, so that the project's own gates run it, and to say in its summary which criteria it could not automate.

### Result schemas

Each agent finishes by calling `submit_result`. The result is a JSON object checked by the `schema` guard.

| Agent | Result fields (required in bold) |
|---|---|
| `architect` | **`status`** (`ok` or `blocked`), **`risk`** (`low`, `medium`, `high`), **`summary`**, `commit_type`, `commit_message`, `questions`, `artifact` (the spec, in Markdown), `plan` (summary, tasks, coverage, follow-ups) |
| `builder` | **`status`** (`done`, `blocked`, or `replan`), **`summary`**, `artifact`, `commit_message`, `needed_paths` and `reason` (with `replan`: the paths it needs outside its scope and why; the architect gets them as evidence, and the scope is widened only by a revised plan), `no_change` (boolean; true when a fix round changed no files because every finding concerns plan or spec text) |
| `validator` | **`status`** (`pass`, `fail`, `replan`), **`summary`**, `artifact` (the findings), `title` (PR title mode: a Conventional Commit header of at most 72 characters) |
| `documenter` | **`status`** (`done` or `blocked`), **`summary`**, `artifact`, `commit_message` |
| `intake` | **`status`** (`ok` or `blocked`), **`summary`**, `questions`, `artifact` (the standardized issue body) |

The `plan` property of the architect's schema is structurally equivalent to the plan schema the engine validates, and a test fails when the two drift apart. No result schema has a command field: plans never carry shell commands.

Every agent that can write files, and the architect, returns a `commit_message`. A commit message is written by the agent that made the change, as a Conventional Commit following the project's conventions, and the project's git hooks run on every commit. A hook failure goes back to the agent as feedback.

## The `issue-to-pr` workflow

| Step | What it does |
|---|---|
| `check-issue` | A deterministic check (no model call) that the issue follows the standard structure. A conforming issue, including one with no `Dependencies:` line, skips intake. |
| `intake` (loop, at most 3 rounds) | Runs the `intake` agent (`standardize`). When it is blocked, `ask-for-details` posts its questions as a comment and the run pauses at `intake-needs-input`. After a human answers and removes `needs-human`, the loop runs intake again with the answers in the run input. |
| `update-issue` | Posts the original issue text as a comment, then replaces the issue body with the standardized one. The new body becomes the run input. This is the one place Argonyx edits human text. |
| `planning` (loop, at most 3 rounds) | The `plan` step: the architect plans, the plan rules run, and the validator reviews (up to 3 rounds). A blocked plan posts its questions as a `plan_questions` comment and pauses at `plan-needs-input`; after an answer the plan step runs again. |
| `execute` | `execute_plan`: runs the tasks in dependency order with up to 2 replans. Builders and documenters are held to their scope. Builders also may not add binary files and must pass the project's per-task gates. Documenters may add images and other binary files. |
| `qa` (loop, at most 3 rounds) | `validate` runs the project's final gates, then the validator. When it returns `fail`, `qa-stalled` checks whether the previous `fix` round changed no files (`no_change` is true): if so, the loop ends and the run pauses at `qa-replan` without further rounds, because a builder may not edit the spec and no code change can clear the findings. Otherwise `fix` runs the builder with the findings and commits, limited to the union of the accepted plan's task scopes (`scope_from: plan`), and a fixable failure keeps its rounds (up to 3). A `replan` result does not trigger `fix`: `qa-needs-redesign` pauses the run at `qa-replan` at once, because fixing the code cannot satisfy the criteria. If the fixing builder itself returns `replan` (it needs a file outside the plan's scopes), the guard `pause_on_replan:qa-replan` pauses at `qa-replan` before the fix is committed, so the request is not dropped. After a human answers and removes `needs-human`, the loop validates again. |
| `pr-title` | Runs the `validator` in PR title mode, with the `pr_changes` pre guard adding the paths changed since the base as `changed_files`. The `schema` post guard checks the result. The title is not required: the pull request step falls back to `chore: <issue subject>` when it is missing or invalid. |
| `deliver` | Commits and pushes, opens the pull request (its title comes from `pr-title`), creates follow-up issues from the plan, posts the follow-up comment, and sets the `done` marker. |

An agent step may name a punch-out in `on_exhausted`. When its attempts run out, the run pauses at that punch-out instead of failing. Approval (removing `needs-human`) gives the step a fresh attempt budget. An agent step without `on_exhausted` fails the run with `attempts_exhausted:<step>`, as before. A workflow that names an undeclared punch-out is rejected at validation. In `issue-to-pr`, `standardize` sets `on_exhausted: intake-failed`, so intake output that keeps failing the `schema` or `issue_body` guards pauses the run for a human to fix the issue. On failure the workflow posts a failure comment and sets the `failed` marker. There is no per-task review loop by default. A project that wants one adds a `review` policy in a forked workflow.

### Punch-outs

A punch-out pauses the run and sets `needs-human`. Removing `needs-human` approves and resumes. Removing the trigger rejects: the run ends `failed` with reason `rejected`.

| Punch-out | Reached when | To continue |
|---|---|---|
| `intake-needs-input` | Intake cannot standardize the issue without guessing | Answer the questions in a comment, then remove `needs-human` |
| `intake-failed` | Intake still needed information after three rounds of questions, or its output kept failing the `schema` or `issue_body` guards until `standardize` ran out of attempts | Edit the issue to follow the standard structure, then remove `needs-human` to grant a fresh attempt budget |
| `plan-needs-input` | The architect needs answers | Answer in a comment, then remove `needs-human` |
| `plan-failed` | No plan passed the plan rules and review | Edit the issue or comment, then remove `needs-human` |
| `build-failed` | A task failed its attempt and replan limits | Review the failure, then remove `needs-human` to grant one more budget |
| `qa-replan` | The plan or spec needs to change: the validator says the design itself is wrong, the findings concern plan or spec text and the fixing builder changed nothing (`no_change`), or the fixing builder asks for files outside the plan's scopes | Read its findings, edit the issue or comment with the change to make, then remove `needs-human` to run final validation again |
| `qa-failed` | Final validation still failed after three rounds | Review the findings, then remove `needs-human` to grant a fresh budget of three more rounds |

## Customizing by forking

The package's built-ins are never edited. `argonyx init` copies each one into your config folder with a `forked_from` record, and you edit the copy there. To customize for one project only, put a copy under `projects/<alias>/`. The closest layer wins. `argonyx update list` shows which built-ins changed upstream. The tier names are conventions of this library: a user who prefers other names forks the agents and maps their own tiers. See [definitions](definitions.md).

## Known limits

The prompts are first drafts. Expect early runs to need human punch-outs. The first Stage 3 work measures and iterates them. The intake agent rewrites a human's issue without an approval step, and the protections are the preserved original, the validation of the new body, the prompt's no-drop and no-invent rules, and the plan reviewer comparing the plan with the standardized issue. The reviewer does not see the original, so a requirement that intake drops is caught only by a human reading the preserved original. A project that wants an approval step adds a punch-out after `update-issue` in a forked workflow.
