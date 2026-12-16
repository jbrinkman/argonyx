import { describe, expect, it } from "vitest";
import { isProviderErrorKind } from "../../../src/providers/errors.js";
import { GithubIssueSource } from "../../../src/providers/github/source.js";
import type { ExecFn, ExecOptions, ExecResult } from "../../../src/providers/registry.js";
import { fakeLogger } from "../../support/providers/file-support.js";

interface Call {
  args: readonly string[];
  opts: ExecOptions | undefined;
}

const SECRET_BODY = "BODY-TEXT-THAT-MUST-STAY-OFF-THE-COMMAND-LINE";

function makeSource(handler: (call: Call, n: number) => ExecResult, labels?: object) {
  const calls: Call[] = [];
  const exec: ExecFn = async (_file, args, opts) => {
    const call = { args, opts };
    calls.push(call);
    return handler(call, calls.length);
  };
  const source = new GithubIssueSource({
    exec,
    logger: fakeLogger().logger,
    owner: "o",
    repo: "r",
    ...(labels ? { labels } : {}),
  });
  return { source, calls };
}

const ok = (stdout = ""): ExecResult => ({ stdout, stderr: "", code: 0 });
const fail = (stderr: string): ExecResult => ({ stdout: "", stderr, code: 1 });
const sub = (c: Call) => c.args.slice(0, 2).join(" ");

describe("GithubIssueSource.preflight", () => {
  const view = (permission: string) =>
    ok(
      JSON.stringify({
        name: "r",
        defaultBranchRef: { name: "main" },
        viewerPermission: permission,
      }),
    );

  for (const permission of ["WRITE", "MAINTAIN", "ADMIN"]) {
    it(`is ok for ${permission}`, async () => {
      const { source, calls } = makeSource(() => view(permission));
      expect((await source.preflight()).ok).toBe(true);
      expect(calls[0]?.args).toEqual([
        "repo",
        "view",
        "o/r",
        "--json",
        "name,defaultBranchRef,viewerPermission",
      ]);
    });
  }

  for (const permission of ["READ", "TRIAGE"]) {
    it(`is not ok for ${permission}, with a reason`, async () => {
      const { source } = makeSource(() => view(permission));
      const result = await source.preflight();
      expect(result.ok).toBe(false);
      expect(result.reason).toBe("the active gh account cannot write to o/r");
    });
  }

  it("returns ok false with a secret-free reason instead of throwing for an unreachable repo", async () => {
    const token = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
    const { source } = makeSource(() =>
      fail(`GraphQL: Could not resolve to a Repository with the name 'o/r'. token ${token}`),
    );
    const result = await source.preflight();
    expect(result.ok).toBe(false);
    expect(result.reason?.length ?? 0).toBeGreaterThan(0);
    expect(result.reason).not.toContain(token);
  });

  it("returns ok false when gh is missing", async () => {
    const exec: ExecFn = async () => {
      throw Object.assign(new Error("spawn gh ENOENT"), { code: "ENOENT" });
    };
    const source = new GithubIssueSource({
      exec,
      logger: fakeLogger().logger,
      owner: "o",
      repo: "r",
    });
    const result = await source.preflight();
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("gh is not installed");
  });
});

describe("GithubIssueSource markers and labels", () => {
  it("setMarker ensures every marker label once per instance, then adds the label", async () => {
    const { source, calls } = makeSource(() => ok());
    await source.setMarker("5", "running");
    await source.setMarker("5", "failed");
    const creates = calls.filter((c) => sub(c) === "label create");
    expect(creates).toHaveLength(5);
    expect(creates.map((c) => c.args[2]).sort()).toEqual([
      "argonyx",
      "argonyx:done",
      "argonyx:failed",
      "argonyx:needs-human",
      "argonyx:running",
    ]);
    for (const c of creates) {
      expect(c.args).toContain("--force");
      expect(c.args).toContain("--color");
      expect(c.args[c.args.indexOf("--description") + 1]).toMatch(/Argonyx/);
    }
    const edits = calls.filter((c) => sub(c) === "issue edit");
    expect(edits.map((c) => c.args.join(" "))).toEqual([
      "issue edit 5 --repo o/r --add-label argonyx:running",
      "issue edit 5 --repo o/r --add-label argonyx:failed",
    ]);
  });

  it("uses configured label names", async () => {
    const { source, calls } = makeSource(() => ok(), { trigger: "go", done: "shipped" });
    await source.setMarker("5", "trigger");
    const names = calls.filter((c) => sub(c) === "label create").map((c) => c.args[2]);
    expect(names).toContain("go");
    expect(names).toContain("shipped");
    expect(names).not.toContain("argonyx");
    expect(calls.at(-1)?.args).toContain("go");
  });

  it("retries once after ensuring when a write reports a missing label", async () => {
    let edits = 0;
    const { source, calls } = makeSource((c) => {
      if (sub(c) !== "issue edit") return ok();
      edits++;
      return edits === 1 ? fail("could not add label: 'argonyx:running' not found") : ok();
    });
    await source.setMarker("5", "running");
    expect(edits).toBe(2);
    expect(calls.filter((c) => sub(c) === "label create")).toHaveLength(10);
  });

  it("does not retry a second time", async () => {
    const { source, calls } = makeSource((c) =>
      sub(c) === "issue edit" ? fail("could not add label: 'argonyx:running' not found") : ok(),
    );
    const error = await source.setMarker("5", "running").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(calls.filter((c) => sub(c) === "issue edit")).toHaveLength(2);
  });

  it("ensures again on the next write after an ensure failed", async () => {
    let creates = 0;
    const { source } = makeSource((c) => {
      if (sub(c) === "label create") {
        creates++;
        if (creates === 1) return fail("gh: Bad Gateway (HTTP 502)");
      }
      return ok();
    });
    expect(
      isProviderErrorKind(
        await source.setMarker("5", "running").catch((e: unknown) => e),
        "transient",
      ),
    ).toBe(true);
    await source.setMarker("5", "running");
    expect(creates).toBe(6);
  });

  it("clearMarker removes the label without ensuring labels", async () => {
    const { source, calls } = makeSource(() => ok());
    await source.clearMarker("5", "failed");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.args.join(" ")).toBe("issue edit 5 --repo o/r --remove-label argonyx:failed");
  });

  it("clearMarker of an absent label succeeds", async () => {
    const { source } = makeSource(() => fail("could not remove label: 'argonyx:done' not found"));
    await expect(source.clearMarker("5", "done")).resolves.toBeUndefined();
  });

  it("clearMarker still throws not_found for a missing issue", async () => {
    const { source } = makeSource(() =>
      fail("GraphQL: Could not resolve to an Issue with the number of 9."),
    );
    expect(
      isProviderErrorKind(
        await source.clearMarker("9", "done").catch((e: unknown) => e),
        "not_found",
      ),
    ).toBe(true);
  });

  it("throws not_found for a non-numeric key without calling gh", async () => {
    const { source, calls } = makeSource(() => ok());
    for (const op of [
      () => source.setMarker("nope", "running"),
      () => source.clearMarker("nope", "running"),
      () => source.postComment("nope", "x"),
      () => source.updateBody("nope", "x"),
      () => source.findComment("nope", "x"),
      () => source.markerEvents("nope", new Date(0).toISOString()),
    ]) {
      expect(isProviderErrorKind(await op().catch((e: unknown) => e), "not_found")).toBe(true);
    }
    expect(calls).toHaveLength(0);
  });
});

describe("GithubIssueSource bodies and comments", () => {
  it("postComment sends the body on stdin, never in an argument, and maps the response", async () => {
    const { source, calls } = makeSource(() =>
      ok(
        JSON.stringify({
          id: 77,
          body: SECRET_BODY,
          created_at: "2026-12-01T00:00:00Z",
          user: { login: "argonyx-bot" },
        }),
      ),
    );
    const comment = await source.postComment("5", SECRET_BODY);
    expect(comment).toEqual({
      id: "77",
      body: SECRET_BODY,
      createdAt: "2026-12-01T00:00:00Z",
      author: "argonyx-bot",
    });
    expect(calls[0]?.args).toEqual([
      "api",
      "repos/o/r/issues/5/comments",
      "-X",
      "POST",
      "-F",
      "body=@-",
    ]);
    expect(calls[0]?.opts?.input).toBe(`[AI] ${SECRET_BODY}`);
  });

  it("findComment returns the first comment whose body contains the text", async () => {
    const line = (id: number, body: string) =>
      JSON.stringify({ id, body, created_at: "2026-12-01T00:00:00Z", user: { login: "a" } });
    const { source, calls } = makeSource(() =>
      ok([line(1, "nothing"), line(2, "has marker-xyz one"), line(3, "marker-xyz two")].join("\n")),
    );
    expect((await source.findComment("5", "marker-xyz"))?.id).toBe("2");
    expect(calls[0]?.args).toContain("--paginate");
    expect(calls[0]?.args).toContain("repos/o/r/issues/5/comments");
  });

  it("findComment asks for 100 comments per page and stays a GET (review comment)", async () => {
    const { source, calls } = makeSource(() => ok(""));
    await source.findComment("5", "x");
    const args = calls[0]?.args ?? [];
    expect(args).toContain("per_page=100");
    // `gh api` turns any field into a POST unless the method is forced back to GET.
    const method = args.indexOf("-X");
    expect(args[method + 1]).toBe("GET");
    expect(args).not.toContain("POST");
  });

  it("findComment returns null when absent", async () => {
    const { source } = makeSource(() => ok(""));
    expect(await source.findComment("5", "x")).toBeNull();
  });

  it("createIssue sends the body on stdin and the title as a raw string, and returns the key", async () => {
    const { source, calls } = makeSource(() => ok(JSON.stringify({ number: 42 })));
    const result = await source.createIssue({
      title: "@/etc/passwd",
      body: SECRET_BODY,
      labels: ["epic:mvp", "extra"],
    });
    expect(result).toEqual({ key: "42" });
    const args = calls[0]?.args ?? [];
    expect(args.slice(0, 4)).toEqual(["api", "repos/o/r/issues", "-X", "POST"]);
    expect(args).toContain("-f");
    expect(args).toContain("title=@/etc/passwd");
    expect(args).not.toContain("title=@-");
    expect(args).toContain("body=@-");
    expect(args).toContain("labels[]=epic:mvp");
    expect(args).toContain("labels[]=extra");
    expect(args.join(" ")).not.toContain(SECRET_BODY);
    expect(calls[0]?.opts?.input).toBe(SECRET_BODY);
  });

  const issueResponse = (body: string) =>
    ok(
      JSON.stringify({
        data: {
          repository: {
            issue: {
              number: 5,
              title: "T",
              body,
              state: "OPEN",
              createdAt: "2026-12-01T00:00:00Z",
              updatedAt: "2026-12-01T00:00:00Z",
              labels: { nodes: [] },
              comments: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
              timelineItems: { nodes: [] },
            },
          },
        },
      }),
    );

  it("updateBody sends the new body on stdin", async () => {
    const { source, calls } = makeSource((c) =>
      sub(c) === "api graphql" ? issueResponse("old") : ok(),
    );
    await source.updateBody("5", SECRET_BODY);
    const edit = calls.find((c) => sub(c) === "issue edit");
    expect(edit?.args).toEqual(["issue", "edit", "5", "--repo", "o/r", "--body-file", "-"]);
    expect(edit?.opts?.input).toBe(SECRET_BODY);
    for (const c of calls) expect(c.args.join(" ")).not.toContain(SECRET_BODY);
  });

  it("updateBody skips the write when the body is unchanged", async () => {
    const { source, calls } = makeSource(() => issueResponse("same"));
    await source.updateBody("5", "same");
    expect(calls.some((c) => sub(c) === "issue edit")).toBe(false);
  });

  it("updateBody throws not_found when the issue does not exist", async () => {
    const { source } = makeSource(() => ({
      stdout: JSON.stringify({
        data: { repository: { issue: null } },
        errors: [
          { type: "NOT_FOUND", message: "Could not resolve to an Issue with the number of 9." },
        ],
      }),
      stderr: "",
      code: 1,
    }));
    expect(
      isProviderErrorKind(await source.updateBody("9", "x").catch((e: unknown) => e), "not_found"),
    ).toBe(true);
  });

  it("never puts a body on any command line", async () => {
    const { source, calls } = makeSource((c) =>
      sub(c) === "api graphql" ? issueResponse("old") : ok(JSON.stringify({ id: 1, number: 1 })),
    );
    await source.postComment("5", SECRET_BODY);
    await source.createIssue({ title: "t", body: SECRET_BODY });
    await source.updateBody("5", SECRET_BODY);
    for (const c of calls) expect(c.args.join(" ")).not.toContain(SECRET_BODY);
  });
});
