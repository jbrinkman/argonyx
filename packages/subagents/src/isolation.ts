import { relative, resolve, sep } from "node:path";
import {
  type BashOperations,
  type CreateAgentSessionResult,
  createAgentSession,
  createBashToolDefinition,
  createLocalBashOperations,
  DefaultResourceLoader,
  type ExtensionFactory,
  type ModelRuntime,
  SessionManager,
  SettingsManager,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { decide } from "./hooks.js";
import { SUBMIT_RESULT } from "./submit-result.js";
import type { AgentRunSpec, RunHooks } from "./types.js";

function isInside(dir: string, file: string): boolean {
  const rel = relative(resolve(dir), resolve(file));
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`);
}

/** Bridges Pi's `tool_call` event to `hooks.beforeToolCall`. A deny blocks the call with the reason. */
function beforeToolCallBridge(hooks: RunHooks): ExtensionFactory {
  return (pi) => {
    pi.on("tool_call", async (event) => {
      const decision = await decide(hooks, {
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        input: event.input as Record<string, unknown>,
      });
      return decision.allow ? undefined : { block: true, reason: decision.reason };
    });
  };
}

/**
 * The built-in `bash` tool over `operations`. When `toolTimeoutMs` is set, every call's timeout is
 * capped at it (spike 1), whatever timeout the model asked for.
 */
function boundedBash(
  cwd: string,
  operations: BashOperations,
  toolTimeoutMs: number | undefined,
): ToolDefinition {
  const limitSeconds = toolTimeoutMs === undefined ? undefined : toolTimeoutMs / 1000;
  return createBashToolDefinition(cwd, {
    operations: {
      exec: (command, execCwd, options) => {
        if (limitSeconds === undefined) return operations.exec(command, execCwd, options);
        return operations.exec(command, execCwd, {
          ...options,
          timeout: Math.min(options.timeout ?? limitSeconds, limitSeconds),
        });
      },
    },
  }) as unknown as ToolDefinition;
}

export interface LockedSessionInput {
  spec: AgentRunSpec;
  hooks: RunHooks;
  modelRuntime: ModelRuntime;
  /** Fresh temporary directory used as Pi's agent directory. */
  agentDir: string;
  submitTool: ToolDefinition;
}

/**
 * Builds one session that sees only what the spec names. Machine discovery is fixed off here and
 * callers cannot pass a loader or discovery flags (D3).
 */
export async function createLockedSession(
  input: LockedSessionInput,
): Promise<CreateAgentSessionResult> {
  const { spec, hooks, modelRuntime, agentDir, submitTool } = input;
  const extensions = spec.extensions ?? [];

  const settingsManager = SettingsManager.inMemory({
    compaction: { enabled: false },
    retry: { enabled: false },
  });

  const resourceLoader = new DefaultResourceLoader({
    cwd: spec.cwd,
    agentDir,
    settingsManager,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: false,
    agentsFilesOverride: ({ agentsFiles }) => ({
      agentsFiles:
        spec.contextFiles === "project"
          ? agentsFiles.filter((f) => isInside(spec.cwd, f.path))
          : [],
    }),
    extensionFactories: [
      beforeToolCallBridge(hooks),
      ...extensions.flatMap((e) => ("factory" in e ? [e.factory] : [])),
    ],
    additionalExtensionPaths: extensions.flatMap((e) => ("path" in e ? [e.path] : [])),
    additionalSkillPaths: [...(spec.skills ?? [])],
    appendSystemPrompt: [spec.promptAppend],
  });
  await resourceLoader.reload();

  const customTools: ToolDefinition[] = [submitTool];
  if (
    spec.tools.includes("bash") &&
    (spec.bashOperations || spec.limits.toolTimeoutMs !== undefined)
  ) {
    customTools.push(
      boundedBash(
        spec.cwd,
        spec.bashOperations ?? createLocalBashOperations(),
        spec.limits.toolTimeoutMs,
      ),
    );
  }

  return createAgentSession({
    cwd: spec.cwd,
    agentDir,
    resourceLoader,
    modelRuntime,
    settingsManager,
    tools: [...spec.tools, SUBMIT_RESULT],
    customTools,
    sessionManager: SessionManager.inMemory(spec.cwd),
    ...(spec.thinking !== undefined ? { thinkingLevel: spec.thinking } : {}),
  });
}
