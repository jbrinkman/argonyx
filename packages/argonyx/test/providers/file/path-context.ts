import type { ProviderContext, ResolveResult } from "../../../src/providers/registry.js";
import { FakeGit } from "../../support/fake-git.js";
import { fakeLogger } from "../../support/providers/file-support.js";

/** A provider context with a logger, an exec that does nothing, and `FakeGit` unless given. */
export function providerContext(
  overrides: Pick<ProviderContext, "projectId" | "repoPath" | "dataDir"> & Partial<ProviderContext>,
): ProviderContext {
  return {
    logger: fakeLogger().logger,
    exec: async () => ({ stdout: "", stderr: "", code: 0 }),
    git: new FakeGit(),
    ...overrides,
  };
}

/** Unwraps a resolve result, throwing with the config errors if it failed. */
export function must<T>(result: ResolveResult<T>): T {
  if (!result.ok) throw new Error(result.errors.join("; "));
  return result.value;
}
