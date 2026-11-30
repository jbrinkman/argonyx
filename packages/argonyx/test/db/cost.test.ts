import { describe, expect, it } from "vitest";
import { costFromPrice, normalizeUsage } from "../../src/db/cost.js";
import { seeded } from "./helpers.js";

describe("normalizeUsage", () => {
  it("estimates when the provider reports zero tokens", () => {
    const u = normalizeUsage(
      { input: 0, output: 0, cost: { total: 0 } },
      { requestText: "a".repeat(41), responseText: "b".repeat(8) },
    );
    expect(u).toMatchObject({
      input_tokens: 11,
      output_tokens: 2,
      token_source: "estimated",
      cost_basis: "estimated",
      method_id: "chars_per_token_v1",
      cost_total: null,
    });
  });

  it("maps totalFromProvider to billed or notional", () => {
    const base = { input: 10, output: 5, cost: { total: 0.5 } };
    expect(
      normalizeUsage({ ...base, cost: { total: 0.5, totalFromProvider: true } }),
    ).toMatchObject({
      token_source: "provider_reported",
      cost_basis: "billed",
      cost_total: 0.5,
      method_id: null,
    });
    expect(normalizeUsage({ ...base, costFromProvider: false }).cost_basis).toBe("notional");
  });

  it("leaves cost unset and estimated when tokens are reported without a cost", () => {
    expect(normalizeUsage({ input: 10, output: 5 })).toMatchObject({
      input_tokens: 10,
      output_tokens: 5,
      token_source: "provider_reported",
      cost_basis: "estimated",
      cost_total: null,
      method_id: null,
    });
    expect(normalizeUsage({ input: 10, output: 5, cost: {} })).toMatchObject({
      cost_basis: "estimated",
      cost_total: null,
    });
  });

  it("keeps a reported cost of zero as a real zero", () => {
    expect(normalizeUsage({ input: 10, output: 5, cost: { total: 0 } })).toMatchObject({
      cost_basis: "notional",
      cost_total: 0,
    });
  });

  it("records unknown when there is nothing to go on", () => {
    expect(normalizeUsage(undefined).token_source).toBe("unknown");
    expect(normalizeUsage({ input: 0, output: 0 }).token_source).toBe("unknown");
  });

  it("computes cost from a price row", () => {
    const u = normalizeUsage(
      { input: 0, output: 0 },
      { requestText: "x".repeat(4_000_000), responseText: "" },
    );
    expect(
      costFromPrice(u, {
        input_per_mtok: 3,
        output_per_mtok: 15,
        cache_read_per_mtok: 0,
        cache_write_per_mtok: 0,
      }),
    ).toBeCloseTo(3);
  });
});

describe("pricing and estimated rows", () => {
  it("looks up the latest price effective at a time and prices estimated calls only", () => {
    const { store, runId } = seeded();
    const price = (effective_from: string, input: number, version: string) =>
      store.recordPricing({
        provider: "p",
        model: "m",
        effective_from,
        input_per_mtok: input,
        output_per_mtok: 0,
        cache_read_per_mtok: 0,
        cache_write_per_mtok: 0,
        version,
      });
    price("2025-01-01T00:00:00Z", 1, "v1");
    price("2026-01-01T00:00:00Z", 2, "v2");
    expect(store.priceFor("p", "m", "2025-06-01T00:00:00Z")?.version).toBe("v1");
    expect(store.priceFor("p", "m", "2026-06-01T00:00:00Z")?.version).toBe("v2");
    expect(store.priceFor("p", "m", "2024-01-01T00:00:00Z")).toBeUndefined();

    const stepId = store.startStep({ runId, path: "a", stepKey: "a", kind: "agent" });
    const t = "2026-06-01T00:00:00Z";
    store.recordLlmCall({
      stepId,
      provider: "p",
      model: "m",
      startedAt: t,
      endedAt: t,
      usage: { input: 0, output: 0 },
      estimateFrom: { requestText: "x".repeat(4_000_000), responseText: "" },
    });
    store.recordLlmCall({
      stepId,
      provider: "p",
      model: "m",
      startedAt: t,
      endedAt: t,
      usage: { input: 1_000_000, output: 0, cost: { total: 7, totalFromProvider: true } },
    });
    const calls = store.exportRun(runId)?.llm_calls ?? [];
    expect(calls.map((c) => [c.seq, c.cost_total, c.cost_basis])).toEqual([
      [1, 2, "estimated"],
      [2, 7, "billed"],
    ]);
  });

  it("prices reported tokens that came without a cost, and leaves NULL when there is no price", () => {
    const { store, runId } = seeded();
    const stepId = store.startStep({ runId, path: "a", stepKey: "a", kind: "agent" });
    const t = "2026-06-01T00:00:00Z";
    const call = (model: string) =>
      store.recordLlmCall({
        stepId,
        provider: "p",
        model,
        startedAt: t,
        endedAt: t,
        usage: { input: 1_000_000, output: 0 },
      });
    store.recordPricing({
      provider: "p",
      model: "priced",
      effective_from: "2026-01-01T00:00:00Z",
      input_per_mtok: 3,
      output_per_mtok: 0,
      cache_read_per_mtok: 0,
      cache_write_per_mtok: 0,
      version: "v1",
    });
    call("priced");
    call("unpriced");
    const calls = store.exportRun(runId)?.llm_calls ?? [];
    expect(calls.map((c) => [c.cost_total, c.cost_basis, c.token_source])).toEqual([
      [3, "estimated", "provider_reported"],
      [null, "estimated", "provider_reported"],
    ]);
  });
});
