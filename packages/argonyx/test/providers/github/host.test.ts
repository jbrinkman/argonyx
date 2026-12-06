import { describe, expect, it } from "vitest";
import { isProviderErrorKind } from "../../../src/providers/errors.js";
import { GithubCodeHost } from "../../../src/providers/github/host.js";
import type { ExecFn, ExecOptions, ExecResult } from "../../../src/providers/registry.js";
import { fakeLogger } from "../../support/providers/file-support.js";

interface Call {
  args: readonly string[];
  opts: ExecOptions | undefined;
}

function makeHost(handler: (call: Call, n: number) => ExecResult) {
  const calls: Call[] = [];
  const exec: ExecFn = async (_file, args, opts) => {
    const call = { args, opts };
    calls.push(call);
    return handler(call, calls.length);
  };
  return {
    host: new GithubCodeHost({ exec, logger: fakeLogger().logger, owner: "o", repo: "r" }),
    calls,
  };
}

const ok = (stdout = ""): ExecResult => ({ stdout, stderr: "", code: 0 });
const pr = (number: number, state: string, branch = "feat/x") => ({
  number,
  url: `https://github.com/o/r/pull/${number}`,
  state,
  headRefName: branch,
});

describe("GithubCodeHost", () => {
  it("requires a push and has the github kind", () => {
    const { host } = makeHost(() => ok());
    expect(host.requiresPush).toBe(true);
    expect(host.kind).toBe("github");
  });

  it("closingReference returns Closes # followed by the key", () => {
    const { host } = makeHost(() => ok());
    expect(host.closingReference("26")).toBe("Closes #26");
  });

  it("defaultBranch reads the default branch name", async () => {
    const { host, calls } = makeHost(() => ok("main\n"));
    expect(await host.defaultBranch()).toBe("main");
    expect(calls[0]?.args).toEqual([
      "repo",
      "view",
      "o/r",
      "--json",
      "defaultBranchRef",
      "--jq",
      ".defaultBranchRef.name",
    ]);
  });

  it("defaultBranch throws unavailable when the repository has no default branch", async () => {
    const { host } = makeHost(() => ok("\n"));
    expect(
      isProviderErrorKind(await host.defaultBranch().catch((e: unknown) => e), "unavailable"),
    ).toBe(true);
  });

  for (const [ghState, state] of [
    ["OPEN", "open"],
    ["MERGED", "merged"],
    ["CLOSED", "closed"],
  ] as const) {
    it(`findPullRequest maps ${ghState} to ${state}`, async () => {
      const { host, calls } = makeHost(() => ok(JSON.stringify([pr(7, ghState)])));
      expect(await host.findPullRequest("feat/x")).toEqual({
        id: "7",
        url: "https://github.com/o/r/pull/7",
        branch: "feat/x",
        state,
      });
      expect(calls[0]?.args).toEqual([
        "pr",
        "list",
        "--repo",
        "o/r",
        "--head",
        "feat/x",
        "--state",
        "all",
        "--json",
        "number,url,state,headRefName",
        "--limit",
        "1",
      ]);
    });
  }

  it("findPullRequest returns null when none exists", async () => {
    const { host } = makeHost(() => ok("[]"));
    expect(await host.findPullRequest("feat/x")).toBeNull();
  });

  it("openPullRequest throws invalid when an open PR already exists, and creates nothing", async () => {
    const { host, calls } = makeHost(() => ok(JSON.stringify([pr(7, "OPEN")])));
    const error = await host
      .openPullRequest({ branch: "feat/x", base: "main", title: "t", body: "b" })
      .catch((e: unknown) => e);
    expect(isProviderErrorKind(error, "invalid")).toBe(true);
    expect(calls.every((c) => c.args[1] !== "create")).toBe(true);
  });

  it("openPullRequest creates the PR with the body on stdin and returns the found PR", async () => {
    const BODY = "PR-BODY-NOT-FOR-ARGV";
    const { host, calls } = makeHost((c, n) => {
      if (c.args[1] === "create") return ok("https://github.com/o/r/pull/8\n");
      return ok(n === 1 ? "[]" : JSON.stringify([pr(8, "OPEN")]));
    });
    const result = await host.openPullRequest({
      branch: "feat/x",
      base: "main",
      title: "Add x",
      body: BODY,
    });
    expect(result).toEqual({
      id: "8",
      url: "https://github.com/o/r/pull/8",
      branch: "feat/x",
      state: "open",
    });
    const create = calls.find((c) => c.args[1] === "create");
    expect(create?.args).toEqual([
      "pr",
      "create",
      "--repo",
      "o/r",
      "--head",
      "feat/x",
      "--base",
      "main",
      "--title",
      "Add x",
      "--body-file",
      "-",
    ]);
    expect(create?.opts?.input).toBe(BODY);
    for (const c of calls) expect(c.args.join(" ")).not.toContain(BODY);
  });

  it("openPullRequest falls back to the printed URL when the new PR is not listed yet", async () => {
    const { host } = makeHost((c) =>
      c.args[1] === "create" ? ok("https://github.com/o/r/pull/9\n") : ok("[]"),
    );
    const result = await host.openPullRequest({
      branch: "feat/x",
      base: "main",
      title: "t",
      body: "b",
    });
    expect(result).toEqual({
      id: "9",
      url: "https://github.com/o/r/pull/9",
      branch: "feat/x",
      state: "open",
    });
  });

  it("preflight reuses the repository permission check", async () => {
    const view = (permission: string) =>
      ok(
        JSON.stringify({
          name: "r",
          defaultBranchRef: { name: "main" },
          viewerPermission: permission,
        }),
      );
    expect((await makeHost(() => view("WRITE")).host.preflight()).ok).toBe(true);
    const denied = await makeHost(() => view("READ")).host.preflight();
    expect(denied.ok).toBe(false);
    expect(denied.reason).toContain("o/r");
  });

  it("classifies a failed call", async () => {
    const { host } = makeHost(() => ({ stdout: "", stderr: "gh: Not Found (HTTP 404)", code: 1 }));
    expect(
      isProviderErrorKind(await host.findPullRequest("b").catch((e: unknown) => e), "unavailable"),
    ).toBe(true);
  });
});
