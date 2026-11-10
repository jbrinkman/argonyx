# Maturity Model

These documents are the Argonyx north star. They come from Improving's AI Maturity Framework (Intelligence Operating System) and define capabilities Argonyx must demonstrate. They are not specifications. They are requirements that every specification and every change must respect.

| Stage | Document | Focus |
|---|---|---|
| 3 | [stage-3.md](stage-3.md) | Task certification: prompt design, evaluation, iteration |
| 4 | [stage-4.md](stage-4.md) | Workflow certification: guardrails, punch-outs, end-to-end success rate, audit trail |
| 5 | [stage-5.md](stage-5.md) | Multi-workflow orchestration: dispatch-only coordinator, scoped sub-agents, adversarial review, version control. Status: aspirational (see ruling below) |

Stages 6, 7, and 8 will be added here as they are defined.

## Rules

1. Nothing built in Argonyx may violate these documents.
2. Stages need not be fully implemented on day one, but work should move toward them quickly, ahead of UI polish or other features.
3. A specification that conflicts with a stage document is invalid. The author stops and raises the conflict for a human decision. It is not worked around.
4. Each specification names the stage criteria it advances, and validation checks it against these documents.

## Rulings

### Stage 5, "Fully custom harness: no CLI shells for runtime inference" (2026-11-07)

Decided by the product owner. Argonyx supports two runtime modes:

| Mode | Harnesses | Certification |
|---|---|---|
| Certifying | Pi (direct LLM access through a light framework that handles tool calls, memory, and similar capabilities) | Satisfies the criterion. Eligible for Improving certification. |
| Non-certifying | CLI agent harnesses: Claude, Codex, Kiro, Devin | Does not satisfy the criterion. A run in this mode does not pass Improving certification. Still supported because it is useful to many users. |

Consequences:

1. Argonyx supports both modes from day one, so it is not tied to a single harness.
2. Every requirement of Stages 3 to 5 must be achievable using the certifying mode alone. Nothing certification-relevant may depend on a CLI harness.
3. The documentation states which configurations follow the strict Improving Maturity Model and which do not. Argonyx does not label runs in the application.
4. The criterion text in `stage-5.md` is unchanged. This ruling defines how Argonyx meets it.

### Stage 5 status: aspirational (ruling by document author, 2026-11-10)

Stage 5 is aspirational. It is a target that Argonyx works toward. It is not a certification requirement that Argonyx must currently satisfy, and no Argonyx work may be blocked on it. This supersedes the requirement language that previously applied to Stage 5 in the 2026-11-07 ruling above, which remains part of the record.

Stages 3 and 4 remain binding requirements. The criterion text in `stage-5.md` is retained unchanged for reference.
