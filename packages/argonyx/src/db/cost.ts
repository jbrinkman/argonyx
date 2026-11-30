/** Token and cost normalization. The method is documented in docs/observability/estimation.md. */

export type TokenSource = "provider_reported" | "estimated" | "unknown";
export type CostBasis = "billed" | "notional" | "estimated";

export const CHARS_PER_TOKEN_V1 = "chars_per_token_v1";
export const CHARS_PER_TOKEN = 4;

/** Structural input: the runner's `UsageRecord`, or Pi's raw usage with `cost.totalFromProvider`. */
export interface PiUsageInput {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
  cost?: { total?: number; totalFromProvider?: boolean };
  /** Set by the subagents runner from Pi's `cost.totalFromProvider`. */
  costFromProvider?: boolean;
}

export interface EstimateText {
  requestText: string;
  responseText: string;
}

export interface NormalizedUsage {
  input_tokens: number | null;
  output_tokens: number | null;
  cache_read_tokens: number | null;
  cache_write_tokens: number | null;
  /** Provider-reported cost, or null when it must be computed from pricing (estimated rows). */
  cost_total: number | null;
  token_source: TokenSource;
  cost_basis: CostBasis;
  method_id: string | null;
}

export interface Price {
  input_per_mtok: number;
  output_per_mtok: number;
  cache_read_per_mtok: number;
  cache_write_per_mtok: number;
}

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

export function normalizeUsage(
  usage: PiUsageInput | null | undefined,
  text?: EstimateText,
): NormalizedUsage {
  if (!usage) {
    return {
      input_tokens: null,
      output_tokens: null,
      cache_read_tokens: null,
      cache_write_tokens: null,
      cost_total: null,
      token_source: "unknown",
      cost_basis: "estimated",
      method_id: null,
    };
  }
  const cache = { read: usage.cacheRead ?? 0, write: usage.cacheWrite ?? 0 };
  if (usage.input === 0 && usage.output === 0) {
    return {
      input_tokens: text ? estimateTokens(text.requestText) : null,
      output_tokens: text ? estimateTokens(text.responseText) : null,
      cache_read_tokens: cache.read,
      cache_write_tokens: cache.write,
      cost_total: null,
      token_source: text ? "estimated" : "unknown",
      cost_basis: "estimated",
      method_id: text ? CHARS_PER_TOKEN_V1 : null,
    };
  }
  // Tokens were reported but no cost came with them: leave the cost unset so it can be priced from
  // the `pricing` table, never a silent zero.
  const reportedCost = usage.cost?.total;
  const fromProvider = usage.costFromProvider ?? usage.cost?.totalFromProvider === true;
  return {
    input_tokens: usage.input,
    output_tokens: usage.output,
    cache_read_tokens: cache.read,
    cache_write_tokens: cache.write,
    cost_total: reportedCost ?? null,
    token_source: "provider_reported",
    cost_basis: reportedCost === undefined ? "estimated" : fromProvider ? "billed" : "notional",
    method_id: null,
  };
}

/** Cost in dollars from a pricing row. Used only for estimated rows. */
export function costFromPrice(usage: NormalizedUsage, price: Price): number {
  return (
    ((usage.input_tokens ?? 0) * price.input_per_mtok +
      (usage.output_tokens ?? 0) * price.output_per_mtok +
      (usage.cache_read_tokens ?? 0) * price.cache_read_per_mtok +
      (usage.cache_write_tokens ?? 0) * price.cache_write_per_mtok) /
    1_000_000
  );
}
