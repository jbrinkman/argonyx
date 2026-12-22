import { readdirSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { makeWatchRig } from "./rig.js";

const SRC = fileURLToPath(new URL("../../src/", import.meta.url));

function sources(dir: string = SRC): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? sources(join(dir, e.name))
      : e.name.endsWith(".ts")
        ? [join(dir, e.name)]
        : [],
  );
}
const rel = (f: string) => relative(SRC, f).split(sep).join("/");

describe("project settings come from the config folder and are read once (vibe-arg-18 criterion 4)", () => {
  it("[settings-at-start] reads the settings file in the config folder and not the one in the repository", async () => {
    // The repository's file names a workflow that does not exist; the config folder's names `flow`.
    const rig = await makeWatchRig({
      settingsYaml: "routing:\n  default: flow\n",
      files: { ".argonyx/settings.yaml": "routing:\n  default: ghost\n" },
    });
    await rig.restart();
    await rig.poll();
    expect(rig.store.lastRunForIssue("p1", rig.key)?.workflow).toBe("flow");
  });

  it("[settings-at-start] editing the settings file while the watcher runs changes nothing, and a restart uses the edit", async () => {
    const rig = await makeWatchRig({ settingsYaml: "routing:\n  default: flow\n" });
    await rig.restart();
    await writeFile(join(rig.projectDir, "settings.yaml"), "routing:\n  default: other\n");
    await rig.poll();
    // Still routed by the settings loaded at start.
    expect(rig.store.lastRunForIssue("p1", rig.key)?.workflow).toBe("flow");

    await rig.restart();
    const later = await rig.fx.human.createIssue({
      title: "Later",
      body: "b",
      markers: ["trigger"],
    });
    rig.clock.advanceMinutes(1);
    await rig.poll();
    // The edit now applies: `other` is not a workflow, so the issue is refused, not run.
    expect(rig.store.lastRunForIssue("p1", later)).toBeUndefined();
    expect((await rig.comments(later)).join("\n")).toContain("other");
  });

  it("[settings-at-start] a project whose settings are invalid at start is unavailable with the reason and admits nothing, until restart", async () => {
    const rig = await makeWatchRig({ settingsYaml: "routing:\n  default: flow\n" });
    await writeFile(join(rig.projectDir, "settings.yaml"), "limits: { max_attempts: many }\n");
    await rig.restart();
    await rig.poll();
    expect(rig.store.projectStatus("p1")).toBe("unavailable");
    expect(rig.store.projectUnavailableReason("p1")).toMatch(/settings\.yaml/);
    expect(rig.store.lastRunForIssue("p1", rig.key)).toBeUndefined();
    // Fixing the file does nothing until the watcher restarts.
    await writeFile(join(rig.projectDir, "settings.yaml"), "routing:\n  default: flow\n");
    rig.clock.advanceMinutes(20);
    await rig.poll();
    expect(rig.store.lastRunForIssue("p1", rig.key)).toBeUndefined();
    await rig.restart();
    rig.clock.advanceMinutes(20);
    await rig.poll();
    expect(rig.store.lastRunForIssue("p1", rig.key)?.workflow).toBe("flow");
  });

  it("[settings-at-start] a definition added to the config folder is not seen until restart", async () => {
    const rig = await makeWatchRig({ settingsYaml: "routing:\n  default: late\n" });
    await rig.restart();
    await mkdir(join(rig.projectDir, "workflows", "late"), { recursive: true });
    await writeFile(
      join(rig.projectDir, "workflows", "late", "workflow.yaml"),
      "name: late\nsteps:\n  - id: work\n    agent: worker\n",
    );
    await rig.poll();
    expect(rig.store.lastRunForIssue("p1", rig.key)).toBeUndefined();
    // The refused issue was told so once; a new issue shows the restarted watcher knows the workflow.
    await rig.restart();
    const next = await rig.fx.human.createIssue({ title: "Next", body: "b", markers: ["trigger"] });
    rig.clock.advanceMinutes(1);
    await rig.poll();
    expect(rig.store.lastRunForIssue("p1", next)?.workflow).toBe("late");
  });
});

describe("nothing re-reads or reads through git (vibe-arg-18 criteria 4 and D1)", () => {
  it("[settings-at-start] only watch at start (core/create-core.ts) and validate on request (cli/validate.ts) load settings, so nothing re-reads them on a poll", () => {
    const readers = sources()
      .filter((f) =>
        /\b(loadUserSettings|readProjectSettings|loadLibrary)\(/.test(readFileSync(f, "utf8")),
      )
      .map(rel)
      .filter(
        (f) =>
          ![
            "config/user-settings.ts",
            "config/project-settings-reader.ts",
            "config/library.ts",
          ].includes(f),
      );
    // Only watch's start-up (core/create-core.ts) and the one-shot `validate` command read settings.
    // No run or poll module does, so nothing re-reads them while the watcher runs.
    expect(readers).toContain("core/create-core.ts");
    expect(readers.filter((f) => !f.startsWith("cli/")).sort()).toEqual(["core/create-core.ts"]);
    expect(readers.filter((f) => f.startsWith("cli/")).sort()).toEqual(["cli/validate.ts"]);
  });

  it("[settings-at-start] no message or locator names the repository settings file, which is read only once by project add", () => {
    const mentions = sources()
      .filter((f) => readFileSync(f, "utf8").includes(".argonyx/settings.yaml"))
      .map(rel);
    expect(mentions).toEqual(["config/project-settings-file.ts"]);
  });

  it("[settings-at-start] no module under src reads files out of a git tree except the Git implementation", () => {
    const offenders = sources()
      .filter((f) => !rel(f).startsWith("git/"))
      .filter((f) => /\.(showBlob|lsTree)\(/.test(readFileSync(f, "utf8")))
      .map(rel);
    expect(offenders).toEqual([]);
  });
});

it("[settings-at-start] a poll does not touch a definition file in the config folder", async () => {
  const rig = await makeWatchRig();
  const file = join(rig.projectDir, "agents", "worker", "agent.md");
  const before = readFileSync(file, "utf8");
  await rig.poll();
  expect(readFileSync(file, "utf8")).toBe(before);
});
