import { describe, expect, it } from "vitest";
import { isProviderErrorKind, type ProviderErrorKind } from "../../../src/providers/errors.js";
import type { CodeHost } from "../../../src/providers/types.js";

/** Handed to {@link runCodeHostContract}. The suite imports no concrete provider. */
export interface CodeHostFixture {
  host: CodeHost;
  human: {
    /** Creates a branch with one commit, as a person would before a PR is opened. */
    makeBranchWithCommit(name: string): Promise<void>;
  };
  /** Makes the next operation fail with that kind. */
  failNext(kind: ProviderErrorKind): void;
  teardown(): Promise<void>;
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  return undefined;
}

export interface ContractCase {
  name: string;
  run(fx: CodeHostFixture): Promise<void>;
}

/**
 * The contract cases as data, so the self-test can run a single case against a deliberately
 * broken fixture and assert that it fails.
 */
export function codeHostCases(): ContractCase[] {
  const list: ContractCase[] = [];
  const add = (name: string, run: ContractCase["run"]) => list.push({ name, run });
  add("preflight returns ok for a healthy fixture", async (fx) => {
    const host = fx.host;
    expect((await host.preflight()).ok).toBe(true);
  });

  add("preflight returns { ok: false, reason } when the provider is unauthorized", async (fx) => {
    const host = fx.host;
    fx.failNext("unauthorized");
    const result = await host.preflight();
    expect(result.ok).toBe(false);
    expect(result.reason?.length ?? 0).toBeGreaterThan(0);
  });

  add("defaultBranch returns a non-empty name", async (fx) => {
    const host = fx.host;
    const branch = await host.defaultBranch();
    expect(typeof branch).toBe("string");
    expect(branch.length).toBeGreaterThan(0);
  });

  add("findPullRequest is null before open", async (fx) => {
    const host = fx.host;
    await fx.human.makeBranchWithCommit("argonyx/feature-a");
    expect(await host.findPullRequest("argonyx/feature-a")).toBeNull();
  });

  add(
    "openPullRequest returns a pull request whose branch matches and findPullRequest then returns it",
    async (fx) => {
      const host = fx.host;
      await fx.human.makeBranchWithCommit("argonyx/feature-b");
      const base = await host.defaultBranch();
      const pr = await host.openPullRequest({
        branch: "argonyx/feature-b",
        base,
        title: "Add b",
        body: `Body\n\n${host.closingReference("26")}`,
      });
      expect(pr.branch).toBe("argonyx/feature-b");
      expect(pr.state).toBe("open");
      expect(pr.id.length).toBeGreaterThan(0);
      expect(pr.url.length).toBeGreaterThan(0);
      const found = await host.findPullRequest("argonyx/feature-b");
      expect(found?.id).toBe(pr.id);
      expect(found?.branch).toBe("argonyx/feature-b");
    },
  );

  add("opening a second PR for the same branch throws invalid", async (fx) => {
    const host = fx.host;
    await fx.human.makeBranchWithCommit("argonyx/feature-c");
    const base = await host.defaultBranch();
    const input = { branch: "argonyx/feature-c", base, title: "c", body: "c" };
    await host.openPullRequest(input);
    expect(isProviderErrorKind(await rejection(host.openPullRequest(input)), "invalid")).toBe(true);
  });

  add("closingReference is non-empty and contains the issue key", async (fx) => {
    const host = fx.host;
    const ref = host.closingReference("26");
    expect(ref.length).toBeGreaterThan(0);
    expect(ref).toContain("26");
  });

  add("requiresPush is a boolean", async (fx) => {
    const host = fx.host;
    expect(typeof host.requiresPush).toBe("boolean");
  });

  add(
    "failNext('transient') makes an operation throw a transient ProviderError and the next call succeeds",
    async (fx) => {
      const host = fx.host;
      fx.failNext("transient");
      expect(isProviderErrorKind(await rejection(host.defaultBranch()), "transient")).toBe(true);
      expect((await host.defaultBranch()).length).toBeGreaterThan(0);
    },
  );

  return list;
}

/** Registers the shared `CodeHost` contract tests for one implementation. */
export function runCodeHostContract(name: string, setup: () => Promise<CodeHostFixture>): void {
  describe(`CodeHost contract: ${name}`, () => {
    for (const c of codeHostCases()) {
      it(c.name, async () => {
        const fx = await setup();
        try {
          await c.run(fx);
        } finally {
          await fx.teardown();
        }
      });
    }
  });
}
