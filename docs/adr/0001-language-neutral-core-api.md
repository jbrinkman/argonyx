# The core API is language-neutral: HTTP+JSON with an event cursor

Clients (the CLI, and later a TUI and a GUI written in languages other than Node) reach Argonyx only through a typed Core API, so the contract must not depend on TypeScript. Operations are plain HTTP+JSON. Events are read from a durable cursor, with SSE as an optional streaming form of the same cursor. The contract is generated from the typebox schemas as OpenAPI and changes additively within a major version. The API is the only supported read path, so the SQLite schema stays private and can change without breaking a client. The in-process API is built first, the HTTP adapter second, and both pass one contract test suite.

Local access needs no credential from the user. Each server start writes an owner-only runtime file with the port and a random token that is replaced on every start, and the server checks `Host` and `Origin`. Credentials are required only for optional extras such as remote binding or an authenticated provider, and those store a reference, never a value.

## Considered options

- **ACP:** a protocol between an editor and one agent over stdio, with no vocabulary for projects, runs, evals or administration, and a process topology (the client spawns the agent) that does not fit one long-lived server with several clients.
- **MCP and A2A:** they solve different problems (tools for a model, agent-to-agent calls).
- **gRPC:** a second schema language beside the typebox and JSON Schema we already have.
- **JSON-RPC over WebSocket:** weaker schema tooling and a harder proxy and auth story. Still open if a client needs it.
- **Direct SQLite access for clients:** rejected so the store can change without breaking every client.
- **HTTP+SSE with responses over the stream:** the shape MCP moved away from. Our operations never need a persistent connection and events resume from a cursor.
