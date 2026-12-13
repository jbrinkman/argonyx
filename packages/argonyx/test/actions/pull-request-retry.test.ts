import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { DEFAULT_USER_SETTINGS } from "../../src/config/user-settings.js";
import { executeRun } from "../../src/engine/interpreter.js";
import { ProviderError } from "../../src/providers/errors.js";
import { workflow } from "../support/engine/harness.js";
import { type ActionRig, actionRig, BRANCH, seedPlan } from "./rig.js";

const DIAGNOSTIC = "openPullRequest: gh call failed (exit 1, HTTP 502)";

/**
 * Makes the first `failures.length` calls to `openPullRequest` throw those errors; later calls go
 * to the stub. Every attempt, failed or not, is recorded in `calls`.
 */
function failingOpens(rig: ActionRig, failures: ProviderError[]) {
  const real = rig.host.openPullRequest.bind(rig.host);
  const queue = [...failures];
  const calls: unknown[] = [];
  rig.host.openPullRequest = async (input) => {
    calls.push(input);
    const next = queue.shift();
    if (next) throw next;
    return real(input);
  };
  return { calls };
}

/** Settles an action run into a value instead of a rejection, so tests can inspect either outcome. */
function settle<T>(p: Promise<T>) {
  return p.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );
}

const transient = () => new ProviderError("transient", DIAGNOSTIC);

beforeEach(() => {
  // Only the timer the retry waits on is faked; the store and the stub stay real.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("open_pull_request retry (pr-retry)", () => {
  test("AC2: a transient failure then success calls openPullRequest twice, opens one PR, after a 2000 ms wait", async () => {
    const rig = await actionRig();
    seedPlan(rig, { commitType: "feat" });
    const opens = failingOpens(rig, [transient()]);
    const done = settle(rig.run("open_pull_request", { from: "plan" }));

    await vi.advanceTimersByTimeAsync(0);
    expect(opens.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1999);
    expect(opens.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(opens.calls).toHaveLength(2);

    expect(await done).toMatchObject({
      ok: true,
      value: { ok: true, detail: { url: "https://example.test/pr/1" } },
    });
    expect(rig.host.opened).toHaveLength(1);
  });

  test("AC3: with the default 3 tries, three transient failures wait 2000 then 4000 ms, make 3 calls, and fail naming the pushed branch", async () => {
    const rig = await actionRig();
    seedPlan(rig);
    const opens = failingOpens(rig, [transient(), transient(), transient()]);
    const done = settle(rig.run("open_pull_request", { from: "plan" }));

    await vi.advanceTimersByTimeAsync(0);
    expect(opens.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1999);
    expect(opens.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(opens.calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(3999);
    expect(opens.calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(opens.calls).toHaveLength(3);

    // No fourth try after the third failure, however long we wait.
    await vi.advanceTimersByTimeAsync(600_000);
    expect(opens.calls).toHaveLength(3);
    expect(rig.host.opened).toHaveLength(0);

    const out = await done;
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("expected the run to fail");
    expect(out.error).toBeInstanceOf(ProviderError);
    const error = out.error as ProviderError;
    expect(error.kind).toBe("transient");
    expect(error.message).toContain("exit 1, HTTP 502");
    expect(error.message).toContain(`The branch ${BRANCH} is pushed`);
    expect(error.message).not.toMatch(/stderr/i);
  });

  test("AC4: a rate_limited failure with retryAfterMs 10000 waits 10000 ms", async () => {
    const rig = await actionRig();
    seedPlan(rig);
    const opens = failingOpens(rig, [
      new ProviderError("rate_limited", "openPullRequest: GitHub rate limit reached", {
        retryAfterMs: 10_000,
      }),
    ]);
    const done = settle(rig.run("open_pull_request", { from: "plan" }));

    await vi.advanceTimersByTimeAsync(0);
    expect(opens.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(9999);
    expect(opens.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(opens.calls).toHaveLength(2);
    expect((await done).ok).toBe(true);
  });

  test("AC4: a rate_limited failure with retryAfterMs 500 waits the 2000 ms backoff, the larger of the two", async () => {
    const rig = await actionRig();
    seedPlan(rig);
    const opens = failingOpens(rig, [
      new ProviderError("rate_limited", "openPullRequest: GitHub rate limit reached", {
        retryAfterMs: 500,
      }),
    ]);
    const done = settle(rig.run("open_pull_request", { from: "plan" }));

    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(1999);
    expect(opens.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(opens.calls).toHaveLength(2);
    expect((await done).ok).toBe(true);
  });

  test("AC5: with max_delivery_attempts 8 the waits are 2, 4, 8, 16, 32, 60, 60 s, so no wait exceeds 60000 ms", async () => {
    const rig = await actionRig({ deliveryAttempts: 8 });
    seedPlan(rig);
    const opens = failingOpens(
      rig,
      Array.from({ length: 8 }, () => transient()),
    );
    const done = settle(rig.run("open_pull_request", { from: "plan" }));
    const waits = [2000, 4000, 8000, 16_000, 32_000, 60_000, 60_000];

    await vi.advanceTimersByTimeAsync(0);
    for (const [i, wait] of waits.entries()) {
      expect(opens.calls).toHaveLength(i + 1);
      await vi.advanceTimersByTimeAsync(wait - 1);
      expect(opens.calls).toHaveLength(i + 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(opens.calls).toHaveLength(i + 2);
    }
    expect((await done).ok).toBe(false);
    expect(opens.calls).toHaveLength(8);
  });

  test("AC5: max_delivery_attempts defaults to 3 in the user settings", () => {
    expect(DEFAULT_USER_SETTINGS.max_delivery_attempts).toBe(3);
  });

  test("AC6: no user setting exists for the backoff base or cap", () => {
    const keys = Object.keys(DEFAULT_USER_SETTINGS);
    // unconfirmed_failure_backoff_minutes is the poll-level hold after repeated
    // unconfirmed failures, a different mechanism from the delivery retry.
    const tuning = keys.filter((k) => k !== "unconfirmed_failure_backoff_minutes");
    expect(tuning.filter((k) => /backoff|delay|base|cap/i.test(k))).toEqual([]);
  });

  test("AC5 of the spec's unauthorized case: an unauthorized failure is made once and not retried", async () => {
    const rig = await actionRig();
    seedPlan(rig);
    const opens = failingOpens(rig, [
      new ProviderError("unauthorized", "openPullRequest: gh is not authenticated (exit 4)"),
    ]);
    const out = await settle(rig.run("open_pull_request", { from: "plan" }));

    expect(opens.calls).toHaveLength(1);
    expect(out.ok).toBe(false);
    expect(rig.host.opened).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(opens.calls).toHaveLength(1);
  });

  test("review: a created PR whose trailing lookup failed is returned on the retry, not opened twice", async () => {
    const rig = await actionRig();
    seedPlan(rig);
    const real = rig.host.openPullRequest.bind(rig.host);
    let calls = 0;
    rig.host.openPullRequest = async (input) => {
      calls++;
      const pr = await real(input);
      // `gh pr create` succeeded, then the lookup that follows it failed.
      if (calls === 1) throw transient();
      return pr;
    };
    const done = settle(rig.run("open_pull_request", { from: "plan" }));
    await vi.advanceTimersByTimeAsync(2000);

    expect(await done).toMatchObject({
      ok: true,
      value: { ok: true, detail: { url: "https://example.test/pr/1" } },
    });
    expect(rig.host.opened).toHaveLength(1);
    expect(calls).toBe(1);
  });

  test("review: a failure that is not retried still says the branch is pushed", async () => {
    const rig = await actionRig();
    seedPlan(rig);
    failingOpens(rig, [
      new ProviderError("unauthorized", "openPullRequest: gh is not authenticated (exit 4)"),
    ]);
    const out = await settle(rig.run("open_pull_request", { from: "plan" }));

    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("expected the run to fail");
    const error = out.error as ProviderError;
    expect(error.kind).toBe("unauthorized");
    expect(error.message).toContain("exit 4");
    expect(error.message).toContain(`The branch ${BRANCH} is pushed`);
  });

  test("review: the exhausted message does not claim the pull request was not opened", async () => {
    const rig = await actionRig({ deliveryAttempts: 1 });
    seedPlan(rig);
    failingOpens(rig, [transient()]);
    const out = await settle(rig.run("open_pull_request", { from: "plan" }));

    if (out.ok) throw new Error("expected the run to fail");
    expect((out.error as ProviderError).message).not.toContain("was not opened");
    expect((out.error as ProviderError).message).toContain("could not be confirmed");
  });

  test("review: a delay beyond the timer limit is waited out in full, not run as 1 ms", async () => {
    const rig = await actionRig();
    seedPlan(rig);
    const wait = 2_147_484_000; // Retry-After 2147484 s, over the 2^31-1 ms timer limit
    const opens = failingOpens(rig, [
      new ProviderError("rate_limited", "openPullRequest: GitHub rate limit reached", {
        retryAfterMs: wait,
      }),
    ]);
    const done = settle(rig.run("open_pull_request", { from: "plan" }));

    await vi.advanceTimersByTimeAsync(wait - 1);
    expect(opens.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(opens.calls).toHaveLength(2);
    expect((await done).ok).toBe(true);
  });

  test("review: a cancel during the backoff stops the wait and opens no pull request", async () => {
    const rig = await actionRig();
    seedPlan(rig);
    const opens = failingOpens(rig, [transient()]);
    const out = executeRun(
      { ...rig.deps, actions: rig.registry },
      {
        ...rig.ctx,
        workflow: workflow(
          `name: t
steps:
  - id: deliver
    actions:
      - open_pull_request: { from: plan }
`,
          "deliver",
        ),
      },
    );
    await vi.advanceTimersByTimeAsync(1000);
    rig.controller.abort();
    await vi.advanceTimersByTimeAsync(0);

    // The wait ended at the cancel: no timer is left to fire, and no second try follows.
    expect(vi.getTimerCount()).toBe(0);
    expect(await out).toEqual({ state: "cancelled" });
    await vi.advanceTimersByTimeAsync(600_000);
    expect(opens.calls).toHaveLength(1);
    expect(rig.host.opened).toHaveLength(0);
  });
});
