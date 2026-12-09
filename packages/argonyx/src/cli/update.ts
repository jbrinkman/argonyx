import { existsSync } from "node:fs";
import type { Command } from "commander";
import {
  applyLibraryPlan,
  DEFINITION_KINDS,
  type DefinitionReport,
  planLibrary,
  type Resolution,
} from "../config/library-sync.js";
import { type DefinitionKind, FsSource } from "../definitions/sources.js";
import { dataDir, type PathEnv } from "../paths.js";
import { acquireWatchLock } from "../watcher/lock.js";
import { requireConfigFolder, shippedLibraryDir } from "./config-folder.js";
import { packageVersion } from "./version.js";

export interface UpdateDeps {
  write: (line: string) => void;
  pathEnv?: PathEnv;
  builtInDir?: string;
  now?: () => Date;
}

function fail(deps: UpdateDeps, message: string): void {
  deps.write(`error: ${message}`);
  process.exitCode = 1;
}

function describeReport(r: DefinitionReport): string[] {
  const lines = [`${`${r.kind}/${r.name}`.padEnd(28)}${r.state}`];
  if (r.differing.length > 0) lines.push(`    files that differ: ${r.differing.join(", ")}`);
  return lines;
}

function parseTarget(text: string): { kind: DefinitionKind; name: string } | undefined {
  const slash = text.indexOf("/");
  const kind = text.slice(0, slash);
  const name = text.slice(slash + 1);
  return slash > 0 && name !== "" && (DEFINITION_KINDS as readonly string[]).includes(kind)
    ? { kind: kind as DefinitionKind, name }
    : undefined;
}

async function load(deps: UpdateDeps) {
  const configDir = requireConfigFolder(deps);
  if (configDir === undefined) return undefined;
  if (!existsSync(configDir)) {
    fail(deps, `no config folder at ${configDir}; run "argonyx init" first`);
    return undefined;
  }
  const planned = await planLibrary({
    configDir,
    builtIn: new FsSource(deps.builtInDir ?? shippedLibraryDir()),
  });
  if (!planned.ok) {
    fail(deps, planned.errors.join("; "));
    return undefined;
  }
  for (const w of planned.plan.lockWarnings) deps.write(`warning: ${w}`);
  return { configDir, plan: planned.plan };
}

async function list(options: { json?: boolean }, deps: UpdateDeps): Promise<void> {
  const loaded = await load(deps);
  if (!loaded) return;
  const pending = loaded.plan.reports.filter((r) => r.state !== "current");
  if (options.json) {
    deps.write(JSON.stringify(pending, null, 2));
    return;
  }
  if (pending.length === 0) return deps.write("Every definition is up to date.");
  for (const r of pending) for (const line of describeReport(r)) deps.write(line);
}

async function update(
  target: string | undefined,
  options: { takeUpstream?: boolean; keepMine?: boolean },
  deps: UpdateDeps,
): Promise<void> {
  const configDir = requireConfigFolder(deps);
  if (configDir === undefined) return;
  // A running watcher holds this lock; holding it ourselves also keeps one from starting.
  const lock = await acquireWatchLock(dataDir(deps.pathEnv));
  if (!lock.ok) {
    return fail(deps, `${lock.message}. Stop it first, then run update again.`);
  }
  try {
    const only = target === undefined ? undefined : parseTarget(target);
    if (target !== undefined && only === undefined) {
      return fail(deps, `"${target}" is not <kind>/<name> (kind is agent, skill or workflow)`);
    }
    if (options.takeUpstream && options.keepMine) {
      return fail(deps, "choose one of --take-upstream and --keep-mine");
    }
    const resolution: Resolution | undefined = options.takeUpstream
      ? "take-upstream"
      : options.keepMine
        ? "keep-mine"
        : undefined;
    if (resolution !== undefined && only === undefined) {
      return fail(
        deps,
        `--${resolution} needs a definition: argonyx update <kind>/<name> --${resolution}`,
      );
    }
    const loaded = await load(deps);
    if (!loaded) return;
    const { plan } = loaded;
    if (only) {
      const report = plan.reports.find((r) => r.kind === only.kind && r.name === only.name);
      if (!report)
        return fail(deps, `no definition ${target} in the config folder or the built-ins`);
      if (resolution !== undefined && report.state !== "conflict") {
        return fail(deps, `${target} is ${report.state}, not a conflict; nothing changed`);
      }
    }
    // Conflicts are reported before anything is written.
    if (resolution === undefined) {
      for (const r of plan.reports) {
        if (r.state !== "conflict") continue;
        if (only && (only.kind !== r.kind || only.name !== r.name)) continue;
        for (const line of describeReport(r)) deps.write(line);
      }
    }
    const done = await applyLibraryPlan({
      configDir: loaded.configDir,
      plan,
      version: packageVersion(),
      now: deps.now ?? (() => new Date()),
      ...(only ? { only } : {}),
      ...(resolution ? { resolution } : {}),
    });
    for (const a of done) deps.write(`${a.action} ${a.kind}/${a.name}`);
    if (done.length === 0) deps.write("Nothing to update.");
  } finally {
    await lock.release();
  }
}

export function registerUpdate(program: Command, deps: UpdateDeps): void {
  const cmd = program
    .command("update")
    .description(
      "bring built-in definition changes into the config folder without overwriting edits",
    )
    .argument("[definition]", "limit the action to one definition, as <kind>/<name>")
    .option(
      "--take-upstream",
      "replace a conflicting copy with the built-in (the old copy is kept in .backup)",
    )
    .option("--keep-mine", "keep a conflicting copy and treat the current built-in as its new base")
    .action((target: string | undefined, options: { takeUpstream?: boolean; keepMine?: boolean }) =>
      update(target, options, deps),
    );
  cmd
    .command("list")
    .description("show every definition that is not current; changes nothing")
    .option("--json", "print JSON")
    .action((options: { json?: boolean }) => list(options, deps));
}
