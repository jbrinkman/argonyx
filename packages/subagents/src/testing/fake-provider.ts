import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AssistantMessage,
  createAssistantMessageEventStream,
  type Message,
  type Model,
  type SimpleStreamOptions,
  type ToolCall,
  type TranscriptContext,
} from "@earendil-works/pi-ai";
import type { ExtensionFactory, ModelRuntime } from "@earendil-works/pi-coding-agent";
import { createIsolatedModelRuntime } from "../model-runtime.js";

/** Scripted usage for one assistant turn. Unset numbers are zero. */
export interface FakeUsage {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  /** Total cost in dollars. */
  cost?: number;
  /** Report the cost as billed by the provider. */
  costFromProvider?: boolean;
}

export interface FakeFlow {
  /** Wait this long before streaming. Honors the abort signal. */
  delayMs?: number;
  usage?: FakeUsage;
}

export interface FakeToolCall {
  name: string;
  arguments: Record<string, unknown>;
  id?: string;
}

/** One assistant turn: text, tool calls (with optional text), or an error. */
export type FakeTurn =
  | ({ text: string; toolCalls?: undefined; error?: undefined } & FakeFlow)
  | ({ toolCalls: readonly FakeToolCall[]; text?: string; error?: undefined } & FakeFlow)
  | ({ error: string; text?: undefined; toolCalls?: undefined } & FakeFlow);

export interface FakeRequest {
  messages: readonly Message[];
  /** The leading system message flattened to text, for assertions. */
  systemPrompt: string;
  /** Names of every tool declared to the model so far in the transcript. */
  toolNames: string[];
}

function describeRequest(messages: readonly Message[]): FakeRequest {
  let systemPrompt = "";
  const toolNames: string[] = [];
  for (const m of messages) {
    if (m.role !== "system") continue;
    const content =
      typeof m.content === "string" ? m.content : m.content.map((c) => c.text).join("\n");
    const sections = Object.values(m.sections ?? {}).filter((v): v is string => v !== null);
    systemPrompt += [content, ...sections].filter(Boolean).join("\n");
    for (const t of m.toolsAdded ?? []) toolNames.push(t.name);
  }
  return { messages, systemPrompt, toolNames };
}

export interface FakeRun {
  /** Isolated runtime with the fake key set. Pass to `runAgent` options. */
  modelRuntime: ModelRuntime;
  /** `fake/fake-model`. */
  model: string;
  /** Registers the fake provider. Pass in `spec.extensions`. */
  extension: ExtensionFactory;
  /** Context of every model call so far. */
  requests: FakeRequest[];
  /** The provider's stream function, for tests of the fake itself. */
  streamSimple: (
    model: Model<string>,
    context: TranscriptContext,
    options?: SimpleStreamOptions,
  ) => ReturnType<typeof buildStream>;
  /** Number of model calls so far. */
  callCount(): number;
}

export const FAKE_PROVIDER = "fake";
export const FAKE_MODEL_ID = "fake-model";
const FAKE_API = "fake-api";

function usageOf(flow: FakeUsage | undefined) {
  const input = flow?.input ?? 0;
  const output = flow?.output ?? 0;
  const cacheRead = flow?.cacheRead ?? 0;
  const cacheWrite = flow?.cacheWrite ?? 0;
  const total = flow?.cost ?? 0;
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    totalTokens: input + output + cacheRead + cacheWrite,
    cost: {
      input: 0,
      output: total,
      cacheRead: 0,
      cacheWrite: 0,
      total,
      totalFromProvider: flow?.costFromProvider ?? false,
    },
  };
}

function wait(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

function buildStream(
  model: Model<string>,
  turn: FakeTurn | undefined,
  options: SimpleStreamOptions | undefined,
) {
  const stream = createAssistantMessageEventStream();
  const base = (): AssistantMessage => ({
    role: "assistant",
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: usageOf(turn?.usage),
    stopReason: "pending",
    timestamp: Date.now(),
  });
  const fail = (
    stopReason: "error" | "aborted",
    errorMessage: string,
    partial: AssistantMessage,
  ) => {
    const error = { ...partial, stopReason, errorMessage };
    stream.push({ type: "error", reason: stopReason, error });
    stream.end(error);
  };

  void (async () => {
    const partial = base();
    try {
      if (turn?.delayMs) await wait(turn.delayMs, options?.signal);
      if (options?.signal?.aborted) return fail("aborted", "Request was aborted", partial);
      if (!turn) return fail("error", "fake provider: script exhausted", partial);
      stream.push({ type: "start", partial: { ...partial } });
      if (turn.error !== undefined) return fail("error", turn.error, partial);
      if (turn.text) {
        partial.content = [...partial.content, { type: "text", text: "" }];
        stream.push({ type: "text_start", contentIndex: 0, partial: { ...partial } });
        partial.content = [{ type: "text", text: turn.text }];
        stream.push({
          type: "text_delta",
          contentIndex: 0,
          delta: turn.text,
          partial: { ...partial },
        });
        stream.push({
          type: "text_end",
          contentIndex: 0,
          content: turn.text,
          partial: { ...partial },
        });
      }
      let n = 0;
      for (const call of turn.toolCalls ?? []) {
        n += 1;
        const block: ToolCall = {
          type: "toolCall",
          id: call.id ?? `fake-call-${Date.now()}-${n}`,
          name: call.name,
          arguments: call.arguments as ToolCall["arguments"],
        };
        const contentIndex = partial.content.length;
        partial.content = [...partial.content, { ...block, arguments: {} }];
        stream.push({ type: "toolcall_start", contentIndex, partial: { ...partial } });
        partial.content = [...partial.content.slice(0, contentIndex), block];
        stream.push({
          type: "toolcall_end",
          contentIndex,
          toolCall: block,
          partial: { ...partial },
        });
      }
      const reason = turn.toolCalls?.length ? "toolUse" : "stop";
      const message = { ...partial, stopReason: reason } satisfies AssistantMessage;
      stream.push({ type: "done", reason, message });
      stream.end(message);
    } catch (err) {
      fail("error", err instanceof Error ? err.message : String(err), partial);
    }
  })();
  return stream;
}

/**
 * A scripted Pi provider for tests: no network, no key. Each model call consumes the next turn
 * of `script`; a call past the end of the script returns an error. Test-only.
 */
export async function createFakeRun(script: readonly FakeTurn[]): Promise<FakeRun> {
  const requests: FakeRequest[] = [];
  let calls = 0;

  const streamSimple = (
    model: Model<string>,
    context: TranscriptContext,
    options?: SimpleStreamOptions,
  ) => {
    requests.push(describeRequest([...context.messages]));
    const turn = script[calls];
    calls += 1;
    return buildStream(model, turn, options);
  };

  const extension: ExtensionFactory = (pi) => {
    pi.registerProvider(FAKE_PROVIDER, {
      name: "Fake",
      baseUrl: "http://fake.invalid",
      apiKey: "fake",
      api: FAKE_API,
      streamSimple: streamSimple as never,
      models: [
        {
          id: FAKE_MODEL_ID,
          name: "Fake model",
          reasoning: false,
          input: ["text"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: 128_000,
          maxTokens: 16_384,
        },
      ],
    });
  };

  const modelRuntime = await createIsolatedModelRuntime(
    mkdtempSync(join(tmpdir(), "argonyx-fake-runtime-")),
  );
  await modelRuntime.setRuntimeApiKey(FAKE_PROVIDER, "x");
  return {
    modelRuntime,
    model: `${FAKE_PROVIDER}/${FAKE_MODEL_ID}`,
    extension,
    requests,
    streamSimple,
    callCount: () => calls,
  };
}
