import { expect, test } from "vitest";
import { pauseOnReplanGuard } from "../../src/guards/pause-on-replan.js";
import { createGuardRegistry } from "../../src/guards/registry.js";
import { fakeMachine } from "../support/core-deps.js";
import { FakeGit } from "../support/fake-git.js";
import { guardRig } from "./support.js";

test("[pause-on-replan] a replan result punches out at the named punch-out, carrying the request", async () => {
  const rig = guardRig();
  const result = {
    status: "replan",
    summary: "s",
    needed_paths: ["src/api/**"],
    reason: "needs a new API",
  };
  const v = await pauseOnReplanGuard("qa-replan").evaluate(await rig.input({ result }));
  expect(v.outcome).toBe("punch_out");
  expect(v.punchOut).toBe("qa-replan");
  expect(v.reason).toContain("needs a new API");
  expect(v.reason).toContain("src/api/**");
});

test("[pause-on-replan] any other result passes", async () => {
  const rig = guardRig();
  for (const result of [{ status: "done", summary: "s" }, { status: "blocked" }, undefined]) {
    const v = await pauseOnReplanGuard("qa-replan").evaluate(
      await rig.input(result === undefined ? {} : { result }),
    );
    expect(v.outcome).toBe("pass");
  }
});

test("[pause-on-replan] the registry resolves pause_on_replan:<punch-out>", () => {
  const registry = createGuardRegistry({ git: new FakeGit(), machine: fakeMachine() });
  expect(registry.resolve("pause_on_replan:qa-replan")?.name).toBe("pause_on_replan:qa-replan");
  expect(registry.resolve("pause_on_replan:")).toBeUndefined();
});
