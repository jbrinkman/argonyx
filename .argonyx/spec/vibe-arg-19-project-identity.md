# vibe-arg-19: A project's path in its record, a required alias, and a stable identity across config moves

Status: draft for owner review
Issue: #61
Epic: mvp
Depends on: vibe-arg-08, vibe-arg-18 (merged)
Supersedes: decision D3 of `vibe-arg-08-settings-and-registry.md` (absolute paths kept in machine-local state so a config repo could be shared across machines). That spec stays as written. This spec is the current design, and where the two disagree this one wins.
Read first: `.argonyx/spec/README.md`

## 1. Goal

A project is identified by one record in `projects.yaml`, which carries the repository path, and by one database row that links its alias to its `project_id`. Nothing else holds part of its identity. An operator who moves the config folder re-adds the same repository with the same alias and gets the same `project_id`, so run history stays attached.

## 2. Decisions

| # | Decision |
|---|---|
| D1 | The `projects.yaml` record carries `path`, the repository root on this machine. A path is registered only when `projects.yaml` has a record for it. `paths.json`, its `provider_paths` field and the `pathsFile` helper are removed. The file provider uses its default directory. Sharing a config folder across machines is not supported. |
| D2 | `--alias` is required on `project add`. The automatic proposal is removed. Omitting it fails with a message saying what an alias is and where it is used. Format (2 to 8 lowercase letters or digits, starting with a letter) and uniqueness against `projects.yaml` are unchanged. |
| D3 | `Git` gains `rootCommits(cwd)`, one `rev-list --max-parents=0 HEAD` call returning the sorted root commit hashes (empty when `HEAD` names no commit). The root commit survives config moves, repository moves and renames. Registration records the first one as `root_commit` in the `registered` event detail. `Git` also gains `isShallow(cwd)` (`rev-parse --is-shallow-repository`). A shallow checkout reports its oldest fetched commit as a root, so registering one records no `root_commit` and prints a notice that identity is unconfirmed. |
| D4 | When the alias is already in the database and its recorded `root_commit` is one of the repository's root commits, `project add` reuses the database `project_id`, writes a new record and settings in the config folder, and changes no database row. A recorded root commit that is not among the repository's root commits means the alias belongs to another project, and the command refuses. A shallow checkout cannot confirm or contradict the recorded root commit, so it is handled as in D5. |
| D5 | When the alias is in the database with no recorded root commit (a registration made before this spec) or the repository is a shallow checkout, the operator confirms the alias, `project_id`, name and created date at a prompt, or passes `--reuse`. With neither, or with no terminal, nothing is written. |
| D6 | `init` changes no database row. It deletes a leftover `paths.json` from the state directory after it succeeds and reports it. A refused `init` deletes nothing. |
| D7 | The credential-key rejection that applied to `paths.json` entries applies to project records. |
| D8 | A fork of a repository shares its root commit, so the same alias on a fork matches. This is accepted. |

## 3. Scope Coverage

| # | Requirement | Delivered by |
|---|---|---|
| R1 | Record carries `path`; `paths.json` and `provider_paths` removed; providers use the record path | `record-path` |
| R2 | `--alias` required; validation and uniqueness unchanged | `alias-required` |
| R3 | `Git.rootCommits`, `FakeGit` support, shared contract case, root commit in the `registered` event | `root-commit` |
| R4 | Reuse by matching root commit, refuse on mismatch, confirm or `--reuse` for legacy registrations | `identity` |
| R5 | `init` removes a leftover `paths.json` and changes no row | `identity` |
| R6 | Docs and `--help` describe the alias and the record-based design | `docs` |

## 4. Deferred work

none. Non-goals: a configurable path for the file provider, sharing a config folder across machines, renaming an alias, copying projects from an old config folder, deleting run history.

## 5. Design

**Record.** `ProjectRecord` gains `path` (required, non-empty). `readProjectList` reports a record without it. `watch`, `prune` and `project list` read the path from the record. `resolveProjectProviders(record, settings, base)` takes the repository path from the record and sets no `localPath`.

**`project add`.** In order: config folder checks; resolve the repository top level; refuse a repository that contains the config folder; read `projects.yaml`; when a record has this path, write any missing settings file and stop; require and validate `--alias`; refuse an alias already in `projects.yaml`; resolve provider settings; read the root commits through `Git`; decide the identity (D4, D5) from `Store.projectByAlias`; run preflights; write the database row only for a new project; append the record; write the exclude entry and the settings file. Every refusal happens before any write.

**Store.** `registerProject` accepts an optional `rootCommit`. `projectByAlias(alias)` returns the project row and the root commit from its first `registered` event, or `undefined` for it.

**Prompt.** `buildProgram` takes an optional `confirm(question)`. `main` supplies a terminal prompt that answers no when stdin is not a terminal. Unit tests inject a fake.

## 6. Relevant Files

`packages/argonyx/src/cli/project.ts`, `init.ts`, `watch.ts`, `prune.ts`, `main.ts`, `src/config/registry.ts`, `providers.ts`, `src/paths.ts`, `src/db/repositories/projects.ts`, `src/git/types.ts`, `src/git/node-git.ts`, `test/support/fake-git.ts`, `test/support/git-contract.ts`, `docs/configuration.md`, `docs/providers/file.md`, `README.md`.

## 7. Step-by-step breakdown

1. Add `rootCommits` to `Git`, `FakeGit`, `nodeGit` and the shared contract.
2. Move the path into the record and remove `paths.json`.
3. Require `--alias`, then add the identity decision and the prompt.
4. Make `init` remove a leftover `paths.json`.
5. Update the docs.

## 8. Machine-readable plan

```argonyx-plan
tasks:
  - id: root-commit
    agent: builder
    description: Add Git.rootCommits with FakeGit support and a case in the shared Git contract, and record the root commit in the registered event.
    dependencies: []
    acceptance_criteria:
      - Registration records the root commit hash
      - Git has a root-commit method that FakeGit and nodeGit both pass in the shared contract
    scope:
      - packages/argonyx/src/git
      - packages/argonyx/src/db
      - packages/argonyx/test
  - id: record-path
    agent: builder
    description: Carry the repository path in the project record, remove paths.json and provider_paths, and read the path from the record everywhere.
    dependencies: []
    acceptance_criteria:
      - project add writes the repository path into the record and nothing to paths.json
      - A path is already registered only when projects.yaml has a record for it
      - Provider resolution takes the repository path from the record and uses the default provider directory
      - A record with a credential-like key is rejected
    scope:
      - packages/argonyx/src/config
      - packages/argonyx/src/cli
      - packages/argonyx/src/paths.ts
      - packages/argonyx/test
  - id: alias-required
    agent: builder
    description: Require --alias on project add and remove the automatic proposal.
    dependencies: [record-path]
    acceptance_criteria:
      - project add without --alias fails, writes nothing, and says what an alias is and where it is used
      - An alias already in projects.yaml or an invalid one is refused and nothing is written
    scope:
      - packages/argonyx/src/cli/project.ts
      - packages/argonyx/test
  - id: identity
    agent: builder
    description: Reuse a project's identity by root commit, refuse a different project, confirm a legacy registration, and make init remove a leftover paths.json.
    dependencies: [root-commit, alias-required]
    acceptance_criteria:
      - The two-init reproduction writes a record with the same project_id and a settings file in the new folder and changes no database row
      - An alias in the database with a different recorded root commit is refused and nothing is written
      - An alias in the database with no recorded root commit requires confirmation or --reuse and otherwise writes nothing
      - init removes a leftover paths.json, reports it, changes no database row, and clears nothing when the folder already lists projects
    scope:
      - packages/argonyx/src/cli
      - packages/argonyx/src/db
      - packages/argonyx/test
  - id: docs
    agent: documenter
    description: Add a Project alias section, show --alias in every project add example, and describe the record-based design.
    dependencies: [identity]
    acceptance_criteria:
      - The docs explain the alias, show --alias in every project add example, and none refers to paths.json or provider_paths
    scope:
      - docs
      - README.md
      - packages/argonyx/src/cli/project.ts
```

## 9. Validation

`pnpm check` and `pnpm test:integration`. Then, by hand: `argonyx init`, `argonyx project add . --alias arg`, `argonyx init --path ../argonyx-config`, `argonyx project add . --alias arg`, and see the same `project_id` in the new `projects.yaml` and `projects/arg/settings.yaml` written.

## 10. Stage criteria

Enabling. It advances S4.5 (audit trail) by keeping run history attached to one project identity.

## 11. Risks

A repository with no commits records no root commit, so a later re-add of its alias takes the legacy confirmation. A repository whose history is rewritten to a new root no longer matches its alias and must use a new alias. Both are refused or confirmed explicitly, never silently.
