# Findings: Argonyx subagent capability

Run in the grilling session with Pi 1.5.2 on Node 24.15 (Node 22.19 was not available; 22.18 is installed). Scripts were throwaway files in a temp directory outside the repo, using a fake machine setup (a global extension and skill, a project extension and skill, and AGENTS.md files in the user, parent, and project directories) and a fake provider registered through `extensionFactories` with a custom `streamSimple`, so no network or key was needed.

| # | Check | Result |
|---|---|---|
| 1 | `DefaultResourceLoader` with defaults | Discovered the project and global extensions, both skills, and three AGENTS.md files (user dir, parent, project). |
| 2 | Loader with `noExtensions`, `noSkills`, `noPromptTemplates`, `noThemes`, `noContextFiles` | Nothing discovered. |
| 3 | Same, with `agentsFilesOverride` keeping only the project directory's files | Only the project AGENTS.md loaded. |
| 4 | Full session (`createAgentSession`) using the locked loader and `tools: ["read"]` | Active tools exactly `["read"]`; neither the global or project extension tool nor any machine context appeared in the system prompt. |
| 5 | `appendSystemPrompt` | Text appended to Pi's base system prompt (the base prompt is retained and mentions Pi doc paths). |
| 6 | Two concurrent in-process sessions, different `cwd` and tools | Each read its own `marker.txt`; elapsed 834 ms against about 1,600 ms sequential. |
| 7 | `abort()` on one of them | That session ended with stop reason `aborted`; the other finished normally. |
| 8 | Fake provider via `registerProvider` with `streamSimple` | Works for tests: model selected with `modelRuntime.setRuntimeApiKey` and `session.setModel`. |

Candidate bases (GitHub, read 2026-11): `nicobailon/pi-subagents`, MIT, 380 TypeScript files, 5.7 MB, largest file `src/runs/foreground/subagent-executor.ts` (485 KB), directories for missions, workflows, intercom, TUI, scheduled runs, and worktrees. Pi's `examples/extensions/subagent/`: `index.ts` 1,257 lines and `agents.ts` 157 lines, one `pi` process per subagent.

Not verified: Node 22.19; a real provider extension (for example claude-cli) through `extensionFactories`; whether Pi's `bash` tool accepts a runtime deadline; behavior under real network failures.
