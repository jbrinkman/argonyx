import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { createStandardModelRuntime } from "../src/index.js";

let dir: string | undefined;
afterEach(async () => {
  vi.unstubAllEnvs();
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

test("[model-runtime] the standard runtime reads Pi's agent directory only and touches no extension, skill, prompt, or context path", async () => {
  dir = await mkdtemp(join(tmpdir(), "argonyx-pi-"));
  vi.stubEnv("PI_CODING_AGENT_DIR", dir);
  const runtime = await createStandardModelRuntime();
  expect(runtime.getProviders().length).toBeGreaterThan(0);
  const created = await readdir(dir);
  for (const name of created) {
    expect(["auth.json", "models.json", "models-store.json"]).toContain(name);
  }
});
