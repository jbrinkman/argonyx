# Token and cost estimation

Every `llm_calls` row says where its numbers came from. Nothing is silently guessed.

## Fields

| Column | Values | Meaning |
|---|---|---|
| `token_source` | `provider_reported` | The provider returned token counts and Argonyx stored them as given. |
| | `estimated` | The provider reported zero input and zero output tokens and Argonyx estimated them. |
| | `unknown` | No usage was available and no text was supplied to estimate from. Token columns are `NULL`. |
| `cost_basis` | `billed` | Pi's `cost.totalFromProvider` was true: the provider reported the actual charge. |
| | `notional` | Pi computed the cost from its own model price table. It is a list-price figure, not a charge. |
| | `estimated` | The cost was computed from Argonyx's `pricing` table, either over estimated tokens or because the provider reported tokens without a cost. If there is no pricing row, `cost_total` is `NULL`. |
| `method_id` | `chars_per_token_v1` or `NULL` | The estimation method. `NULL` when nothing was estimated. |

Providers that cost nothing (for example ACP-based CLI providers) never record `billed`. They report `notional`, or `estimated` when their token counts are zero.

## What is estimated

Only calls where the provider reports **both** input and output tokens as zero. Calls with any reported tokens are stored as reported, and their cost is Pi's `cost.total`. If Pi reports tokens but no `cost.total`, the tokens stay `provider_reported` and only the cost is derived from the `pricing` table (`cost_basis` `estimated`); a reported `cost.total` of `0` is kept as `0`. Cache read and write token counts are copied through; they are not estimated.

## Method `chars_per_token_v1`

```
input_tokens  = ceil(characters in the request text  / 4)
output_tokens = ceil(characters in the response text / 4)
cost_total    = (tokens x price per million) / 1,000,000
```

The request text is what the engine sent for this call (system prompt, history, and tool results). The response text is the assistant message, including tool-call arguments. Cost uses the `pricing` row for the provider and model with the latest `effective_from` at or before the call's end time. If there is no such row, `cost_total` stays `NULL`.

## Known error

Four characters per token is an English-prose average. Expect it to be off, in either direction, by roughly 20 to 40 percent on prose and by more on code, JSON, non-English text, and very short inputs. It ignores hidden provider overhead (tool schemas, provider-side system text) and so usually **under**-counts. Treat estimated rows as order-of-magnitude, never as billing data. Sums of costs should be reported with `cost_basis` alongside.

## Pricing

`pricing` is insert-only and versioned (`version`, `effective_from`). A price change is a new row, so costs for estimated rows can be recomputed from the table and an old figure stays explainable.

## Adding a method

1. Pick a new id such as `tokenizer_x_v1`. Never reuse or redefine an existing id; a changed method is a new id.
2. Implement it in `packages/argonyx/src/db/cost.ts` and select it in `normalizeUsage`.
3. Describe it in this file: what it estimates, the formula, and its known error.
4. Add tests showing the ids written to `method_id`, `token_source`, and `cost_basis`.
