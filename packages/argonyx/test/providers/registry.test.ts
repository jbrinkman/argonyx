import Type from "typebox";
import { afterEach, describe, expect, it } from "vitest";
import {
  clearProviders,
  type ProviderContext,
  registerProvider,
  resolveCodeHost,
  resolveIssueSource,
} from "../../src/providers/registry.js";
import type { CodeHost, IssueSource } from "../../src/providers/types.js";
import { silentLogger } from "../support/core-deps.js";
import { FakeGit } from "../support/fake-git.js";

const ctx: ProviderContext = {
  projectId: "p1",
  repoPath: "/repo",
  dataDir: "/data",
  logger: silentLogger(),
  exec: async () => ({ stdout: "", stderr: "", code: 0 }),
  git: new FakeGit(),
};

const fakeSource = { kind: "fake" } as unknown as IssueSource;
const fakeHost = { kind: "fake" } as unknown as CodeHost;

function register(parts: { source?: boolean; host?: boolean } = { source: true, host: true }) {
  registerProvider({
    kind: "fake",
    configSchema: Type.Object(
      { dir: Type.String(), retries: Type.Integer() },
      { additionalProperties: false },
    ),
    ...(parts.source ? { createIssueSource: () => fakeSource } : {}),
    ...(parts.host ? { createCodeHost: () => fakeHost } : {}),
  });
}

afterEach(() => clearProviders());

describe("provider registry (spec 05 R4)", () => {
  it("returns a module's instances for a valid block", () => {
    register();
    expect(resolveIssueSource("fake", ctx, { dir: "x", retries: 1 })).toEqual({
      ok: true,
      value: fakeSource,
    });
    expect(resolveCodeHost("fake", ctx, { dir: "x", retries: 1 })).toEqual({
      ok: true,
      value: fakeHost,
    });
  });

  it("passes the context and validated config to the factory", () => {
    let seen: unknown[] = [];
    registerProvider({
      kind: "spy",
      configSchema: Type.Object({ a: Type.String() }),
      createIssueSource: (c, cfg) => {
        seen = [c, cfg];
        return fakeSource;
      },
    });
    resolveIssueSource("spy", ctx, { a: "1" });
    expect(seen).toEqual([ctx, { a: "1" }]);
  });

  it("returns an error value for an unknown kind and never throws", () => {
    const r = resolveIssueSource("nope", ctx, {});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[0]).toContain("nope");
  });

  it("lists every schema problem for an invalid config", () => {
    register();
    const r = resolveIssueSource("fake", ctx, { retries: "many", extra: true });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      const text = r.errors.join("\n");
      expect(text).toContain("dir");
      expect(text).toContain("retries");
      expect(text).toContain("extra");
      expect(r.errors.length).toBeGreaterThanOrEqual(3);
    }
  });

  it("returns an error value when the module lacks the requested role", () => {
    register({ source: true });
    const r = resolveCodeHost("fake", ctx, { dir: "x", retries: 1 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[0]).toContain("code host");
  });

  it("rejects duplicate registration and can be cleared", () => {
    register();
    expect(() => register()).toThrow(/already registered/);
    clearProviders();
    expect(() => register()).not.toThrow();
  });
});
