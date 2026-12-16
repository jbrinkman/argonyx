import { describe, expect, it } from "vitest";
import { isProviderErrorKind, type ProviderErrorKind } from "../../../src/providers/errors.js";
import type { IssueSource, Marker } from "../../../src/providers/types.js";

/**
 * What a person does outside Argonyx, plus failure injection. Implemented once per provider and
 * handed to {@link runIssueSourceContract}. The suite imports no concrete provider.
 */
export interface IssueSourceFixture {
  source: IssueSource;
  human: {
    createIssue(i: {
      title: string;
      body: string;
      labels?: string[];
      markers?: Marker[];
      /** The person who opened the issue, when the provider records one. */
      author?: string;
    }): Promise<string>;
    addMarker(key: string, m: Marker): Promise<void>;
    removeMarker(key: string, m: Marker): Promise<void>;
    close(key: string): Promise<void>;
    /** The commenter, when the provider records one. */
    comment(key: string, body: string, author?: string): Promise<void>;
  };
  /** Makes the next operation fail with that kind. */
  failNext(kind: ProviderErrorKind): void;
  /**
   * Makes time visibly pass: once this resolves, timestamps (`updatedAt`, marker event times)
   * of a later operation compare strictly greater than those of any earlier one. Each fixture
   * decides how (a fake clock or a real wait sized to the provider's timestamp resolution).
   */
  advanceTime(): Promise<void>;
  teardown(): Promise<void>;
}

const MISSING = "does-not-exist-9999";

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
  run(fx: IssueSourceFixture): Promise<void>;
}

/**
 * The contract cases as data, so the self-test can run a single case against a deliberately
 * broken fixture and assert that it fails.
 */
export function issueSourceCases(): ContractCase[] {
  const list: ContractCase[] = [];
  const add = (name: string, run: ContractCase["run"]) => list.push({ name, run });
  add("preflight returns ok for a healthy fixture", async (fx) => {
    const source = fx.source;
    const result = await source.preflight();
    expect(result.ok).toBe(true);
  });

  add("preflight returns { ok: false, reason } when the provider is unauthorized", async (fx) => {
    const source = fx.source;
    fx.failNext("unauthorized");
    const result = await source.preflight();
    expect(result.ok).toBe(false);
    expect(typeof result.reason).toBe("string");
    expect(result.reason?.length ?? 0).toBeGreaterThan(0);
  });

  add("listAdmittable returns an open trigger issue and an open needs-human issue", async (fx) => {
    const source = fx.source;
    const t = await fx.human.createIssue({ title: "T", body: "b", markers: ["trigger"] });
    const n = await fx.human.createIssue({ title: "N", body: "b", markers: ["needs-human"] });
    const keys = (await source.listAdmittable()).map((i) => i.key);
    expect(keys).toContain(t);
    expect(keys).toContain(n);
  });

  add("listAdmittable excludes closed issues and open issues with neither marker", async (fx) => {
    const source = fx.source;
    const closed = await fx.human.createIssue({ title: "C", body: "b", markers: ["trigger"] });
    await fx.human.close(closed);
    const closedNh = await fx.human.createIssue({
      title: "CN",
      body: "b",
      markers: ["needs-human"],
    });
    await fx.human.close(closedNh);
    const plain = await fx.human.createIssue({ title: "P", body: "b" });
    const running = await fx.human.createIssue({ title: "R", body: "b", markers: ["running"] });
    const keys = (await source.listAdmittable()).map((i) => i.key);
    expect(keys).not.toContain(closed);
    expect(keys).not.toContain(closedNh);
    expect(keys).not.toContain(plain);
    expect(keys).not.toContain(running);
  });

  add("listAdmittable summaries carry title, markers, attributes, and updatedAt", async (fx) => {
    const source = fx.source;
    const key = await fx.human.createIssue({
      title: "Summary",
      body: "b",
      labels: ["epic:mvp"],
      markers: ["trigger"],
    });
    const summary = (await source.listAdmittable()).find((i) => i.key === key);
    expect(summary?.title).toBe("Summary");
    expect(summary?.markers.has("trigger")).toBe(true);
    expect(summary?.attributes.labels).toContain("epic:mvp");
    expect(Number.isNaN(Date.parse(summary?.updatedAt ?? ""))).toBe(false);
  });

  add("getIssue returns title, body, state, markers, and attributes", async (fx) => {
    const source = fx.source;
    const key = await fx.human.createIssue({
      title: "Hello",
      body: "Body text",
      labels: ["epic:mvp"],
      markers: ["trigger"],
    });
    const issue = await source.getIssue(key);
    expect(issue).not.toBeNull();
    expect(issue?.key).toBe(key);
    expect(issue?.title).toBe("Hello");
    expect(issue?.body).toBe("Body text");
    expect(issue?.state).toBe("open");
    expect(issue?.markers.has("trigger")).toBe(true);
    expect(issue?.attributes.labels).toContain("epic:mvp");
    expect(Number.isNaN(Date.parse(issue?.createdAt ?? ""))).toBe(false);
  });

  add("getIssue returns comments in order", async (fx) => {
    const source = fx.source;
    const key = await fx.human.createIssue({ title: "C", body: "b" });
    await fx.human.comment(key, "first");
    await fx.human.comment(key, "second");
    await fx.human.comment(key, "third");
    const issue = await source.getIssue(key);
    expect(issue?.comments.map((c) => c.body)).toEqual(["first", "second", "third"]);
  });

  add("getIssue returns the author of the issue", async (fx) => {
    const key = await fx.human.createIssue({ title: "A", body: "b", author: "alice" });
    expect((await fx.source.getIssue(key))?.author).toBe("alice");
  });

  add("getIssue leaves the author unset when none is known", async (fx) => {
    const key = await fx.human.createIssue({ title: "U", body: "b" });
    expect((await fx.source.getIssue(key))?.author).toBeUndefined();
  });

  add("getIssue reports closed state", async (fx) => {
    const source = fx.source;
    const key = await fx.human.createIssue({ title: "C", body: "b" });
    await fx.human.close(key);
    expect((await source.getIssue(key))?.state).toBe("closed");
  });

  add("getIssue returns null for an unknown key", async (fx) => {
    const source = fx.source;
    expect(await source.getIssue(MISSING)).toBeNull();
  });

  add("getIssueStates returns open, closed, and missing for a mix in one call", async (fx) => {
    const source = fx.source;
    const open = await fx.human.createIssue({ title: "O", body: "b" });
    const closed = await fx.human.createIssue({ title: "C", body: "b" });
    await fx.human.close(closed);
    const states = await source.getIssueStates([open, closed, MISSING]);
    expect(states.get(open)).toBe("open");
    expect(states.get(closed)).toBe("closed");
    expect(states.get(MISSING)).toBe("missing");
    expect(states.size).toBe(3);
  });

  add("setMarker adds the marker and is idempotent", async (fx) => {
    const source = fx.source;
    const key = await fx.human.createIssue({ title: "S", body: "b" });
    await source.setMarker(key, "running");
    await source.setMarker(key, "running");
    const issue = await source.getIssue(key);
    expect(issue?.markers.has("running")).toBe(true);
    expect(issue?.markers.size).toBe(1);
  });

  add("clearMarker removes the marker and is idempotent", async (fx) => {
    const source = fx.source;
    const key = await fx.human.createIssue({ title: "S", body: "b", markers: ["failed"] });
    await source.clearMarker(key, "failed");
    await source.clearMarker(key, "failed");
    expect((await source.getIssue(key))?.markers.has("failed")).toBe(false);
    await source.clearMarker(key, "done");
    expect((await source.getIssue(key))?.markers.size).toBe(0);
  });

  add("setMarker and clearMarker are independent across markers", async (fx) => {
    const source = fx.source;
    const key = await fx.human.createIssue({ title: "S", body: "b", markers: ["trigger"] });
    await source.setMarker(key, "running");
    let markers = (await source.getIssue(key))?.markers;
    expect(markers?.has("trigger")).toBe(true);
    expect(markers?.has("running")).toBe(true);
    await source.clearMarker(key, "running");
    markers = (await source.getIssue(key))?.markers;
    expect(markers?.has("trigger")).toBe(true);
    expect(markers?.has("running")).toBe(false);
  });

  add("postComment returns the comment and it appears in getIssue", async (fx) => {
    const source = fx.source;
    const key = await fx.human.createIssue({ title: "S", body: "b" });
    const comment = await source.postComment(key, "hello there");
    // Every provider adds the AI prefix to the first line of a comment it posts.
    expect(comment.body).toBe("[AI] hello there");
    expect(comment.id.length).toBeGreaterThan(0);
    const issue = await source.getIssue(key);
    expect(issue?.comments.map((c) => c.id)).toContain(comment.id);
    expect(issue?.comments.find((c) => c.id === comment.id)?.body).toBe("[AI] hello there");
  });

  add("findComment finds by substring and returns the first match", async (fx) => {
    const source = fx.source;
    const key = await fx.human.createIssue({ title: "S", body: "b" });
    await source.postComment(key, "alpha marker-xyz one");
    await source.postComment(key, "beta marker-xyz two");
    const found = await source.findComment(key, "marker-xyz");
    expect(found?.body).toBe("[AI] alpha marker-xyz one");
  });

  add("findComment returns null when absent", async (fx) => {
    const source = fx.source;
    const key = await fx.human.createIssue({ title: "S", body: "b" });
    await source.postComment(key, "something");
    expect(await source.findComment(key, "not-there")).toBeNull();
  });

  add(
    "updateBody replaces the body with a later updatedAt, leaving markers, labels, and comments",
    async (fx) => {
      const source = fx.source;
      const key = await fx.human.createIssue({
        title: "U",
        body: "old",
        labels: ["epic:mvp"],
        markers: ["trigger"],
      });
      await fx.human.comment(key, "keep me");
      const before = await source.getIssue(key);
      await fx.advanceTime();
      await source.updateBody(key, "new body");
      const after = await source.getIssue(key);
      expect(after?.body).toBe("new body");
      expect(Date.parse(after?.updatedAt ?? "")).toBeGreaterThan(
        Date.parse(before?.updatedAt ?? ""),
      );
      expect([...(after?.markers ?? [])]).toEqual([...(before?.markers ?? [])]);
      expect(after?.attributes.labels).toEqual(before?.attributes.labels);
      expect(after?.comments.map((c) => c.body)).toEqual(["keep me"]);
      expect(after?.title).toBe("U");
    },
  );

  add("updateBody with the same body twice is a no-op", async (fx) => {
    const source = fx.source;
    const key = await fx.human.createIssue({ title: "U", body: "old" });
    await source.updateBody(key, "same");
    const once = await source.getIssue(key);
    await fx.advanceTime();
    await source.updateBody(key, "same");
    const twice = await source.getIssue(key);
    expect(twice?.body).toBe("same");
    expect(twice?.updatedAt).toBe(once?.updatedAt);
  });

  add(
    "createIssue returns a key whose issue has the title, body, and labels and no marker",
    async (fx) => {
      const source = fx.source;
      const { key } = await source.createIssue({
        title: "Created",
        body: "made by argonyx",
        labels: ["epic:mvp", "extra"],
      });
      const issue = await source.getIssue(key);
      expect(issue?.title).toBe("Created");
      expect(issue?.body).toBe("made by argonyx");
      expect(issue?.attributes.labels).toEqual(expect.arrayContaining(["epic:mvp", "extra"]));
      expect(issue?.markers.size).toBe(0);
      expect(issue?.state).toBe("open");
    },
  );

  add("updatedAt moves forward after a write", async (fx) => {
    const source = fx.source;
    const key = await fx.human.createIssue({ title: "W", body: "b" });
    const before = await source.getIssue(key);
    await fx.advanceTime();
    await source.setMarker(key, "running");
    const afterMarker = await source.getIssue(key);
    expect(Date.parse(afterMarker?.updatedAt ?? "")).toBeGreaterThan(
      Date.parse(before?.updatedAt ?? ""),
    );
    await fx.advanceTime();
    await source.postComment(key, "c");
    const afterComment = await source.getIssue(key);
    expect(Date.parse(afterComment?.updatedAt ?? "")).toBeGreaterThan(
      Date.parse(afterMarker?.updatedAt ?? ""),
    );
  });

  add("markerEvents reports a human-made add and remove in order with at", async (fx) => {
    const source = fx.source;
    const key = await fx.human.createIssue({ title: "E", body: "b" });
    const since = new Date(Date.now() - 1000).toISOString();
    await fx.advanceTime();
    await fx.human.addMarker(key, "trigger");
    await fx.advanceTime();
    await fx.human.removeMarker(key, "trigger");
    const events = await source.markerEvents(key, since);
    const trigger = events.filter((e) => e.marker === "trigger");
    expect(trigger.map((e) => e.change)).toEqual(["added", "removed"]);
    for (const e of trigger) expect(Number.isNaN(Date.parse(e.at))).toBe(false);
    expect(Date.parse(trigger[0]?.at ?? "")).toBeLessThanOrEqual(Date.parse(trigger[1]?.at ?? ""));
    for (const e of trigger)
      expect(e.actor === undefined || typeof e.actor === "string").toBe(true);
  });

  add("markerEvents honors since", async (fx) => {
    const source = fx.source;
    const key = await fx.human.createIssue({ title: "E", body: "b" });
    await fx.advanceTime();
    await fx.human.addMarker(key, "trigger");
    await fx.advanceTime();
    const mid = new Date().toISOString();
    await fx.advanceTime();
    await fx.human.removeMarker(key, "trigger");
    const events = await source.markerEvents(key, mid);
    expect(events.map((e) => `${e.marker}:${e.change}`)).toEqual(["trigger:removed"]);
  });

  add(
    "failNext('transient') makes an operation throw a transient ProviderError and the next call succeeds",
    async (fx) => {
      const source = fx.source;
      const key = await fx.human.createIssue({ title: "F", body: "b" });
      fx.failNext("transient");
      const error = await rejection(source.getIssue(key));
      expect(isProviderErrorKind(error, "transient")).toBe(true);
      expect((await source.getIssue(key))?.key).toBe(key);
    },
  );

  add("operations on a missing issue throw not_found", async (fx) => {
    const source = fx.source;
    const ops: Array<() => Promise<unknown>> = [
      () => source.setMarker(MISSING, "running"),
      () => source.clearMarker(MISSING, "running"),
      () => source.postComment(MISSING, "x"),
      () => source.updateBody(MISSING, "x"),
      () => source.findComment(MISSING, "x"),
      () => source.markerEvents(MISSING, new Date(0).toISOString()),
    ];
    for (const op of ops) {
      expect(isProviderErrorKind(await rejection(op()), "not_found")).toBe(true);
    }
  });

  return list;
}

/** Registers the shared `IssueSource` contract tests for one implementation. */
export function runIssueSourceContract(
  name: string,
  setup: () => Promise<IssueSourceFixture>,
): void {
  describe(`IssueSource contract: ${name}`, () => {
    for (const c of issueSourceCases()) {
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
