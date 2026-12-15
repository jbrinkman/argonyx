# Decide the pull request type at delivery

Issue: #101
Epic: mvp

## Goal

The squash title describes the delivered work. Issue intent sets the direction;
commit messages and paths show whether the implementation matches it.

## Scope Coverage

| Issue criterion | Design and check |
| --- | --- |
| AC1 | The delivery agent handles docs-only and mixed changes. The three scripted delivery cases check that the engine uses the agent output; the adjacent eval cases define the judgment the agent must make. |
| AC2 | `delivery-evidence` collects the issue, labels, commit messages and paths. The scripted delivery tests inspect the supplied evidence. |
| AC3 | The action validates the result and returns a typed `chore` fallback with a reason. The action tests cover a missing and an invalid type. |
| AC4 | The decision and the delivery result are persisted. The scripted delivery tests read both records. |
| AC5 | `prTitle` is unchanged. The formatting, length and commit message tests still run. |
| AC6 | Three cases and a rubric are beside `delivery-title`. The library consistency checks still validate the built-ins. |
| AC7 | The architect can still load a legacy schema, but the action tests show that its type no longer controls delivery. |
| AC8 | The action and library references describe the two delivery steps and fallback. |

## Design

The check reads Git through the existing adapter and uses the run's base so no
unrelated history enters the decision. Evidence is redacted, escaped and shown
as untrusted data. The built-in workflow runs the tier-selected read-only
agent after QA. A deterministic action validates the decision rather than
recomputing it. The stored action result includes the applied type, source and
reason.

An older workflow copy can still run as-is: it has no deciding result and uses
the same `chore` fallback. Older architect copies can emit `commit_type`, but
the delivery action ignores it. No operator file is changed.

## Deferred work

No changes to subject format, task commit messages, squash settings, or
previously opened pull request titles.

## Tasks and relevant files

1. Add the read-only evidence check, using the Git interface and shared redactor.
2. Add the decision step, structured result, fallback, and audit record.
3. Add isolated delivery tests, agent eval cases, and the operator references.

```argonyx-plan
tasks:
  - id: collect-evidence
    agent: builder
    description: Collect the issue and the commits made by the run without giving the agent write tools.
    dependencies: []
    acceptance_criteria:
      - The issue, labels, messages, and touched paths are supplied with secrets redacted.
    scope:
      - packages/argonyx/src/actions/delivery-evidence.ts
      - packages/argonyx/src/git/**
      - packages/argonyx/src/engine/**
      - packages/argonyx/src/runs/**
      - packages/argonyx/src/definitions/**
      - packages/argonyx/test/support/**

  - id: decide-and-deliver
    agent: builder
    description: Apply only the validated result of the title decision.
    dependencies: [collect-evidence]
    acceptance_criteria:
      - The stored delivery records the applied type and reason, including fallback.
    scope:
      - packages/argonyx/src/actions/pull-request.ts
      - packages/argonyx/library/**
      - packages/argonyx/test/actions/**
      - packages/argonyx/test/library/**
      - packages/argonyx/test/runs/**
      - docs/actions.md
      - docs/library.md
```

## Validation

Run the action, full scripted delivery, Git contract, library and input tests,
then `pnpm check`. Verify the emitted types with the configured commitlint.
The scripted runs use fake agents. The eval fixtures are not a live model
evaluation or workflow qualification.

## Stage criteria

Advances S4.4 (end-to-end success rate) by checking the final title in the
scripted delivery artifact, and S4.5 (audit trail) by recording both the
deciding step and the applied type and reason. These are
[stage 4](../../docs/maturity-model/stage-4.md) checks; they do not certify a
measured or trended live-workflow success rate.

## Risks

A forked workflow that does not yet include the step will use the documented
fallback. A model may still misread intent; the agent evals cover that judgment
separately from the deterministic runtime checks.
