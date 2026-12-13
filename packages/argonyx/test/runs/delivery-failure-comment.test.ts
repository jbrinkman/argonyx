import { expect, test } from "vitest";
import { openPullRequestAction } from "../../src/actions/pull-request.js";
import { ProviderError } from "../../src/providers/errors.js";
import type { CodeHost } from "../../src/providers/types.js";
import { seedPlan } from "../actions/rig.js";
import { makeRig, type Rig } from "./rig.js";

const WORKFLOW = `name: flow
steps:
  - id: deliver
    actions:
      - open_pull_request: { from: plan }
`;

/** A code host whose pull request creation always fails with `error`. */
function failingHost(error: ProviderError): CodeHost {
  return {
    kind: "stub",
    requiresPush: true,
    preflight: async () => ({ ok: true }),
    defaultBranch: async () => "main",
    findPullRequest: async () => null,
    openPullRequest: async () => {
      throw error;
    },
    closingReference: (issueKey: string) => `Closes #${issueKey}`,
  };
}

test("AC3: a run whose pull request delivery fails after the push posts a failure comment that says the branch is pushed and names it", async () => {
  const host = failingHost(
    new ProviderError("transient", "openPullRequest: gh call failed (exit 1, HTTP 502)"),
  );
  // One try, so the failure is final at once and no backoff wait is involved.
  const holder: { rig?: Rig } = {};
  const rig = await makeRig({
    workflow: WORKFLOW,
    userSettings: { max_delivery_attempts: 1 },
    actions: {
      async open_pull_request(ctx, deps, args, info) {
        const r = holder.rig;
        if (!r) throw new Error("rig not ready");
        seedPlan({ store: r.store, runId: ctx.runId }, { commitType: "feat" });
        const branch = r.store.getRun(ctx.runId)?.branch ?? "";
        return openPullRequestAction({
          source: r.fx.source,
          codeHost: host,
          git: r.git,
          issueKey: r.key,
          branch,
        }).run(ctx, deps, args, info);
      },
    },
  });
  holder.rig = rig;

  const started = await rig.manager.start(rig.project, await rig.admission());
  if (!started.ok) throw new Error(`start failed: ${started.reason}`);
  await rig.manager.whenIdle();

  const branch = rig.store.getRun(started.runId)?.branch;
  expect(branch).toBe(`argonyx/arg-${rig.key}-add-export`);
  const comment = (await rig.comments()).join("\n");
  expect(comment).toContain("HTTP 502");
  expect(comment).toContain(`The branch ${branch} is pushed`);
});
