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
import { appendProjectRecord, type ProjectRecord, readProjectList } from "../config/registry.js";
import { openStore } from "../db/open.js";
import type { Store } from "../db/store.js";
import { ensureExcluded } from "../git/exclude.js";
import type { Git } from "../git/types.js";
import type { Logger } from "../logger.js";
import { dataDir, dbPath, type PathEnv } from "../paths.js";
import type { ExecFn } from "../providers/registry.js";
import { requireConfigFolder } from "./config-folder.js";

const ALIAS = /^[a-z][a-z0-9]{1,7}$/;
const EXCLUDE_ENTRY = ".argonyx/worktrees/";

export function isValidAlias(alias: string): boolean {
  return ALIAS.test(alias);
}

/** `owner/repo` from an HTTPS, SSH, or `ssh://` remote URL. */
export function parseRemote(url: string): { owner: string; repo: string } | undefined {
  const match = /[/:]([^/:\s]+)\/([^/:\s]+?)(?:\.git)?\/?$/.exec(url.trim());
  return match?.[1] && match[2] ? { owner: match[1], repo: match[2] } : undefined;
}

export interface ProjectDeps {
  write: (line: string) => void;
  pathEnv: PathEnv;
  /** For `gh`; git goes through `git`. */
  exec?: ExecFn;
  git: Git;
  logger: Logger;
  /** Opens the global store; tests pass a temporary one. */
  openStore?: () => Store;
  /** Asks a yes/no question. Absent means no answer is possible, so the answer is no. */
  confirm?: (question: string) => Promise<boolean>;
}

interface AddOptions {
  name?: string;
  alias?: string;
  provider?: string;
  owner?: string;
  repo?: string;
  reuse?: boolean;
}

export const ALIAS_HELP =
  "The alias is the project's short name. It names projects/<alias>/ in the config folder, the run branches, the spec files, and the --project selector of validate. Use 2 to 8 lowercase letters or digits, starting with a letter.";

function fail(deps: ProjectDeps, message: string): void {
  deps.write(`error: ${message}`);
  process.exitCode = 1;
}

type Identity =
  { ok: true; projectId: string; reuse: boolean; name?: string } | { ok: false; error: string };

/**
 * Whether `alias` is a new project or one the database already knows. The recorded root commit is
 * the evidence that a repository is the same project after a config move.
 */
async function decideIdentity(
  alias: string,
  rootCommits: readonly string[],
  shallow: boolean,
  options: AddOptions,
  deps: ProjectDeps,
): Promise<Identity> {
  const store = (deps.openStore ?? (() => openStore(dbPath(deps.pathEnv))))();
  let found: ReturnType<Store["projectByAlias"]>;
  try {
    found = store.projectByAlias(alias);
  } finally {
    store.close();
  }
  if (found === undefined) return { ok: true, projectId: randomUUID(), reuse: false };
  const { project, rootCommit } = found;
  const same = {
    ok: true,
    projectId: project.project_id,
    reuse: true,
    name: project.name,
  } as const;
  // A shallow checkout reports its oldest fetched commit as a root, so it can neither confirm nor
  // contradict the recorded one. Leave it to the operator, as with no recorded root commit.
  if (rootCommit !== undefined && !shallow) {
    if (rootCommits.includes(rootCommit)) return same;
    return {
      ok: false,
      error: `alias "${alias}" belongs to a different project in the database (${project.name}, ${project.project_id}): its root commit is not in this repository. Choose another alias.`,
    };
  }
  if (options.reuse) return same;
  const question = `Alias "${alias}" is already registered and ${shallow ? "this is a shallow checkout, so its root commit cannot be compared" : "has no recorded root commit"}: project_id ${project.project_id}, name ${project.name}, created ${project.created_at}. Is this repository that project?`;
  if (deps.confirm !== undefined && (await deps.confirm(question))) return same;
  return {
    ok: false,
    error: `alias "${alias}" is already registered (project_id ${project.project_id}, name ${project.name}, created ${project.created_at}) and cannot be matched to this repository. Pass --reuse to confirm it is the same project, or choose another alias. Nothing was written.`,
  };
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
  const { projects: existing, errors: listErrors } = await readProjectList(configRepo);
  if (listErrors.length > 0) return fail(deps, listErrors.join("; "));
  const known = existing.find((p) => resolve(p.path) === root);
  if (known) {
    deps.write(`${root} is already registered as project ${known.project_id}; nothing changed.`);
    const plan = await planProjectSettingsFile({
      configDir: configRepo,
      alias: known.alias,
      repoRoot: root,
    });
    if (await writeProjectSettingsFile(plan)) {
      for (const line of describeSettingsFile(plan)) deps.write(line);
    }
    return;
  }

  if (options.alias === undefined) {
    return fail(deps, `--alias is required. ${ALIAS_HELP}`);
  }
  const alias = options.alias;
  if (!isValidAlias(alias)) {
    return fail(
      deps,
      `alias "${alias}" is invalid: use 2 to 8 lowercase letters or digits, starting with a letter`,
    );
  }
  if (existing.some((p) => p.alias === alias)) {
    return fail(deps, `alias "${alias}" is already used by another project`);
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

  const shallow = await git.isShallow(root);
  const rootCommits = shallow ? [] : await git.rootCommits(root);
  const identity = await decideIdentity(alias, rootCommits, shallow, options, deps);
  if (!identity.ok) return fail(deps, identity.error);
  if (shallow) {
    deps.write(
      "note: this repository has shallow history, so no root commit is recorded and the project's identity is unconfirmed. Moving the config later will ask you to confirm the alias or pass --reuse.",
    );
  }
  const name = options.name ?? identity.name ?? basename(root);

  const record: ProjectRecord = {
    project_id: identity.projectId,
    name,
    alias,
    path: root,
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
  const resolved = resolveProjectProviders(record, settings, {
    dataDir: dataDir(env),
    logger: deps.logger.child({ project_id: record.project_id }),
    exec: deps.exec ?? nodeExec({ env: env.env }),
    git,
  });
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
    if (identity.reuse) {
      // The database already knows this project; a config move changes no row.
      if (!store.getProject(record.project_id)) return fail(deps, "project vanished; try again");
    } else {
      if (store.getProject(record.project_id)) return fail(deps, "project id collision; try again");
      // The database checks both the id and the alias, so it goes first: an expected failure
      // there must leave no file written.
      const registered = store.registerProject({
        projectId: record.project_id,
        alias,
        name,
        ...(rootCommits[0] === undefined ? {} : { rootCommit: rootCommits[0] }),
      });
      if (!registered.ok) {
        return fail(
          deps,
          registered.reason === "alias_taken"
            ? `alias "${alias}" is already registered in the database; try again`
            : "project already registered in the database",
        );
      }
    }
    await appendProjectRecord(configRepo, record);
  } finally {
    store.close();
  }

  await mkdir(join(configRepo, "projects"), { recursive: true });
  const wroteSettings = await writeProjectSettingsFile(settingsPlan);
  const excluded = await ensureExcluded(git, root, EXCLUDE_ENTRY);
  const written = [`${join(configRepo, "projects.yaml")} (project record, with the path)`];
  if (excluded) written.push(`${EXCLUDE_ENTRY} added to the git exclude file`);
  deps.write(
    identity.reuse
      ? `Registered ${name} again under its existing project ${record.project_id} (alias ${alias}); the database is unchanged.`
      : `Registered ${name} as project ${record.project_id} (alias ${alias}).`,
  );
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
  const store = (deps.openStore ?? (() => openStore(dbPath(env))))();
  try {
    const rows = projects.map((p) => {
      const path = p.path;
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
    .option("--alias <alias>", `required. ${ALIAS_HELP}`)
    .option(
      "--reuse",
      "confirm, without a prompt, that an alias already in the database with no recorded root commit is this project",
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
