import { describe, expect, it } from "vitest";
import { configRepoPath, dataDir, dbPath, legacyPathsFile, stateDir } from "../../src/paths.js";

const linux = { platform: "linux" as const, home: "/h" };
const mac = { platform: "darwin" as const, home: "/Users/u" };
const win = { platform: "win32" as const, home: "C:\\Users\\u" };

describe("platform directories (spec 08 R1, paths)", () => {
  it("Linux uses XDG variables, falling back to ~/.local and ~/.config", () => {
    expect(dataDir({ ...linux, env: { XDG_DATA_HOME: "/x" } })).toBe("/x/argonyx");
    expect(dataDir({ ...linux, env: {} })).toBe("/h/.local/share/argonyx");
    expect(stateDir({ ...linux, env: { XDG_STATE_HOME: "/s" } })).toBe("/s/argonyx");
    expect(stateDir({ ...linux, env: {} })).toBe("/h/.local/state/argonyx");
    expect(configRepoPath({ ...linux, env: { XDG_CONFIG_HOME: "/c" } })).toBe("/c/argonyx");
    expect(configRepoPath({ ...linux, env: {} })).toBe("/h/.config/argonyx");
  });

  it("macOS follows the same layout as Linux", () => {
    expect(dataDir({ ...mac, env: {} })).toBe("/Users/u/.local/share/argonyx");
    expect(stateDir({ ...mac, env: {} })).toBe("/Users/u/.local/state/argonyx");
    expect(configRepoPath({ ...mac, env: {} })).toBe("/Users/u/.config/argonyx");
  });

  it("Windows uses LOCALAPPDATA for data and state and APPDATA for the config repo", () => {
    expect(dataDir({ ...win, env: { LOCALAPPDATA: "C:\\L" } })).toBe("C:\\L\\argonyx");
    expect(stateDir({ ...win, env: { LOCALAPPDATA: "C:\\L" } })).toBe("C:\\L\\argonyx\\state");
    expect(configRepoPath({ ...win, env: { APPDATA: "C:\\A" } })).toBe("C:\\A\\argonyx");
    expect(dataDir({ ...win, env: {} })).toBe("C:\\Users\\u\\AppData\\Local\\argonyx");
    expect(configRepoPath({ ...win, env: {} })).toBe("C:\\Users\\u\\AppData\\Roaming\\argonyx");
  });

  it("derives the DB and the legacy paths file locations from the data and state directories", () => {
    expect(dbPath({ ...linux, env: {} })).toBe("/h/.local/share/argonyx/argonyx.db");
    expect(legacyPathsFile({ ...linux, env: {} })).toBe("/h/.local/state/argonyx/paths.json");
  });

  it("ARGONYX_CONFIG_REPO overrides the config repo path", () => {
    expect(configRepoPath({ ...linux, env: { ARGONYX_CONFIG_REPO: "/my/repo" } })).toBe("/my/repo");
    expect(
      configRepoPath({ ...win, env: { ARGONYX_CONFIG_REPO: "D:\\cfg", APPDATA: "C:\\A" } }),
    ).toBe("D:\\cfg");
  });

  it("the DB path is the data directory's argonyx.db for each platform", () => {
    expect(dbPath({ env: { XDG_DATA_HOME: "/x" }, platform: "linux", home: "/h" })).toBe(
      "/x/argonyx/argonyx.db",
    );
    expect(dbPath({ env: {}, platform: "win32", home: "C:\\h" })).toBe(
      "C:\\h\\AppData\\Local\\argonyx\\argonyx.db",
    );
  });
});
