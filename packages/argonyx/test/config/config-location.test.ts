import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  configLocationFile,
  type PathEnv,
  resolveConfigFolder,
  writeConfigLocation,
} from "../../src/paths.js";
import { removeDir } from "../support/providers/file-support.js";
import { run, sandbox } from "./cli-helpers.js";

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) await removeDir(roots.pop() as string);
});

/** A sandbox with no ARGONYX_CONFIG_REPO, so the pointer and the default decide. */
async function bare() {
  const box = await sandbox();
  roots.push(box.root);
  const { ARGONYX_CONFIG_REPO: _unused, ...env } = box.env.env ?? {};
  const pathEnv: PathEnv = { ...box.env, env };
  return { box: { ...box, env: pathEnv }, pathEnv };
}

describe("config-location: where the config folder is (vibe-arg-18 criteria 1 and 2)", () => {
  it("is the platform default with no variable and no pointer", async () => {
    const { pathEnv } = await bare();
    const found = resolveConfigFolder({ ...pathEnv, platform: "linux", home: "/h" });
    expect(found).toEqual({ ok: true, dir: "/h/.config/argonyx", source: "default" });
  });

  it("a relative ARGONYX_CONFIG_REPO is an error naming the variable, not a folder that depends on the current directory", async () => {
    const { box, pathEnv } = await bare();
    const withVar: PathEnv = {
      ...pathEnv,
      env: { ...pathEnv.env, ARGONYX_CONFIG_REPO: "relative/dir" },
    };
    const found = resolveConfigFolder(withVar);
    expect(found.ok).toBe(false);
    if (!found.ok) expect(found.error).toContain("ARGONYX_CONFIG_REPO");
    const { out, exitCode } = await run({ ...box, env: withVar }, ["config", "path"]);
    expect(exitCode).toBe(1);
    expect(out).toContain("ARGONYX_CONFIG_REPO");
  });

  it("is the folder in the pointer file when there is no variable", async () => {
    const { box, pathEnv } = await bare();
    const target = join(box.root, "mine");
    await mkdir(target, { recursive: true });
    await writeConfigLocation(pathEnv, target);
    expect(resolveConfigFolder(pathEnv)).toEqual({ ok: true, dir: target, source: "pointer" });
  });

  it("lets ARGONYX_CONFIG_REPO win over the pointer and says which one decided", async () => {
    const { box, pathEnv } = await bare();
    const target = join(box.root, "mine");
    await mkdir(target, { recursive: true });
    await writeConfigLocation(pathEnv, target);
    const withVar: PathEnv = {
      ...pathEnv,
      env: { ...pathEnv.env, ARGONYX_CONFIG_REPO: "/from/env" },
    };
    expect(resolveConfigFolder(withVar)).toEqual({ ok: true, dir: "/from/env", source: "env" });
    const { out } = await run({ ...box, env: withVar }, ["config", "path"]);
    expect(out).toContain("/from/env");
    expect(out).toMatch(/ARGONYX_CONFIG_REPO/);
  });

  it("stops with an error naming the pointer file and the path when the folder is missing, and does not fall back", async () => {
    const { box, pathEnv } = await bare();
    const gone = join(box.root, "gone");
    await writeConfigLocation(pathEnv, gone);
    const found = resolveConfigFolder(pathEnv);
    expect(found.ok).toBe(false);
    if (found.ok) return;
    expect(found.error).toContain(configLocationFile(pathEnv));
    expect(found.error).toContain(gone);
    expect(found.error).toContain("argonyx config set-path");
    const { out, exitCode } = await run({ ...box, env: pathEnv }, ["project", "list"]);
    expect(exitCode).toBe(1);
    expect(out).toContain(gone);
  });

  it("reports a malformed pointer as an error naming the file", async () => {
    const { pathEnv } = await bare();
    const file = configLocationFile(pathEnv);
    await mkdir(join(file, ".."), { recursive: true });
    for (const text of ["not json", "{}", '{"config_dir":"relative/path"}']) {
      await writeFile(file, text);
      const found = resolveConfigFolder(pathEnv);
      expect(found.ok).toBe(false);
      if (!found.ok) expect(found.error).toContain(file);
    }
  });
});

describe("config-location: init --path and the config commands", () => {
  it("init --path writes the absolute path and a later command with no variable finds the folder", async () => {
    const { box, pathEnv } = await bare();
    const target = join(box.root, "chosen");
    const first = await run({ ...box, env: pathEnv }, ["init", "--path", target]);
    expect(first.exitCode).toBe(0);
    expect(JSON.parse(await readFile(configLocationFile(pathEnv), "utf8"))).toEqual({
      config_dir: target,
    });
    const later = await run({ ...box, env: pathEnv }, ["config", "path"]);
    expect(later.out).toContain(target);
    expect(later.out).toMatch(/pointer/);
  });

  it("init with no --path writes no pointer", async () => {
    const { box, pathEnv } = await bare();
    const home = join(box.root, "home2");
    const env: PathEnv = {
      ...pathEnv,
      home,
      env: {
        ...pathEnv.env,
        XDG_CONFIG_HOME: join(box.root, "xdg"),
        APPDATA: join(box.root, "xdg"),
      },
    };
    expect((await run({ ...box, env }, ["init"])).exitCode).toBe(0);
    await expect(readFile(configLocationFile(env), "utf8")).rejects.toThrow();
  });

  it("init --path over an existing pointer proceeds, says where the existing configuration is, and repoints", async () => {
    const { box, pathEnv } = await bare();
    const existing = join(box.root, "existing");
    expect((await run({ ...box, env: pathEnv }, ["init", "--path", existing])).exitCode).toBe(0);
    const other = join(box.root, "other");
    const again = await run({ ...box, env: pathEnv }, ["init", "--path", other]);
    expect(again.exitCode).toBe(0);
    expect(again.out).toMatch(/already been initialized/);
    expect(again.out).toContain(existing);
    expect(await readFile(join(other, "projects.yaml"), "utf8")).toBe("projects: []\n");
    expect(resolveConfigFolder(pathEnv)).toEqual({ ok: true, dir: other, source: "pointer" });
    // The existing folder is left as it was.
    expect(await readFile(join(existing, "projects.yaml"), "utf8")).toBe("projects: []\n");
  });

  it("init --path with an initialized default folder proceeds and says where the default is", async () => {
    const { box, pathEnv } = await bare();
    const xdg = join(box.root, "xdg");
    const env: PathEnv = {
      ...pathEnv,
      env: { ...pathEnv.env, XDG_CONFIG_HOME: xdg, APPDATA: xdg },
    };
    expect((await run({ ...box, env }, ["init"])).exitCode).toBe(0);
    const other = join(box.root, "second");
    const again = await run({ ...box, env }, ["init", "--path", other]);
    expect(again.exitCode).toBe(0);
    expect(again.out).toMatch(/already been initialized/);
    expect(again.out).toContain(join(xdg, "argonyx"));
    expect(await readFile(join(other, "projects.yaml"), "utf8")).toBe("projects: []\n");
  });

  it("init --path while ARGONYX_CONFIG_REPO selects a folder says the variable still wins and must be unset", async () => {
    const { box, pathEnv } = await bare();
    const selected = join(box.root, "selected");
    const env: PathEnv = { ...pathEnv, env: { ...pathEnv.env, ARGONYX_CONFIG_REPO: selected } };
    expect((await run({ ...box, env }, ["init"])).exitCode).toBe(0);
    const other = join(box.root, "other");
    const again = await run({ ...box, env }, ["init", "--path", other]);
    expect(again.exitCode).toBe(0);
    expect(again.out).toContain("ARGONYX_CONFIG_REPO");
    expect(again.out).toMatch(/unset|change/);
    expect(again.out).not.toMatch(/later commands will use it/);
    // The variable still takes precedence over the pointer just written.
    expect(resolveConfigFolder(env)).toEqual({ ok: true, dir: selected, source: "env" });
  });

  it("init refuses when the default folder is already initialized and names it", async () => {
    const { box, pathEnv } = await bare();
    const xdg = join(box.root, "xdg");
    const env: PathEnv = {
      ...pathEnv,
      env: { ...pathEnv.env, XDG_CONFIG_HOME: xdg, APPDATA: xdg },
    };
    expect((await run({ ...box, env }, ["init"])).exitCode).toBe(0);
    const again = await run({ ...box, env }, ["init"]);
    expect(again.exitCode).toBe(1);
    expect(again.out).toContain(join(xdg, "argonyx"));
  });

  it("config set-path with ARGONYX_CONFIG_REPO set records the pointer but warns that the variable still wins", async () => {
    const { box, pathEnv } = await bare();
    const fromEnv = join(box.root, "from-env");
    const moved = join(box.root, "moved-here");
    await mkdir(moved, { recursive: true });
    await writeFile(join(moved, "settings.yaml"), "");
    const withVar: PathEnv = {
      ...pathEnv,
      env: { ...pathEnv.env, ARGONYX_CONFIG_REPO: fromEnv },
    };
    const { out, exitCode } = await run({ ...box, env: withVar }, ["config", "set-path", moved]);
    expect(exitCode).toBe(0);
    expect(out).toContain("ARGONYX_CONFIG_REPO");
    expect(out).not.toContain("The config folder is now");
    expect(JSON.parse(await readFile(configLocationFile(withVar), "utf8"))).toEqual({
      config_dir: moved,
    });
    expect(resolveConfigFolder(withVar)).toEqual({ ok: true, dir: fromEnv, source: "env" });
  });

  it("config set-path rewrites the pointer and refuses a folder with no settings.yaml", async () => {
    const { box, pathEnv } = await bare();
    const moved = join(box.root, "moved");
    await mkdir(moved, { recursive: true });
    const refused = await run({ ...box, env: pathEnv }, ["config", "set-path", moved]);
    expect(refused.exitCode).toBe(1);
    expect(refused.out).toContain("settings.yaml");
    await writeFile(join(moved, "settings.yaml"), "");
    const accepted = await run({ ...box, env: pathEnv }, ["config", "set-path", moved]);
    expect(accepted.exitCode).toBe(0);
    expect(resolveConfigFolder(pathEnv)).toEqual({ ok: true, dir: moved, source: "pointer" });
  });
});
