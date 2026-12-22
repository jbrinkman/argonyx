import type { BashOperations } from "@argonyx/subagents";
import { beforeEach, expect, test, vi } from "vitest";
import { buildEngineDeps } from "../../src/runs/engine-wiring.js";
import { fake, fakeCommands } from "../support/fake-commands.js";
import { makeRig, waitFor } from "./rig.js";

// Wraps the real wiring so a test can read the `EngineDeps` the run was built with.
vi.mock("../../src/runs/engine-wiring.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/runs/engine-wiring.js")>();
  return { ...actual, buildEngineDeps: vi.fn(actual.buildEngineDeps) };
});

const OK = { ok: { status: "pass" } };
const shell: BashOperations = {
  exec: async (_command, _cwd, options) => {
    options.onData(Buffer.from("seam\n"));
    return { exitCode: 0 };
  },
};

beforeEach(() => {
  vi.mocked(buildEngineDeps).mockClear();
});

test("[executor-seam] a Machine shell reaches EngineDeps.shell and every agent spec", async () => {
  const rig = await makeRig({ shell, script: { worker: [OK] } });
  const result = await rig.manager.start(rig.project, await rig.admission());
  if (!result.ok) throw new Error(`start failed: ${result.reason}`);
  await rig.manager.whenIdle();

  const deps = vi.mocked(buildEngineDeps).mock.results[0]?.value;
  expect(deps?.shell).toBe(shell);
  expect(rig.scripted.callsFor("worker")[0]?.bashOperations).toBe(shell);
});

test("[executor-seam] an unset Machine shell leaves EngineDeps.shell undefined and the spec on the local shell", async () => {
  const rig = await makeRig({ script: { worker: [OK] } });
  const result = await rig.manager.start(rig.project, await rig.admission());
  if (!result.ok) throw new Error(`start failed: ${result.reason}`);
  await rig.manager.whenIdle();

  const deps = vi.mocked(buildEngineDeps).mock.results[0]?.value;
  expect(deps).toBeDefined();
  expect(deps?.shell).toBeUndefined();
  expect(rig.scripted.callsFor("worker")[0]).not.toHaveProperty("bashOperations");
});

test("[executor-seam] setup commands run through Machine.processRunner", async () => {
  const exec = fakeCommands();
  const rig = await makeRig({
    exec,
    script: { worker: [OK] },
    settingsYaml: `setup:
  - name: prep
    run: ${fake("ok")}
`,
  });
  const result = await rig.manager.start(rig.project, await rig.admission());
  if (!result.ok) throw new Error(`start failed: ${result.reason}`);
  await rig.manager.whenIdle();
  expect(exec.calls.some((c) => c.args.some((a) => a.includes("fake-gate ok")))).toBe(true);
});

test("[executor-seam] gates run through Machine.processRunner", async () => {
  const exec = fakeCommands();
  const rig = await makeRig({
    exec,
    workflow: `name: flow
steps:
  - id: work
    agent: worker
    gates: final
`,
    script: { worker: [OK] },
    settingsYaml: `gates:
  final:
    - name: lint
      run: ${fake("ok")}
`,
  });
  const result = await rig.manager.start(rig.project, await rig.admission());
  if (!result.ok) throw new Error(`start failed: ${result.reason}`);
  await waitFor(() => rig.settled.length > 0, "the run to settle");
  expect(exec.calls.some((c) => c.args.some((a) => a.includes("fake-gate ok")))).toBe(true);
});
