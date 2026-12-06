import Value from "typebox/value";
import { describe, expect, it } from "vitest";
import { githubConfigSchema } from "../../../src/providers/github/module.js";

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
