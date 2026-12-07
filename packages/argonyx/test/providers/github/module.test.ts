import Value from "typebox/value";
import { afterEach, describe, expect, it } from "vitest";
import { githubConfigSchema, githubModule } from "../../../src/providers/github/module.js";
import {
  clearProviders,
  type ProviderContext,
  registerProvider,
  resolveIssueSource,
} from "../../../src/providers/registry.js";
import { FakeGit } from "../../support/fake-git.js";
import { fakeLogger } from "../../support/providers/file-support.js";

const ok = (config: unknown) => Value.Check(githubConfigSchema, config);

describe("github config: owner and repo names (review comment)", () => {
  it.each(["-x", ".", ".."])("rejects %s as an owner and as a repo", (name) => {
    expect(ok({ owner: name, repo: "r" })).toBe(false);
    expect(ok({ owner: "o", repo: name })).toBe(false);
  });

  it.each([".github", "my-org", "a_b.c", "Repo1"])("accepts %s", (name) => {
    expect(ok({ owner: name, repo: name })).toBe(true);
  });
});

const ctx = (): ProviderContext => ({
  projectId: "p",
  repoPath: "r",
  dataDir: "d",
  logger: fakeLogger().logger,
  exec: async () => ({ code: 0, stdout: "", stderr: "" }),
  git: new FakeGit(),
});

function resolveWith(labels: Record<string, string>) {
  clearProviders();
  registerProvider(githubModule);
  return resolveIssueSource("github", ctx(), { owner: "o", repo: "r", labels });
}

afterEach(() => clearProviders());

describe("github config: marker labels (review comment)", () => {
  it("rejects a label containing a comma and accepts an ordinary one", () => {
    expect(ok({ owner: "o", repo: "r", labels: { done: "a,b" } })).toBe(false);
    expect(ok({ owner: "o", repo: "r", labels: { done: "shipped:done" } })).toBe(true);
  });

  it("reports a clash with a default label as a typed error, not a throw", () => {
    const result = resolveWith({ done: "argonyx" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join("\n")).toMatch(/done.*trigger|trigger.*done/);
  });

  it("treats label names as case-insensitive when checking for clashes", () => {
    const result = resolveWith({ done: "Argonyx" });
    expect(result.ok).toBe(false);
  });

  it("resolves when no two markers share a label", () => {
    expect(resolveWith({ done: "shipped" }).ok).toBe(true);
  });
});
