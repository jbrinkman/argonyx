# vibe-arg-05: Provider interfaces

Status: draft for owner review
Issue: #6
Epic: mvp
Depends on: vibe-arg-01
Read first: `.argonyx/spec/README.md`

## 1. Goal

Define the two provider interfaces the rest of the system talks to, `IssueSource` (where issues live) and `CodeHost` (where pull requests live), the abstract marker vocabulary, the provider error model, and the shared contract test suites every implementation must pass. After this spec, the engine, watcher, and actions are written against the interfaces only, so replacing `gh` with another GitHub client, a file-based tracker, or a remote tracker such as Jira changes nothing outside the provider and its settings block.

## 2. Decisions

| # | Decision |
|---|---|
| D1 | Two interfaces, not one, because where issues live and where code lives can differ (Jira issues with a GitHub code host). Git operations (worktree, commit, push) stay plain `git` in the engine and are not provider concerns. |
| D2 | The engine speaks only in abstract markers: `trigger`, `running`, `needs-human`, `failed`, `done`. Providers map them to their own mechanism. GitHub uses labels; a remote tracker might use a status or a label. |
| D3 | Provider-specific settings live in a typed provider block in settings. Core code never reads them; each provider supplies a schema for its own block and validates it. |
| D4 | Planned implementations: the local file provider (spec 06) and the `gh` provider (spec 07); a remote tracker such as Jira is a later stress test and out of scope. The interface is provisional until the second implementation (06) passes the shared contract tests. If it needs a change, amend this spec first, then update the implementations. |
| D5 | The default configuration needs no credentials. Unauthenticated providers are preferred. An authenticated provider is allowed as an extension; it stores a reference, never a value, and building one reopens the credentials decision. Argonyx core stores no credentials. |
| D6 | The planner and agents never write to the tracker. Every tracker write is an engine action, recorded as an intent, so a new run never duplicates a comment or a PR. The one action that edits an issue body is `update_issue` (spec 15), run only after the intake step standardizes a human-written issue, and it always preserves the original text in a comment first. This needs the `updateBody` operation below. |
| D7 | Issue content is untrusted data. It is read through `IssueSource` before each spawn and its hash is recorded on the run. |
| D8 | The `IssueSource` can read the state of any issue by reference (`getIssueStates`), batched, because admission honors `Dependencies:`. |
| D9 | Expected outcomes are values (a missing issue is `null`, a missing dependency is `"missing"`); provider I/O failures throw `ProviderError` with a classified kind. |
| D10 | Epic labels (`epic:<name>`) are provider-neutral attributes, not markers. Routing rules may match on attributes later. |

## 3. Scope Coverage

| # | Requirement | Delivered by |
|---|---|---|
| R1 | `IssueSource` and `CodeHost` TypeScript interfaces and supporting types | `types` |
| R2 | `Marker` vocabulary and the rule that the engine uses only markers | `types` |
| R3 | `ProviderError` with kinds `transient`, `rate_limited`, `unauthorized`, `unavailable`, `not_found`, `invalid` and optional `retryAfterMs` | `errors` |
| R4 | A provider module contract: kind, config schema, factory | `registry` |
| R5 | Shared contract test suite for `IssueSource` | `contract-issue-source` |
| R6 | Shared contract test suite for `CodeHost` | `contract-code-host` |
| R7 | The contract suites are themselves tested, including against deliberately broken variants | `contract-selftest` |
| R8 | Documentation naming the planned implementations and how to add a provider | `docs` |

## 4. Deferred work

none. Non-goals: any concrete provider, webhooks, an in-memory production provider, Jira, Octokit.

## 5. Design

**Location.** `packages/argonyx/src/providers/` with `types.ts`, `errors.ts`, `registry.ts`, `index.ts`. Contract suites in `packages/argonyx/test/support/providers/` (test-only, excluded from the release build, imported by implementation tests).

**Types (`types.ts`).**

```ts
export type Marker = "trigger" | "running" | "needs-human" | "failed" | "done";
export const MARKERS: readonly Marker[];

export interface Attributes { labels: readonly string[]; type?: string }   // provider-neutral, route-matchable
export interface IssueSummary {
  key: string;                      // provider's issue identifier, a string ("26")
  title: string;
  updatedAt: string;                // ISO-8601
  markers: ReadonlySet<Marker>;
  attributes: Attributes;
}
export interface Comment { id: string; body: string; createdAt: string; author?: string }
export interface Issue extends IssueSummary {
  body: string;
  state: "open" | "closed";
  createdAt: string;
  triggerAppliedAt?: string;        // when the trigger marker was set, if the provider can say
  comments: readonly Comment[];
}
export type IssueState = "open" | "closed" | "missing";
export interface MarkerEvent { marker: Marker; change: "added" | "removed"; at: string; actor?: string }
export interface NewIssue { title: string; body: string; labels?: readonly string[] }   // created without any marker
export interface PreflightResult { ok: boolean; reason?: string }   // reason is human-readable, no secrets

export interface IssueSource {
  readonly kind: string;
  preflight(): Promise<PreflightResult>;
  listAdmittable(): Promise<readonly IssueSummary[]>;   // open issues with trigger, plus open issues with needs-human
  getIssue(key: string): Promise<Issue | null>;          // fresh read; null when it does not exist
  getIssueStates(keys: readonly string[]): Promise<ReadonlyMap<string, IssueState>>;   // batched
  setMarker(key: string, marker: Marker): Promise<void>;    // idempotent
  clearMarker(key: string, marker: Marker): Promise<void>;  // idempotent
  postComment(key: string, body: string): Promise<Comment>;
  findComment(key: string, containing: string): Promise<Comment | null>;  // first comment whose body contains the text
  createIssue(input: NewIssue): Promise<{ key: string }>;
  updateBody(key: string, body: string): Promise<void>;   // replaces the body only; markers, labels, and comments are untouched; idempotent
  markerEvents(key: string, since: string): Promise<readonly MarkerEvent[]>;   // events after `since`, oldest first
}

export interface PullRequest { id: string; url: string; branch: string; state: "open" | "merged" | "closed" }
export interface CodeHost {
  readonly kind: string;
  readonly requiresPush: boolean;     // true when the branch must be pushed to a remote first
  preflight(): Promise<PreflightResult>;
  defaultBranch(): Promise<string>;
  findPullRequest(branch: string): Promise<PullRequest | null>;
  openPullRequest(input: { branch: string; base: string; title: string; body: string }): Promise<PullRequest>;
  closingReference(issueKey: string): string;   // text for a PR body that closes the issue, e.g. "Closes #26"
}
```

Neither interface mentions labels, GitHub, `gh`, or any tracker-specific word. The project id is not part of the interface; each instance is created for one project.

**Errors (`errors.ts`).** `class ProviderError extends Error { kind; retryAfterMs?; cause? }`. `transient` and `rate_limited` are retried with backoff by the caller; `unauthorized` and `unavailable` mark a project unavailable; `not_found` is for operations on something that should exist (a missing issue on `setMarker`); `invalid` is a bad argument. Messages never contain credentials or full command lines.

**Registry (`registry.ts`).**

```ts
export interface ProviderModule<TConfig> {
  readonly kind: string;
  readonly configSchema: TObject;                 // typebox, validated by the module before create
  createIssueSource?(ctx: ProviderContext, config: TConfig): IssueSource;
  createCodeHost?(ctx: ProviderContext, config: TConfig): CodeHost;
}
export interface ProviderContext {
  projectId: string; repoPath: string;          // the registered checkout
  dataDir: string;                              // the user data directory (spec 08 supplies it)
  localPath?: string;                           // machine-local storage override for the provider, from paths.json
  logger: Logger; exec: ExecFn;
}
export function registerProvider(module: ProviderModule<unknown>): void;
export function resolveIssueSource(kind: string, ctx, rawConfig: unknown): { ok: true; value: IssueSource } | { ok: false; errors: string[] };
export function resolveCodeHost(kind: string, ctx, rawConfig: unknown): { ok: true; value: CodeHost } | { ok: false; errors: string[] };
```

`ExecFn` is an injected `execFile` wrapper (`(file, args, opts) => Promise<{ stdout, stderr, code }>`), so providers never spawn through a shell and tests can fake it. The registry holds no module-level state beyond the registration map, which tests may clear.

**Contract suites (`test/support/providers/`).** Each suite is a function that registers Vitest tests:

```ts
export function runIssueSourceContract(name: string, setup: () => Promise<IssueSourceFixture>): void;
export function runCodeHostContract(name: string, setup: () => Promise<CodeHostFixture>): void;

export interface IssueSourceFixture {
  source: IssueSource;
  human: {                                   // simulates what a person does outside Argonyx
    createIssue(i: { title: string; body: string; labels?: string[]; markers?: Marker[] }): Promise<string>;
    addMarker(key: string, m: Marker): Promise<void>;
    removeMarker(key: string, m: Marker): Promise<void>;
    close(key: string): Promise<void>;
    comment(key: string, body: string): Promise<void>;
  };
  failNext(kind: ProviderErrorKind): void;   // makes the next operation fail with that kind
  teardown(): Promise<void>;
}
```

`IssueSourceFixture` cases: `preflight` returns ok for a healthy fixture and `{ ok: false, reason }` after `failNext("unauthorized")`-style setup; `listAdmittable` returns an open issue with `trigger`, an open issue with `needs-human`, and excludes closed issues and open issues with neither; `getIssue` returns title, body, state, markers, attributes, comments in order, and `null` for an unknown key; `getIssueStates` returns `open`, `closed`, and `missing` for a mix in one call; `setMarker` and `clearMarker` are idempotent and independent (setting `running` does not alter `trigger`); `postComment` returns the comment and it appears in `getIssue`; `findComment` finds by substring and returns `null` when absent; `updateBody` replaces the body so `getIssue` returns the new body with a later `updatedAt` while markers, labels, and comments are unchanged, and writing the same body twice is a no-op; `createIssue` returns a key whose issue has the title, body, and labels and carries no marker; `updatedAt` moves forward after a write; `markerEvents` reports a human-made add and remove in order with `at`, honors `since`, and `actor` is optional; `failNext("transient")` makes an operation throw `ProviderError` with kind `transient` and the next call succeeds; operations on a missing issue throw `not_found`.

`CodeHostFixture` supplies `human.makeBranchWithCommit(name): Promise<void>` and `failNext`. Cases: `defaultBranch` returns a non-empty name; `findPullRequest` is `null` before open; `openPullRequest` returns a pull request whose `branch` matches and `findPullRequest` then returns it; opening a second PR for the same branch throws `ProviderError` of kind `invalid`; `closingReference("26")` is non-empty and contains `26`; `requiresPush` is a boolean; `preflight` behaves like the issue source's.

**Self-test (`test/providers/contract-selftest.test.ts`).** A small in-memory fixture in `test/support/providers/memory-fixture.ts` (documented as a test fixture, not a provider and not an implementation for the interface-count rule) passes both suites. For each suite, a set of deliberately broken variants (a `setMarker` that is not idempotent, a `listAdmittable` that includes closed issues, a `findPullRequest` that always returns null, and so on) must make the corresponding suite case fail, proving the suites check what they claim.

## 6. Relevant Files

`packages/argonyx/src/providers/{types,errors,registry,index}.ts`, `packages/argonyx/test/support/providers/{issue-source-contract,code-host-contract,memory-fixture}.ts`, `packages/argonyx/test/providers/*.test.ts`, `docs/providers.md`.

## 7. Step-by-step breakdown

1. Write types, errors, and the registry with unit tests.
2. Write the `IssueSource` contract suite and the fixture interface.
3. Write the `CodeHost` contract suite.
4. Write the in-memory fixture and the self-tests, including the broken variants.
5. Write `docs/providers.md`.

## 8. Machine-readable plan

```argonyx-plan
version: "1.0"
tasks:
  - id: types
    agent: builder
    description: Define the provider types and interfaces exactly as in the design, plus the Marker constants.
    dependencies: []
    acceptance_criteria:
      - The interfaces and types compile under the strict options and contain no provider-specific words
      - MARKERS contains exactly trigger, running, needs-human, failed, done
    scope:
      - packages/argonyx/src/providers/types.ts
      - packages/argonyx/src/providers/index.ts
  - id: errors
    agent: builder
    description: Implement ProviderError with the six kinds and optional retryAfterMs.
    dependencies: [types]
    acceptance_criteria:
      - Each kind can be constructed and is distinguishable by a type guard
      - Messages built through the helper never include text matching the redaction patterns from the observability store
    scope:
      - packages/argonyx/src/providers/errors.ts
      - packages/argonyx/test/providers
  - id: registry
    agent: builder
    description: Implement ProviderModule, ProviderContext, ExecFn, and the resolve functions that validate the raw config block against the module's schema.
    dependencies: [errors]
    acceptance_criteria:
      - An unknown kind and an invalid config return an error value listing every schema problem and never throw
      - resolveIssueSource and resolveCodeHost return a module's instance for a valid block
    scope:
      - packages/argonyx/src/providers/registry.ts
      - packages/argonyx/test/providers
  - id: contract-issue-source
    agent: builder
    description: Implement runIssueSourceContract and the IssueSourceFixture interface with every case listed in the design.
    dependencies: [registry]
    acceptance_criteria:
      - Every case listed for IssueSource in the design exists as a named test
      - The suite takes only the fixture interface and imports no concrete provider
    scope:
      - packages/argonyx/test/support/providers
  - id: contract-code-host
    agent: builder
    description: Implement runCodeHostContract and the CodeHostFixture interface with every case listed in the design.
    dependencies: [registry]
    acceptance_criteria:
      - Every case listed for CodeHost in the design exists as a named test
    scope:
      - packages/argonyx/test/support/providers
  - id: contract-selftest
    agent: builder
    description: Implement the in-memory fixture and the self-tests, including broken variants that must fail specific cases.
    dependencies: [contract-issue-source, contract-code-host]
    acceptance_criteria:
      - The correct in-memory fixture passes both suites
      - Each broken variant causes the named suite case to fail
      - The fixture file states that it is a test fixture and not an implementation
    scope:
      - packages/argonyx/test
  - id: docs
    agent: documenter
    description: Write docs/providers.md covering the interfaces, markers, errors, the registry, the contract suites, and how to add a provider.
    dependencies: [contract-selftest]
    acceptance_criteria:
      - The document names the file provider and the gh provider as the planned implementations and a remote tracker as a later stress test
      - The document states the credentials policy and the interface-provisional rule
    scope:
      - docs/providers.md
  - id: validate
    agent: validator
    description: Run every validation command and verify each acceptance criterion.
    dependencies: [docs]
    acceptance_criteria:
      - Every validation command passes on Node 24 and 26
    scope: []
```

## 9. Validation

```
pnpm install --frozen-lockfile
pnpm build
pnpm --filter @argonyx/argonyx test
pnpm check
```

## 10. Stage criteria

Advances none (enabling work).

## 11. Risks and notes

- One implementation overfits an interface. This spec exists to be exercised by two substantially different providers (06 and 07) before the shape is trusted; expect an amendment to this spec when 06 or 07 shows a gap.
- `listAdmittable` mixes two queries (triggered issues and `needs-human` issues) because the watcher needs both in one call; a provider is free to implement it as two reads.
- The file provider has no actor on marker changes, which is why `actor` is optional.
