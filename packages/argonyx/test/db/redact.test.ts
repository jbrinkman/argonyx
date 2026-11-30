import { describe, expect, it } from "vitest";
import { sha256 } from "../../src/db/hash.js";
import {
  addSecretValue,
  createRedactor,
  redact,
  redactDeep,
  resetSharedRedactor,
} from "../../src/db/redact.js";
import { tempStore } from "./helpers.js";

describe("redact", () => {
  const cases: Array<[string, string, string]> = [
    ["GitHub token", "tok ghp_abcdefghijklmnopqrstuvwxyz0123456789 end", "tok [REDACTED] end"],
    ["fine-grained PAT", "github_pat_11ABCDEFG0123456789_abcdefghijklmnop", "[REDACTED]"],
    ["sk key", "key sk-proj-abcdefghijklmnopqrstu", "key [REDACTED]"],
    ["AWS key id", "id AKIAIOSFODNN7EXAMPLE.", "id [REDACTED]."],
    ["Bearer", "curl -H x Bearer abc.def-123", "curl -H x Bearer [REDACTED]"],
    [
      "Authorization",
      "Authorization: Basic dXNlcjpwYXNz\nHost: x",
      "Authorization: [REDACTED]\nHost: x",
    ],
    [
      "private key",
      "a\n-----BEGIN RSA PRIVATE KEY-----\nMIIB\nxyz\n-----END RSA PRIVATE KEY-----\nb",
      "a\n[REDACTED]\nb",
    ],
    [
      "key=value",
      "API_KEY=hunter2 and db_password='pa ss' ok",
      "API_KEY=[REDACTED] and db_password=[REDACTED] ok",
    ],
    ["token=", "?token=abc123&x=1", "?token=[REDACTED]&x=1"],
    [
      "YAML password",
      "db:\n  password: hunter2\n  host: x",
      "db:\n  password: [REDACTED]\n  host: x",
    ],
    ["quoted YAML secret", "client_secret: 'pa ss'\nn: 1", "client_secret: [REDACTED]\nn: 1"],
    ["x-api-key header", "x-api-key: abc123def456", "x-api-key: [REDACTED]"],
    [
      "JSON Authorization",
      '{"Authorization": "Basic dXNlcjpwYXNz", "n": 1}',
      '{"Authorization": "[REDACTED]", "n": 1}',
    ],
    ["Slack token", "tok xoxb-1234567890-abcdefghij end", "tok [REDACTED] end"],
    [
      "JWT",
      "jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r end",
      "jwt [REDACTED] end",
    ],
    ["JSON key", '{"client_secret": "s3cr3t", "n": 1}', '{"client_secret": "[REDACTED]", "n": 1}'],
  ];
  it.each(cases)("masks %s", (_n, input, expected) => {
    expect(redact(input)).toBe(expected);
  });

  it("leaves ordinary text unchanged", () => {
    const text = "The token budget is 5000 tokens; input_tokens=12. Use a secret-free design.";
    expect(redact(text)).toBe(text);
    expect(redact("Authorization is discussed here")).toBe("Authorization is discussed here");
  });

  it.each([
    ["a long dashed run", "a-".repeat(50_000)],
    ["a long dotted run", "a.".repeat(50_000)],
    ["a long unclosed JSON-like line", `"${"token ".repeat(15_000)}`],
  ])("redacts %s quickly", (_n, input) => {
    const start = performance.now();
    redact(input);
    expect(performance.now() - start).toBeLessThan(500);
  });

  it("masks registered secret values wherever they appear", () => {
    const r = createRedactor();
    r.addSecretValue("zebra-corn-42");
    r.addSecretValue("ab"); // too short to register
    expect(r.redact("x zebra-corn-42 y zebra-corn-42; ab")).toBe("x [REDACTED] y [REDACTED]; ab");
  });

  it("forgets registered secrets when the shared redactor is reset", () => {
    addSecretValue("zebra-corn-42");
    expect(redact("x zebra-corn-42")).toBe("x [REDACTED]");
    resetSharedRedactor();
    expect(redact("x zebra-corn-42")).toBe("x zebra-corn-42");
  });

  it("redacts nested strings and keeps JSON valid", () => {
    const out = redactDeep({ a: ["Authorization: Bearer abc"], n: 1, b: { c: "ok" } });
    expect(JSON.parse(JSON.stringify(out))).toEqual({
      a: ["Authorization: [REDACTED]"],
      n: 1,
      b: { c: "ok" },
    });
  });

  it("hashes stored payloads over the redacted text", () => {
    const { store } = tempStore();
    const hash = store.putPayload("password=hunter2 here", "t");
    const body = store.getPayload(hash);
    expect(body).toBe("password=[REDACTED] here");
    expect(sha256(body ?? "")).toBe(hash);
  });
});
