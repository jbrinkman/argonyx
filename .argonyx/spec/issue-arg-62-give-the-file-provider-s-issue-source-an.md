# Add a path setting to the file issue source and local code host

## Goal
An operator can set an optional absolute `path` on the `file` issue source and the `local` code host. With none set, the directory stays `<dataDir>/issues/<project_id>`.

## Scope Coverage
| # | Requirement | Delivered by |
|---|---|---|
| AC1 | `file` and `local` schemas accept an absolute `path` and reject a relative one, with a message | impl, tests |
| AC2 | File issue source reads and writes issues under its `path` | impl, tests |
| AC3 | Local host with no `path` writes reviews under the issue source's directory in `reviews`, and under its own `path` when set | impl, tests |
| AC4 | A `path` inside the registered checkout fails preflight with a reason | impl, tests |
| AC5 | With no `path`, directory is `<dataDir>/issues/<project_id>` | impl, tests |
| AC6 | `docs/configuration.md` describes the setting and default | docs |
| SC1 | `file` config: optional absolute `path`, in project record or provider settings | impl, tests |
| SC2 | `local` config: optional absolute `path`, in project record or provider settings | impl, tests |
| SC3 | Code host without `path` uses a subfolder of the issue source's directory | impl, tests |
| SC4 | Neither set: directory unchanged | impl, tests |
| SC5 | Docs for the setting | docs |
| CN1 | Both providers still pass the shared contract tests | tests, validate |
| CN2 | Unit tests use temporary folders and FakeGit | tests, validate |

## Deferred work
none

## Design
- `providers/registry.ts`: `ProviderContext.localPath` (set by no core code; used only in `file/dir.ts` and one test) is replaced by an optional `peer` field, `{ kind, config }`, holding the project's issue source kind and merged raw config. The local host can then learn the file source's `path` without core code reading provider-specific keys. `config/providers.ts` fills it from the already merged issue source config (project record plus `settings.providers.issue_source`).
- `providers/file/dir.ts`: `resolveProviderDir` returns the provider's own `path` when set; for the host, else the file source's `path` (when `peer.kind` is `file` and it has one); else `<dataDir>/issues/<project_id>`. `LocalCodeHost` still adds the `reviews` subfolder.
- Both schemas: optional string `path`, validated absolute with `node:path` `isAbsolute` (Windows-safe); a relative value is rejected with a message naming `path`. `additionalProperties: false` stays.
- Preflight already goes through `checkProviderDir`, which rejects a directory inside the checkout with a reason.
- Defaults are unchanged; settings stay additive.

## Tasks
### impl: Implement path setting (builder)
Implement the Design. Acceptance: absolute `path` passes and relative fails with a message naming `path` for both schemas; file source uses `path`; host without `path` uses `<source dir>/reviews`; default unchanged. Scope: `packages/argonyx/src/providers/**`, `packages/argonyx/src/config/providers.ts`.

### tests: Tests (builder)
Write tests first from the criteria; replace the `localPath` test in `file-source.test.ts`. One named test per AC1 to AC5, plus a config test that the source `path` reaches the host from both the project record and settings. Temp folders and FakeGit only. Scope: `packages/argonyx/test/providers/**`, `packages/argonyx/test/config/**`.

### docs: Docs (documenter)
Describe `path` for both providers, its absolute requirement, host fallback, and default in `docs/configuration.md`. Scope: `docs/configuration.md`.

### validate: Validate (validator)
Read-only check of all requirements and contract tests.
