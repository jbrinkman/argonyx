import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { registerBuiltinProviders } from "../../../src/providers/builtin.js";
import {
  clearProviders,
  registeredProviderKinds,
  resolveCodeHost,
  resolveIssueSource,
} from "../../../src/providers/registry.js";
import { FakeGit } from "../../support/fake-git.js";
import { fakeLogger } from "../../support/providers/file-support.js";

const ctx = {
  projectId: "p1",
  repoPath: "/repo",
  dataDir: "/data",
  logger: fakeLogger().logger,
  exec: async () => ({ stdout: "", stderr: "", code: 0 }),
  git: new FakeGit(),
};

beforeEach(() => clearProviders());
afterEach(() => clearProviders());

describe("builtin providers", () => {
  it("registers file, github, and local, and is safe to call twice", () => {
    registerBuiltinProviders();
    registerBuiltinProviders();
    expect(registeredProviderKinds()).toEqual(["file", "github", "local"]);
  });

  it("resolves the file issue source and the local code host with empty config", () => {
    registerBuiltinProviders();
    const source = resolveIssueSource("file", ctx, {});
    const host = resolveCodeHost("local", ctx, {});
    expect(source.ok && source.value.kind).toBe("file");
    expect(host.ok && host.value.kind).toBe("local");
  });

  it("rejects unknown config keys", () => {
    registerBuiltinProviders();
    expect(resolveIssueSource("file", ctx, { nope: 1 }).ok).toBe(false);
  });

  it("file provides no code host and local provides no issue source", () => {
    registerBuiltinProviders();
    expect(resolveCodeHost("file", ctx, {}).ok).toBe(false);
    expect(resolveIssueSource("local", ctx, {}).ok).toBe(false);
  });
});
