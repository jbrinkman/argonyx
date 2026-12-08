import { expect, test } from "vitest";
import { KNOWN_ACTIONS } from "../../src/actions/registry.js";
import { KNOWN_ACTIONS as KNOWN_NAMES } from "../../src/definitions/known-names.js";
import { actionRig } from "./rig.js";

test("[registry-and-wiring] KNOWN_ACTIONS equals the action list in spec 04's known-names", () => {
  expect([...KNOWN_ACTIONS].sort()).toEqual([...KNOWN_NAMES].sort());
});

test("[registry-and-wiring] the registry resolves exactly the known names and no others", async () => {
  const rig = await actionRig();
  for (const name of KNOWN_NAMES) expect(rig.registry.resolve(name)?.name).toBe(name);
  expect(rig.registry.resolve("run_shell")).toBeUndefined();
  expect(rig.registry.resolve("")).toBeUndefined();
});
