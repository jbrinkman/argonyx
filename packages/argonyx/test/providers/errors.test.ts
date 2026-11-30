import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import {
  isProviderError,
  isProviderErrorKind,
  isRetryable,
  PROVIDER_ERROR_KINDS,
  ProviderError,
} from "../../src/providers/errors.js";

describe("ProviderError (spec 05 R3)", () => {
  it("has exactly the six kinds", () => {
    expect([...PROVIDER_ERROR_KINDS].sort()).toEqual(
      ["invalid", "not_found", "rate_limited", "transient", "unauthorized", "unavailable"].sort(),
    );
  });

  it.each(PROVIDER_ERROR_KINDS)("constructs kind %s and is distinguishable by a guard", (kind) => {
    const err = new ProviderError(kind, "boom");
    expect(err).toBeInstanceOf(Error);
    expect(isProviderError(err)).toBe(true);
    expect(isProviderErrorKind(err, kind)).toBe(true);
    for (const other of PROVIDER_ERROR_KINDS.filter((k) => k !== kind))
      expect(isProviderErrorKind(err, other)).toBe(false);
  });

  it("carries optional retryAfterMs and cause", () => {
    const cause = new Error("inner");
    const err = new ProviderError("rate_limited", "slow down", { retryAfterMs: 1500, cause });
    expect(err.retryAfterMs).toBe(1500);
    expect(err.cause).toBeInstanceOf(Error);
    expect((err.cause as Error).message).toBe("inner");
    expect(new ProviderError("transient", "x").retryAfterMs).toBeUndefined();
  });

  it("stores a redacted copy of the cause, never the original (review: cause bypassed redaction)", () => {
    const secret = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
    const cause = Object.assign(
      new Error(`Command failed: gh api -H "Authorization: Bearer ${secret}"`),
      {
        cmd: `gh api --token=${secret}`,
        stderr: `token=${secret}`,
        code: 1,
      },
    );
    cause.stack = `Error: leaked ${secret}\n    at somewhere`;
    const err = new ProviderError("unavailable", "gh failed", { cause });
    expect(err.cause).not.toBe(cause);
    expect(JSON.stringify(err, Object.getOwnPropertyNames(err))).not.toContain(secret);
    expect(
      JSON.stringify(err.cause, Object.getOwnPropertyNames(err.cause as object)),
    ).not.toContain(secret);
    expect(inspect(err, { depth: 10 })).not.toContain(secret);
    expect(err.cause).toHaveProperty("code", "1");
  });

  it("a plain Error is not a ProviderError", () => {
    expect(isProviderError(new Error("x"))).toBe(false);
    expect(isProviderErrorKind("x", "transient")).toBe(false);
  });

  it("retries only transient and rate_limited", () => {
    const retry = PROVIDER_ERROR_KINDS.filter((k) => isRetryable(new ProviderError(k, "x")));
    expect(retry.sort()).toEqual(["rate_limited", "transient"]);
  });

  it("never includes text matching the redaction patterns", () => {
    const secret = `ghp_${"a1B2c3D4e5".repeat(3)}`;
    const err = new ProviderError("unauthorized", `bad token ${secret} and password=hunter22`);
    expect(err.message).not.toContain(secret);
    expect(err.message).not.toContain("hunter22");
  });
});
