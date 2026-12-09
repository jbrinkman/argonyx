import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { basename, join, normalize, resolve } from "node:path";
import type { Command } from "commander";
import { parse as parseYaml } from "yaml";
import { nodeExec } from "../config/exec.js";
import { configFolderInsideRepo, configInsideRepoMessage } from "../config/placement.js";
import { DEFAULT_PROJECT_SETTINGS, parseProjectSettings } from "../config/project-settings.js";
import {
  planProjectSettingsFile,
  type SettingsFilePlan,
  writeProjectSettingsFile,
} from "../config/project-settings-file.js";
import { resolveProjectProviders } from "../config/providers.js";
import {
  appendProjectRecord,
  type ProjectRecord,
  readPathsFile,
  readProjectList,
  writeProjectPaths,
} from "../config/registry.js";
import { openStore } from "../db/open.js";
import type { Store } from "../db/store.js";
import { ensureExcluded } from "../git/exclude.js";
import type { Git } from "../git/types.js";
import { childLogger } from "../logger.js";
import { dataDir, dbPath, type PathEnv, pathsFile } from "../paths.js";
import type { ExecFn } from "../providers/registry.js";
import { requireConfigFolder } from "./config-folder.js";

const ALIAS = /^[a-z][a-z0-9]{1,7}$/;
const EXCLUDE_ENTRY = ".argonyx/worktrees/";

export function isValidAlias(alias: string): boolean {
  return ALIAS.test(alias);
}

/** First three lowercase alphanumerics of the name, extended and then suffixed with digits until unique. */
export function proposeAlias(name: string, taken: ReadonlySet<string>): string {
  let letters = name.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!/^[a-z]/.test(letters)) letters = `p${letters}`;
  if (letters.length < 2) letters = `${letters}x`;
  for (let length = 3; length <= Math.min(8, letters.length); length++) {
    const candidate = letters.slice(0, length);
    if (!taken.has(candidate)) return candidate;
  }
  const stem = letters.slice(0, 3);
  for (let n = 2; ; n++) {
    const candidate = `${stem.slice(0, 8 - String(n).length)}${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** `owner/repo` from an HTTPS, SSH, or `ssh://` remote URL. */
export function parseRemote(url: string): { owner: string; repo: string } | undefined {
  const match = /[/:]([^/:\s]+)\/([^/:\s]+?)(?:\.git)?\/?$/.exec(url.trim());
  return match?.[1] && match[2] ? { owner: match[1], repo: match[2] } : undefined;
}

export interface ProjectDeps {
  write: (line: string) => void;
  pathEnv?: PathEnv;
  /** For `gh`; git goes through `git`. */
  exec?: ExecFn;
  git: Git;
  /** Opens the global store; tests pass a temporary one. */
  openStore?: () => Store;
}

interface AddOptions {
  name?: string;
  alias?: string;
  provider?: string;
  owner?: string;
  repo?: string;
}

function fail(deps: ProjectDeps, message: string): void {
  deps.write(`error: ${message}`);
  process.exitCode = 1;
}

async function projectAdd(target: string, options: AddOptions, deps: ProjectDeps): Promise<void> {
  const { git } = deps;
  const env = deps.pathEnv;
  const configRepo = requireConfigFolder(deps);
  if (configRepo === undefined) return;
  if (!existsSync(join(configRepo, "projects.yaml"))) {
    return fail(deps, `no config folder at ${configRepo}; run "argonyx init" first`);
  }
  const top = existsSync(target) ? await git.topLevel(resolve(target)) : undefined;
  if (top === undefined) return fail(deps, `${resolve(target)} is not a git repository`);
  const root = resolve(normalize(top));

  // The folder holding settings and gates must not be inside the repository being registered.
  if (configFolderInsideRepo(configRepo, [root]) !== undefined) {
    return fail(deps, configInsideRepoMessage(configRepo, root));
  }
  const paths = await readPathsFile(pathsFile(env));
  if (paths.errors.length > 0) return fail(deps, paths.errors.join("; "));
  const known = Object.entries(paths.projects).find(([, p]) => resolve(p.path) === root);
  if (known) {
    deps.write(`${root} is already registered as project ${known[0]}; nothing changed.`);
    const { projects: listed } = await readProjectList(configRepo);
    const alias = listed.find((p) => p.project_id === known[0])?.alias;
    if (alias !== undefined) {
      const plan = await planProjectSettingsFile({ configDir: configRepo, alias, repoRoot: root });
      if (await writeProjectSettingsFile(plan)) {
        for (const line of describeSettingsFile(plan)) deps.write(line);
      }
    }
    return;
  }

  const provider = options.provider ?? "github";
  if (provider !== "github" && provider !== "file") {
    return fail(deps, `unknown provider "${provider}" (use github or file)`);
  }
  let issueSource: ProjectRecord["issue_source"];
  let codeHost: ProjectRecord["code_host"];
  if (provider === "file") {
    issueSource = { kind: "file" };
    codeHost = { kind: "local" };
  } else {
    let slug =
      options.owner && options.repo ? { owner: options.owner, repo: options.repo } : undefined;
    if (!slug) {
      const remote = await git.remoteUrl(root, "origin");
      slug = remote === undefined ? undefined : parseRemote(remote);
    }
    if (!slug) {
      return fail(
        deps,
        "cannot work out owner/repo from the origin remote; pass --owner and --repo",
      );
    }
    issueSource = { kind: "github", ...slug };
    codeHost = { kind: "github", ...slug };
  }

  const { projects: existing, errors: listErrors } = await readProjectList(configRepo);
  if (listErrors.length > 0) return fail(deps, listErrors.join("; "));
  const taken = new Set(existing.map((p) => p.alias));
  const name = options.name ?? basename(root);
  let alias: string;
  if (options.alias !== undefined) {
    if (!isValidAlias(options.alias)) {
      return fail(
        deps,
        `alias "${options.alias}" is invalid: use 2 to 8 lowercase letters or digits, starting with a letter`,
      );
    }
    if (taken.has(options.alias))
      return fail(deps, `alias "${options.alias}" is already used by another project`);
    alias = options.alias;
  } else {
    alias = proposeAlias(name, taken);
  }

  const record: ProjectRecord = {
    project_id: randomUUID(),
    name,
    alias,
    issue_source: issueSource,
    code_host: codeHost,
  };
  const settingsPlan = await planProjectSettingsFile({
    configDir: configRepo,
    alias,
    repoRoot: root,
  });
  let settings = DEFAULT_PROJECT_SETTINGS;
  if (settingsPlan.kind !== "none") {
    try {
      const parsed = parseProjectSettings(parseYaml(settingsPlan.text));
      if (parsed.errors.length === 0) settings = parsed.settings;
      else deps.write(`warning: project settings not used (${parsed.errors.join("; ")})`);
    } catch (error) {
      deps.write(`warning: project settings not used (${(error as Error).message.split("\n")[0]})`);
    }
  }
  const resolved = resolveProjectProviders(
    record,
    settings,
    { path: root },
    {
      dataDir: dataDir(env),
      logger: childLogger({ project_id: record.project_id }),
      exec: deps.exec ?? nodeExec,
      git,
    },
  );
  if (!resolved.ok) return fail(deps, resolved.errors.join("; "));
  for (const [role, instance] of [
    ["issue source", resolved.value.issueSource],
    ["code host", resolved.value.codeHost],
  ] as const) {
    let result: { ok: boolean; reason?: string };
    try {
      result = await instance.preflight();
    } catch (error) {
      result = { ok: false, reason: error instanceof Error ? error.message : "preflight failed" };
    }
    if (!result.ok) {
      return fail(
        deps,
        `${role} (${instance.kind}) preflight failed: ${result.reason ?? "no reason given"}. Nothing was registered.`,
      );
    }
  }

  const store = (deps.openStore ?? (() => openStore(dbPath(env))))();
  try {
    if (
      store.getProject(record.project_id) ||
      existing.some((p) => p.project_id === record.project_id)
    ) {
      return fail(deps, "project id collision; try again");
    }
    // The database checks both the id and the alias, so it goes first: an expected failure
    // there must leave no file written.
    const registered = store.registerProject({ projectId: record.project_id, alias, name });
    if (!registered.ok) {
      return fail(
        deps,
        registered.reason === "alias_taken"
          ? `alias "${alias}" is already registered in the database; pass --alias`
          : "project already registered in the database",
      );
    }
    await appendProjectRecord(configRepo, record);
    await writeProjectPaths(pathsFile(env), record.project_id, { path: root });
  } finally {
    store.close();
  }

  await mkdir(join(configRepo, "projects"), { recursive: true });
  const wroteSettings = await writeProjectSettingsFile(settingsPlan);
  const excluded = await ensureExcluded(git, root, EXCLUDE_ENTRY);
  const written = [
    `${join(configRepo, "projects.yaml")} (project record)`,
    `${pathsFile(env)} (path)`,
  ];
  if (excluded) written.push(`${EXCLUDE_ENTRY} added to the git exclude file`);
  deps.write(`Registered ${name} as project ${record.project_id} (alias ${alias}).`);
  for (const line of written) deps.write(`  wrote ${line}`);
  if (wroteSettings) for (const line of describeSettingsFile(settingsPlan)) deps.write(line);
  deps.write(
    "Argonyx reads settings when the watcher starts: restart the watcher after editing them.",
  );
}

/**
 * The commands in an imported settings file. They come from repository text and run as trusted
 * operator config from now on, so the operator sees them at the moment they cross the boundary.
 */
function importedCommands(text: string, path: string): string[] {
  let settings: ReturnType<typeof parseProjectSettings> | undefined;
  try {
    settings = parseProjectSettings(parseYaml(text));
  } catch {
    settings = undefined;
  }
  if (settings === undefined || settings.errors.length > 0) {
    return [`  warning: ${path} could not list its commands; review it before running a watcher`];
  }
  const { setup, gates } = settings.settings;
  const lines = [
    ...setup.map((e) => `    setup ${e.name}: ${e.run}`),
    ...gates.after_each_task.map((g) => `    gate after_each_task ${g.name}: ${g.run}`),
    ...gates.final.map((g) => `    gate final ${g.name}: ${g.run}`),
  ];
  if (lines.length === 0) return [];
  return ["  These imported commands will run as trusted config:", ...lines];
}

function describeSettingsFile(plan: SettingsFilePlan): string[] {
  if (plan.kind === "import") {
    return [
      `  wrote ${plan.path} (copied from ${plan.from})`,
      "  The repository file is no longer read and may be deleted.",
      ...importedCommands(plan.text, plan.path),
    ];
  }
  if (plan.kind === "suggest") {
    return [`  wrote ${plan.path} (suggested setup and gates for ${plan.stack})`];
  }
  return [];
}

async function projectList(options: { json?: boolean }, deps: ProjectDeps): Promise<void> {
  const env = deps.pathEnv;
  const configRepo = requireConfigFolder(deps);
  if (configRepo === undefined) return;
  const { projects, errors } = await readProjectList(configRepo);
  if (errors.length > 0) return fail(deps, errors.join("; "));
  const paths = await readPathsFile(pathsFile(env));
  if (paths.errors.length > 0) return fail(deps, paths.errors.join("; "));
  const store = (deps.openStore ?? (() => openStore(dbPath(env))))();
  try {
    const rows = projects.map((p) => {
      const path = paths.projects[p.project_id]?.path ?? "";
      let status = "ok";
      if (store.projectStatus(p.project_id) === "unavailable") {
        const reason = store.projectUnavailableReason(p.project_id);
        status = reason ? `unavailable: ${reason}` : "unavailable";
      } else if (path === "" || !existsSync(path)) {
        status = "missing";
      }
      return {
        project_id: p.project_id,
        alias: p.alias,
        name: p.name,
        path,
        providers: `${p.issue_source.kind}/${p.code_host.kind}`,
        status,
      };
    });
    if (options.json) {
      deps.write(JSON.stringify(rows, null, 2));
      return;
    }
    if (rows.length === 0) {
      deps.write("No projects registered. Add one with: argonyx project add <path>");
      return;
    }
    const cols = ["project_id", "alias", "name", "path", "providers", "status"] as const;
    const width = (c: (typeof cols)[number]) => Math.max(c.length, ...rows.map((r) => r[c].length));
    const line = (cells: string[]) =>
      cells
        .map((c, i) => c.padEnd(width(cols[i] as (typeof cols)[number])))
        .join("  ")
        .trimEnd();
    deps.write(line([...cols]));
    for (const r of rows) deps.write(line(cols.map((c) => r[c])));
  } finally {
    store.close();
  }
}

export function registerProject(program: Command, deps: ProjectDeps): void {
  const project = program.command("project").description("manage registered projects");
  project
    .command("add")
    .description("register a git repository as a project")
    .argument("<path>", "the repository")
    .option("--name <name>", "project name (default: the directory name)")
    .option(
      "--alias <alias>",
      "short alias: 2 to 8 lowercase letters or digits, starting with a letter",
    )
    .option("--provider <kind>", "github (default) or file")
    .option("--owner <owner>", "GitHub owner (default: from the origin remote)")
    .option("--repo <repo>", "GitHub repository (default: from the origin remote)")
    .action((target: string, options: AddOptions) => projectAdd(target, options, deps));
  project
    .command("list")
    .description("list registered projects")
    .option("--json", "print JSON")
    .action((options: { json?: boolean }) => projectList(options, deps));
}
