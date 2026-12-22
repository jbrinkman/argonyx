# vibe-arg-24: The HTTP adapter: the Core API over loopback HTTP+JSON, with an event cursor and server-sent events

Status: draft for owner review
Issue: none yet (created after review)
Epic: stage-3
Depends on: vibe-arg-23 (the Core API and its contract suite), vibe-arg-21 (the boundary)
Read first: `.argonyx/spec/README.md`, `.argonyx/map/tickets/core-api-and-client-boundary.md`, `docs/adr/0001-language-neutral-core-api.md`
Advances: enabling. It makes the audit trail (S4.5) readable by a TUI or GUI written in any language.

## 1. Goal

A TUI or GUI in a language other than Node can attach to a running watcher, call every Core API operation, follow events, and start and cancel background operations, with no credential for the user to enter, store or commit. This spec adds the server the watcher hosts, the generated OpenAPI document, the access rules and the event stream, and proves the adapter by running spec 23's contract suite over HTTP.

## 2. Decisions

Settled with the owner on 2026-12-21 in `core-api-and-client-boundary`. D11 to D14 are details this spec had to choose; they are repeated under "Choices for review".

| # | Decision |
|---|---|
| D1 | Operations are plain request and response over HTTP+JSON and never need a persistent connection. The server never sends a request to a client. Paths are under `/v1`. |
| D2 | Routes. `POST /v1/invoke/{name}` runs a read or write operation, body is the input, response is the `OperationResult` JSON. `POST /v1/operations` (body `{ name, input }`) starts a background operation and returns `{ id }` with status 202; `GET /v1/operations` lists; `GET /v1/operations/{id}` reads one; `POST /v1/operations/{id}/cancel` cancels. `GET /v1/events` is the cursor read (`after`, `project_id`, `run_id`, `limit`). `GET /v1/events/stream` is the same read as server-sent events. `GET /v1/openapi.json` serves the contract. |
| D3 | An operation that returns `ok: false` is still HTTP 200 with the typed value in the body. HTTP error codes are for the transport and for programmer errors: 400 `bad_request` (not JSON), 401 `unauthorized`, 403 `forbidden_host` or `forbidden_origin`, 404 `unknown_operation`, 405, 413 (body over 1 MiB), 500 `internal_error` (no stack, no detail), 503 `shutting_down`. Error bodies are `{ "error": { "code", "message" } }`. |
| D4 | Events are a cursor first. SSE is the same read in streaming form: each message's `id` is the opaque cursor after that event, so a reconnecting client sends it as `Last-Event-ID` and misses nothing and repeats nothing. One multiplexed stream per client, filterable by `project_id` and `run_id`. A comment line is sent every 15 seconds as a keep-alive. At most 16 streams are open at once; the 17th is refused with 503. A client that cannot hold a stream polls the cursor read. |
| D5 | The server binds the loopback address `127.0.0.1` only. Remote binding (container, cloud) is opt-in, needs TLS or a trusted proxy, and belongs to its own ticket. It is not built here and has no setting. |
| D6 | No credential for the user. On each start the server writes an owner-only runtime file `server.json` in the data directory (next to `watch.lock`) holding `{ protocol_version, host, port, token, pid, started_at, boot_id }`, written atomically after the port is known and removed on shutdown. The token is 32 random bytes, base64url, replaced on every start, and exists only in that file and in the process. Clients read the file; the user never sees or types the token. Every request needs `Authorization: Bearer <token>`, compared in constant time. The token is never accepted in a URL, never printed, never logged, and is registered with the shared redaction filter (`addSecretValue`). |
| D7 | `Host` and `Origin` checks run before anything else. The `Host` header must be `127.0.0.1:<port>`, `localhost:<port>` or `[::1]:<port>`, or the request is 403 `forbidden_host` (this blocks DNS rebinding). A request with an `Origin` header is 403 `forbidden_origin` unless the origin is in `server.allowed_origins` (default empty), which is for a browser-based GUI. A preflight `OPTIONS` is answered only for an allowed origin. A client that is not a browser sends no `Origin` and is unaffected. |
| D8 | The OpenAPI 3.1 document is generated from the operation registry of spec 23 (typebox gives the JSON Schema), committed as `docs/api/openapi.json`, and a test fails when it differs from the code. It declares the bearer scheme, the six routes, the event schema, the SSE route and the error body. Non-Node clients generate their types from it. The protocol version is in the document and in the response header `Argonyx-Protocol`. |
| D9 | The watcher hosts the server. `Core.watch` starts it after the store is open and before polling, and stops it first on shutdown: stop accepting, end the streams, wait up to 5 seconds for in-flight requests, close, delete `server.json`, then close the store. `watch --once` starts no server. There is one server per installation because there is one watch lock. |
| D10 | The HTTP logic has no sockets in it. `createHttpHandler(core, options)` is a function from a plain request (`{ method, path, query, headers, body }`) to a plain response (`{ status, headers, body }`, where `body` is a string or an async iterable of strings for a stream). A thin `listen()` maps `node:http` to and from it. Every unit test drives the handler, so unit tests open no socket. |
| D11 | The settings are `server.enabled` (default `true`), `server.port` (default `0`, the operating system picks a free port, and clients find it in `server.json`) and `server.allowed_origins` (default `[]`). |
| D12 | A server that cannot start (the port is taken, `server.json` cannot be written) is reported as a warning notice and the watcher runs without it. It does not stop the watcher: losing the control API must not halt automated work. |
| D13 | Browsers' `EventSource` cannot set an `Authorization` header, so a browser client reads the stream with `fetch` and a readable stream, which can. The documentation says so. The token is never put in a URL to work around it. |
| D14 | The contract suite from spec 23 runs against the HTTP adapter in two ways: in the unit suite over the handler through an in-memory transport, and once in the integration suite (`test-integration`) over a real loopback socket with the real `listen()`. |

## 3. Scope Coverage

| # | Requirement | Delivered by |
|---|---|---|
| R1 | The `server` settings block | `settings` |
| R2 | The handler, routes, status codes and error bodies | `http-handler` |
| R3 | `server.json`, the per-start token, bearer auth, `Host` and `Origin` checks, preflight, redaction | `access-control` |
| R4 | The SSE stream with `Last-Event-ID`, keep-alive and the stream cap | `event-stream` |
| R5 | The generated, committed OpenAPI document with a drift test | `openapi` |
| R6 | The `node:http` listener, the watcher lifecycle, notices and failure handling | `listener` |
| R7 | The contract suite over HTTP, in unit and integration form, and the CI path filter | `http-contract` |
| R8 | Documentation for client authors | `docs` |

## 4. Deferred work

none. Non-goals: remote binding, TLS, user accounts, a Unix-socket or named-pipe transport (an alternative for a later client), a WebSocket or JSON-RPC envelope, hot reload of settings, rate limiting beyond the body and stream caps, an ACP adapter for joining a live agent session.

## 5. Design

**Layout.** `src/server/` holds `handler.ts` (routing and mapping), `access.ts` (token, `Host`, `Origin`), `runtime-file.ts`, `sse.ts`, `openapi.ts` and `listen.ts`. It follows spec 21's core rules: no printing, no ambient reads, everything injected. The only random value, the token, comes from an injected `newToken()`, so tests are deterministic; `listen.ts` is the one file that imports `node:http`.

**Request flow.** Check `Host`, then `Origin`, then the bearer token, then route; then validate the body (size, JSON), then call the Core API; then map the result. A failure of an earlier check never reaches the Core API. Constant-time comparison uses `timingSafeEqual` on equal-length buffers.

**Runtime file.** `{ "protocol_version": "1.0", "host": "127.0.0.1", "port": 41873, "token": "...", "pid": 1234, "started_at": "...", "boot_id": "..." }`. Created with mode `0o600` where the OS supports it (on Windows the data directory is already per-user). A file left behind by a crash is overwritten on the next start, which is safe because only the watch-lock holder starts a server. A client treats a file whose `pid` is not alive, or whose port refuses a connection, as "no server".

**Streams.** The handler returns an async iterable. It reads the cursor in batches of up to 100, writes `id: <cursor>`, `event: <kind>` and `data: <json>` for each event, waits on a wake-up from the event sources (a short poll of the cursor every second when idle is acceptable), and sends a keep-alive every 15 seconds. The stream ends when the client disconnects or the server shuts down.

**OpenAPI.** Built by a pure function from the registry, so it is a unit test, not a build step. Operations become `POST /v1/invoke/{name}` entries with the registered input and output schemas, and background operations are documented under `/v1/operations` with the name as an enum.

**Tests.** A fake clock and a fake `newToken`. The in-memory transport implements `CoreClient` by calling the handler. The integration test starts the real listener on port 0 and runs the same suite once. The CI integration workflow's path filter gains `packages/argonyx/src/server/**` and the suite files, so a server change is verified before merge.

## 6. Relevant Files

`packages/argonyx/src/server/` (new), `src/core/` (from specs 21 and 23), `src/config/user-settings.ts`, `src/watcher/lock.ts`, `src/db/redact.ts`, `test/support/core-contract.ts` (spec 23), `test/support/http-client.ts` (new), `test/server/` (new), `test-integration/server.test.ts` (new), `.github/workflows/integration.yml`, `docs/api/openapi.json` (generated), `docs/server.md` (new), `docs/configuration.md`.

## 7. Step-by-step breakdown

1. Add the `server` settings block.
2. Write the handler and the routes against the Core API, test-first from the contract suite.
3. Add the access rules and the runtime file.
4. Add the event stream.
5. Generate the OpenAPI document and its drift test.
6. Add `listen()` and the watcher lifecycle.
7. Add the HTTP client for the contract suite, the integration test and the workflow change.
8. Write the client documentation.

## 8. Machine-readable plan

```argonyx-plan
tasks:
  - id: settings
    agent: builder
    description: Add the server block to the user settings with enabled, port and allowed_origins.
    dependencies: []
    acceptance_criteria:
      - With no settings file the defaults are enabled true, port 0 and allowed_origins empty
      - A port outside 0 to 65535 and an allowed_origins entry that is not an origin (scheme, host and optional port) are errors
      - An unknown key under server produces a warning and not an error
    scope:
      - packages/argonyx/src/config
      - packages/argonyx/test/config
  - id: http-handler
    agent: builder
    description: Write createHttpHandler with the routes, body validation and the status and error mapping, calling only the CoreClient interface.
    dependencies: [settings]
    acceptance_criteria:
      - POST /v1/invoke/{name} returns the operation's OperationResult as JSON with status 200, including ok false results
      - An unknown operation name returns 404 unknown_operation, a body that is not JSON returns 400 bad_request, and a body over 1 MiB returns 413
      - A thrown error returns 500 internal_error with no stack and no message from the thrown error
      - POST /v1/operations starts a background operation and returns 202 with its id, and GET, list and cancel behave as operations.get, list and cancel do
      - GET /v1/events returns the same events, cursor and more flag as events.read for the same query
      - The handler opens no socket and imports no node:http
    scope:
      - packages/argonyx/src/server
      - packages/argonyx/test/server
  - id: access-control
    agent: builder
    description: Add the runtime file, the per-start token, bearer authentication, Host and Origin checks, preflight handling and redaction of the token.
    dependencies: [http-handler]
    acceptance_criteria:
      - A request with no token or a wrong token returns 401 and the Core API is not called
      - A request whose Host header is not 127.0.0.1, localhost or [::1] with the server's port returns 403 forbidden_host
      - A request with an Origin header returns 403 forbidden_origin unless the origin is in allowed_origins, and a preflight is answered only for an allowed origin
      - server.json holds the port and a token, is replaced with a new token on each start, is removed on shutdown, and is created with mode 0o600 through an injected chmod except on win32
      - The token is accepted only in the Authorization header, never in the query string
      - The token never appears in a notice, a log line or an exported record
    scope:
      - packages/argonyx/src/server
      - packages/argonyx/test/server
  - id: event-stream
    agent: builder
    description: Add GET /v1/events/stream as server-sent events with the cursor as the message id, Last-Event-ID resume, filters, a keep-alive and a stream cap.
    dependencies: [access-control]
    acceptance_criteria:
      - Reading the stream yields every event once, each message id is the cursor after that event, and reconnecting with that id as Last-Event-ID yields the events after it with none missed or repeated
      - project_id and run_id filters apply to the stream
      - A keep-alive comment is sent every 15 seconds of the injected clock
      - The 17th concurrent stream is refused with 503 and closing one allows another
      - The stream ends when the server shuts down
    scope:
      - packages/argonyx/src/server
      - packages/argonyx/test/server
  - id: openapi
    agent: builder
    description: Generate the OpenAPI 3.1 document from the operation registry, commit it, and add the drift test.
    dependencies: [http-handler]
    acceptance_criteria:
      - docs/api/openapi.json is generated by a pure function and the test fails when it differs from the committed file
      - Every operation in the registry appears with its input and output schema, and no route is documented that the handler does not serve
      - The document declares the bearer scheme, the event schema, the SSE route, the error body and the protocol version
    scope:
      - packages/argonyx/src/server
      - packages/argonyx/test/server
      - docs/api
  - id: listener
    agent: builder
    description: Add listen with node:http on 127.0.0.1, host it from Core.watch with the shutdown order, report start and failure as notices, and run no server for watch --once.
    dependencies: [access-control, event-stream]
    acceptance_criteria:
      - The server binds only 127.0.0.1 and port 0 picks a free port that is written to server.json
      - Core.watch starts the server after the store is open and before polling, and on shutdown stops accepting, ends streams, waits up to 5 seconds, closes, removes server.json and only then closes the store
      - A port that is already in use, or an unwritable server.json, produces a warning notice and the watcher keeps running without a server
      - The started notice names the address and the runtime file path and never the token
      - watch --once starts no server and writes no server.json, and server.enabled false starts none
    scope:
      - packages/argonyx/src/server
      - packages/argonyx/src/core
      - packages/argonyx/test
  - id: http-contract
    agent: builder
    description: Run spec 23's contract suite over the HTTP handler in the unit suite and over a real loopback socket in the integration suite, and update the integration workflow's path filter.
    dependencies: [listener, openapi]
    acceptance_criteria:
      - The unit suite runs the shared contract suite through an in-memory transport that calls only the handler, with no socket opened
      - The integration suite starts the real listener on port 0 and passes the same suite unchanged, using the token from server.json
      - The suite imports only CoreClient and fakes, so no case is written twice
      - The integration workflow's path filter includes the server sources and the contract suite files
    scope:
      - packages/argonyx/test
      - packages/argonyx/test-integration
      - .github/workflows/integration.yml
  - id: docs
    agent: documenter
    description: Write docs/server.md for client authors, covering discovery through server.json, authentication, the routes, the cursor and SSE, the error codes and the protocol version rule.
    dependencies: [http-contract]
    acceptance_criteria:
      - docs/server.md shows how to find the data directory on each platform, read server.json, call an operation, read the cursor and follow the stream with fetch
      - The document states that no credential is ever entered or stored by the user, that the token is replaced on each start, and that EventSource cannot be used
      - docs/configuration.md lists the three server settings with their defaults
    scope:
      - docs
      - README.md
```

## 9. Validation

`pnpm check` and `pnpm test:integration`. Then by hand: start `argonyx watch`, read `server.json`, and with `curl -H "Authorization: Bearer <token>" -X POST http://127.0.0.1:<port>/v1/invoke/watcher.status -d '{}'` see the status; repeat with no header and see 401, with `-H "Host: example.com"` and see 403, and with `-H "Origin: http://example.com"` and see 403; follow `/v1/events/stream` with `curl -N`, kill and reconnect with `Last-Event-ID`; stop the watcher and see `server.json` removed.

## 10. Stage criteria

Enabling. It advances S4.5 by making the audit trail reachable by any client without the database schema becoming a public contract.

## 11. Risks

A local server is a new attack surface even on loopback. The controls are the per-start token, the `Host` and `Origin` checks, loopback-only binding and the body and stream caps. A same-user malicious process can read `server.json`; that is the same trust boundary that already lets it read the database and the config folder. On Windows the file's protection is the per-user data directory, not a mode. Idle SSE polling of the cursor every second is simple and cheap for one local client; a notification from the writers is a later optimization. A fixed default port was rejected because a taken port would stop a client from connecting by convention; `server.json` is the single discovery path.

## 12. Choices for review

| # | Choice |
|---|---|
| 1 | D11: the server is on by default. It is loopback-only and token-protected, and a TUI or GUI should work with no setup; the cost is that every watcher exposes a local port. |
| 2 | D12: a server that cannot start is a warning, not a failure of the watcher. |
| 3 | D7: `server.allowed_origins` exists now for a browser-based GUI. It could wait until such a GUI is real; it is cheap and defaults to closed. |
| 4 | D2: `ok: false` operation results are HTTP 200. A client that wants status codes for refusals must read the body; this keeps one result shape across the in-process API and HTTP. |
| 5 | D10 and D14: the handler is transport-free so unit tests open no socket (AGENTS.md), with one real-socket integration test. |
