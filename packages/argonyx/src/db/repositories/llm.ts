import { costFromPrice, type EstimateText, normalizeUsage, type PiUsageInput } from "../cost.js";
import { sha256 } from "../hash.js";
import type { PricingRow, SourceLayer } from "../types.js";
import { type Ctx, newId, putPayload, redactOpt, requireStep, toText } from "./shared.js";

export interface RecordLlmCallInput {
  llmCallId?: string;
  stepId: string;
  provider: string;
  model: string;
  promptVersionId?: string;
  /** Pi usage as reported; null or undefined records `token_source = unknown`. */
  usage: PiUsageInput | null | undefined;
  /** Request and response text, used only when the provider reports zero tokens. */
  estimateFrom?: EstimateText;
  stopReason?: string;
  startedAt: string;
  endedAt: string;
}

export interface RecordMessageInput {
  llmCallId: string;
  role: string;
  content: string;
}

export interface RecordToolCallInput {
  toolCallId?: string;
  stepId: string;
  llmCallId?: string;
  tool: string;
  args: unknown;
  result?: unknown;
  isError?: boolean;
  decision: "allow" | "deny";
  denyReason?: string;
  startedAt: string;
  endedAt: string;
}

export interface UpsertPromptVersionInput {
  agent: string;
  sourceLayer: SourceLayer;
  promptText: string;
  settings: unknown;
}

export function llmRepo(ctx: Ctx) {
  const { db } = ctx;

  function priceFor(provider: string, model: string, at: string): PricingRow | undefined {
    return db.get<PricingRow>(
      `SELECT provider, model, effective_from, input_per_mtok, output_per_mtok,
              cache_read_per_mtok, cache_write_per_mtok, version
       FROM pricing
       WHERE provider = :provider AND model = :model AND effective_from <= :at
       ORDER BY effective_from DESC, rowid DESC LIMIT 1`,
      { provider, model, at },
    );
  }

  function insertMessage(
    llmCallId: string,
    stepId: string,
    runId: string,
    seq: number,
    role: string,
    content: string,
  ): string {
    const messageId = newId();
    db.run(
      `INSERT INTO messages (message_id, llm_call_id, step_id, run_id, seq, role, content_hash)
       VALUES (:messageId, :llmCallId, :stepId, :runId, :seq, :role, :hash)`,
      { messageId, llmCallId, stepId, runId, seq, role, hash: putPayload(ctx, content, "message") },
    );
    return messageId;
  }

  function messageContext(llmCallId: string) {
    const call = db.get<{ step_id: string; run_id: string }>(
      "SELECT step_id, run_id FROM llm_calls WHERE llm_call_id = :llmCallId",
      { llmCallId },
    );
    if (!call) throw new Error(`unknown llm call ${llmCallId}`);
    const next = db.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM messages WHERE step_id = :stepId",
      { stepId: call.step_id },
    );
    return { ...call, stored: next?.n ?? 0 };
  }

  return {
    priceFor,

    /** Versioned pricing; rows are never changed, a newer `effective_from` supersedes. */
    recordPricing(row: PricingRow): void {
      db.run(
        `INSERT INTO pricing (provider, model, effective_from, input_per_mtok, output_per_mtok,
           cache_read_per_mtok, cache_write_per_mtok, version)
         VALUES (:provider, :model, :effective_from, :input_per_mtok, :output_per_mtok,
           :cache_read_per_mtok, :cache_write_per_mtok, :version)`,
        { ...row },
      );
    },

    /** Normalizes usage; an estimated row's cost is computed from the pricing table. */
    recordLlmCall(input: RecordLlmCallInput): string {
      const step = requireStep(ctx, input.stepId);
      const usage = normalizeUsage(input.usage, input.estimateFrom);
      if (
        usage.cost_basis === "estimated" &&
        usage.cost_total === null &&
        usage.input_tokens !== null
      ) {
        const price = priceFor(input.provider, input.model, input.endedAt);
        if (price) usage.cost_total = costFromPrice(usage, price);
      }
      const llmCallId = input.llmCallId ?? newId();
      db.transaction(() => {
        const next = db.get<{ seq: number }>(
          "SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM llm_calls WHERE step_id = :stepId",
          { stepId: input.stepId },
        );
        db.run(
          `INSERT INTO llm_calls (llm_call_id, step_id, run_id, seq, provider, model, prompt_version_id,
             input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_total,
             cost_basis, token_source, method_id, stop_reason, started_at, ended_at)
           VALUES (:llmCallId, :stepId, :runId, :seq, :provider, :model, :promptVersionId,
             :inputTokens, :outputTokens, :cacheRead, :cacheWrite, :cost,
             :costBasis, :tokenSource, :methodId, :stopReason, :startedAt, :endedAt)`,
          {
            llmCallId,
            stepId: input.stepId,
            runId: step.run_id,
            seq: next?.seq ?? 1,
            provider: input.provider,
            model: input.model,
            promptVersionId: input.promptVersionId,
            inputTokens: usage.input_tokens,
            outputTokens: usage.output_tokens,
            cacheRead: usage.cache_read_tokens,
            cacheWrite: usage.cache_write_tokens,
            cost: usage.cost_total,
            costBasis: usage.cost_basis,
            tokenSource: usage.token_source,
            methodId: usage.method_id,
            stopReason: redactOpt(ctx, input.stopReason),
            startedAt: input.startedAt,
            endedAt: input.endedAt,
          },
        );
      });
      return llmCallId;
    },

    /** Appends one message at the next position in the step's transcript. */
    recordMessage(input: RecordMessageInput): string {
      return db.transaction(() => {
        const c = messageContext(input.llmCallId);
        return insertMessage(
          input.llmCallId,
          c.step_id,
          c.run_id,
          c.stored,
          input.role,
          input.content,
        );
      });
    },

    /**
     * Stores only the messages of `history` not yet stored for the step, so history resent on each
     * call is not duplicated. Positions already stored are skipped. `base` is the number of messages
     * the step already had when this history began (a second session in one attempt): `history[0]`
     * then sits at position `base`, not 0. Returns the new message ids.
     */
    recordMessages(
      llmCallId: string,
      history: Array<{ role: string; content: string }>,
      base = 0,
    ): string[] {
      return db.transaction(() => {
        const c = messageContext(llmCallId);
        return history
          .slice(Math.max(0, c.stored - base))
          .map((m, i) =>
            insertMessage(llmCallId, c.step_id, c.run_id, c.stored + i, m.role, m.content),
          );
      });
    },

    recordToolCall(input: RecordToolCallInput): string {
      const step = requireStep(ctx, input.stepId);
      const toolCallId = input.toolCallId ?? newId();
      db.run(
        `INSERT INTO tool_calls (tool_call_id, step_id, llm_call_id, run_id, tool, args_hash, result_hash,
           is_error, decision, deny_reason, started_at, ended_at)
         VALUES (:toolCallId, :stepId, :llmCallId, :runId, :tool, :argsHash, :resultHash,
           :isError, :decision, :denyReason, :startedAt, :endedAt)`,
        {
          toolCallId,
          stepId: input.stepId,
          llmCallId: input.llmCallId,
          runId: step.run_id,
          tool: input.tool,
          argsHash: putPayload(ctx, toText(input.args), "tool_args"),
          resultHash:
            input.result === undefined
              ? null
              : putPayload(ctx, toText(input.result), "tool_result"),
          isError: input.isError ? 1 : 0,
          decision: input.decision,
          denyReason: redactOpt(ctx, input.denyReason),
          startedAt: input.startedAt,
          endedAt: input.endedAt,
        },
      );
      return toolCallId;
    },

    /** The id is the hash of the redacted prompt text plus settings. The prompt is stored once. */
    upsertPromptVersion(input: UpsertPromptVersionInput): string {
      const contentHash = putPayload(ctx, input.promptText, "prompt");
      const settings = ctx.redact(JSON.stringify(input.settings ?? {}));
      const id = sha256(`${contentHash}\n${settings}`);
      db.run(
        `INSERT OR IGNORE INTO prompt_versions (prompt_version_id, agent, source_layer, content_hash, settings)
         VALUES (:id, :agent, :sourceLayer, :contentHash, :settings)`,
        { id, agent: input.agent, sourceLayer: input.sourceLayer, contentHash, settings },
      );
      return id;
    },
  };
}
