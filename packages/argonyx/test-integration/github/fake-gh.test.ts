import { afterEach, describe, expect, it } from "vitest";
import { isProviderErrorKind, type ProviderErrorKind } from "../../src/providers/errors.js";
import { GithubIssueSource } from "../../src/providers/github/source.js";
import { fakeLogger } from "../../test/support/providers/file-support.js";
import { createFakeGh, type FakeGh } from "../support/github-fixture.js";

let fake: FakeGh | undefined;
afterEach(async () => {
  await fake?.teardown();
  fake = undefined;
});

async function setup(overrides = {}) {
  fake = await createFakeGh(overrides);
  const source = new GithubIssueSource({
    exec: fake.exec,
    logger: fakeLogger().logger,
    owner: "o",
    repo: "r",
  });
  return { fake, source };
}

describe("fake gh", () => {
  it("exits with a clear error for a command it does not support", async () => {
    const { fake } = await setup();
    const result = await fake.exec("gh", ["release", "list"]);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("unsupported command: release list");
  });

  it("exits with a clear error for an unsupported GraphQL operation", async () => {
    const { fake } = await setup();
    const result = await fake.exec("gh", [
      "api",
      "graphql",
      "-f",
      "query=query Nope { a }",
      "-f",
      "owner=o",
      "-f",
      "repo=r",
    ]);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("unsupported GraphQL operation Nope");
  });

  const kinds: ProviderErrorKind[] = [
    "transient",
    "rate_limited",
    "unauthorized",
    "unavailable",
    "not_found",
  ];
  for (const kind of kinds) {
    it(`FAKE_GH_FAIL injects ${kind} for a given number of calls, then recovers`, async () => {
      const { fake, source } = await setup();
      fake.failNext(kind, 2);
      const calls = [() => source.getIssue("1"), () => source.getIssueStates(["1"])];
      for (const call of calls) {
        expect(isProviderErrorKind(await call().catch((e: unknown) => e), kind)).toBe(true);
      }
      expect(await source.getIssue("1")).toBeNull();
    });
  }

  it("rate-limit injection carries a retry delay", async () => {
    const { fake, source } = await setup();
    fake.failNext("rate_limited");
    const error = (await source.getIssue("1").catch((e: unknown) => e)) as {
      retryAfterMs?: number;
    };
    expect(error.retryAfterMs).toBe(30_000);
  });
});

describe("github provider against the fake gh", () => {
  it("lists beyond one page by following pagination for the set that overflows", async () => {
    const { fake, source } = await setup({ pageSize: 2 });
    const state = await fake.readState();
    const at = new Date().toISOString();
    state.labels.argonyx = { color: "", description: "" };
    for (let n = 1; n <= 5; n++) {
      state.issues[String(n)] = {
        number: n,
        title: `T${n}`,
        body: "",
        state: "OPEN",
        createdAt: at,
        updatedAt: new Date(Date.parse(at) + n).toISOString(),
        labels: ["argonyx"],
        comments: [],
        timeline: [],
      };
    }
    state.nextNumber = 6;
    await fake.writeState(state);
    const keys = (await source.listAdmittable()).map((i) => i.key);
    expect(keys).toEqual(["1", "2", "3", "4", "5"]);
  });

  it("reads every comment of an issue with more than one page", async () => {
    const { fake, source } = await setup({ pageSize: 3 });
    const key = String((await source.createIssue({ title: "T", body: "b" })).key);
    for (let i = 0; i < 7; i++) await source.postComment(key, `c${i}`);
    const issue = await source.getIssue(key);
    // Every comment Argonyx posts opens with "[AI] ".
    expect(issue?.comments.map((c) => c.body)).toEqual([
      "[AI] c0",
      "[AI] c1",
      "[AI] c2",
      "[AI] c3",
      "[AI] c4",
      "[AI] c5",
      "[AI] c6",
    ]);
    expect(await fake.readState()).toBeDefined();
  });

  it("creates the marker labels lazily and a later setMarker succeeds on a repo with no labels", async () => {
    const { fake, source } = await setup();
    const { key } = await source.createIssue({ title: "T", body: "b" });
    expect(Object.keys((await fake.readState()).labels)).toEqual([]);
    await source.setMarker(key, "running");
    const state = await fake.readState();
    expect(Object.keys(state.labels).sort()).toEqual([
      "argonyx",
      "argonyx:done",
      "argonyx:failed",
      "argonyx:needs-human",
      "argonyx:running",
    ]);
    expect(state.issues[key]?.labels).toEqual(["argonyx:running"]);
  });

  it("recovers when a person deleted a marker label after the first ensure", async () => {
    const { fake, source } = await setup();
    const { key } = await source.createIssue({ title: "T", body: "b" });
    await source.setMarker(key, "running");
    const state = await fake.readState();
    delete state.labels["argonyx:failed"];
    await fake.writeState(state);
    await source.setMarker(key, "failed");
    expect((await source.getIssue(key))?.markers.has("failed")).toBe(true);
  });

  it("clearMarker of a label that no longer exists in the repository succeeds", async () => {
    const { source } = await setup();
    const { key } = await source.createIssue({ title: "T", body: "b" });
    await expect(source.clearMarker(key, "done")).resolves.toBeUndefined();
  });

  it("preflight is not ok when the account can only read", async () => {
    const { source } = await setup({ viewerPermission: "READ" });
    expect((await source.preflight()).ok).toBe(false);
  });
});
