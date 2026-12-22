import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { realCoreDeps } from "../../src/cli/real-core-deps.js";
import { pathEnvOf } from "../../src/core/deps.js";
import { configRepoPath, dataDir, dbPath, stateDir } from "../../src/paths.js";
import { fakeCoreDeps } from "../support/core-deps.js";

describe("CoreDeps (core boundary: roots come in, nothing is read ambiently)", () => {
  it("[core-deps] resolves every path from fake deps without touching a real directory", () => {
    const root = join("fake", "root");
    const deps = fakeCoreDeps(root, {
      platform: "linux",
      env: { XDG_DATA_HOME: join(root, "xdg") },
    });
    const pathEnv = pathEnvOf(deps);

    expect(pathEnv).toEqual({ env: deps.env, platform: "linux", home: join(root, "home") });
    expect(dataDir(pathEnv)).toBe(join(root, "xdg", "argonyx"));
    expect(dbPath(pathEnv)).toBe(join(root, "xdg", "argonyx", "argonyx.db"));
    expect(stateDir(pathEnv)).toBe(join(root, "home", ".local", "state", "argonyx"));
    expect(configRepoPath(pathEnv)).toBe(join(root, "home", ".config", "argonyx"));
  });

  it("[core-deps] carries the injected temp root unchanged", () => {
    const deps = fakeCoreDeps(join("fake", "root"));
    expect(deps.tmpDir).toBe(join("fake", "root", "tmp"));
  });

  it("[core-deps] realCoreDeps reads the machine it is called on, once, into plain values", () => {
    const deps = realCoreDeps();
    expect(deps.env).toBe(process.env);
    expect(deps.platform).toBe(process.platform);
    expect(deps.home).toBe(homedir());
    expect(deps.tmpDir).toBe(tmpdir());
    expect(deps.logLevel).toBe(process.env.LOG_LEVEL ?? "info");
    expect(deps.nodeEnv).toBe(process.env.NODE_ENV);
  });
});
