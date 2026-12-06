import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join, normalize, resolve } from "node:path";
import type { Command } from "commander";
import { nodeExec } from "../config/exec.js";
import { detectStack, renderSuggestion } from "../config/gate-templates.js";
import { DEFAULT_PROJECT_SETTINGS } from "../config/project-settings.js";
import { readProjectSettings } from "../config/project-settings-reader.js";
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
import { childLogger } from "../logger.js";
import { configRepoPath, dataDir, dbPath, type PathEnv, pathsFile } from "../paths.js";
import type { ExecFn } from "../providers/registry.js";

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
  exec?: ExecFn;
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

async function git(exec: ExecFn, cwd: string, args: string[]): Promise<string | undefined> {
  const r = await exec("git", args, { cwd });
  return r.code === 0 ? r.stdout.trim() : undefined;
}

async function addExcludeEntry(exec: ExecFn, root: string): Promise<boolean> {
  const rel = await git(exec, root, ["rev-parse", "--git-path", "info/exclude"]);
  if (rel === undefined) throw new Error("cannot locate the git exclude file");
  // `--git-path` prints forward slashes on Windows; normalize before use.
  const file = resolve(root, normalize(rel));
  let text = "";
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (text.split(/\r?\n/).some((line) => line.trim() === EXCLUDE_ENTRY)) return false;
  await mkdir(dirname(file), { recursive: true });
  await appendFile(file, `${text === "" || text.endsWith("\n") ? "" : "\n"}${EXCLUDE_ENTRY}\n`);
  return true;
}

async function projectAdd(target: string, options: AddOptions, deps: ProjectDeps): Promise<void> {
  const exec = deps.exec ?? nodeExec;
  const env = deps.pathEnv;
  const configRepo = configRepoPath(env);
  if (!existsSync(join(configRepo, "projects.yaml"))) {
    return fail(deps, `no config repo at ${configRepo}; run "argonyx init" first`);
  }
  const top = existsSync(target)
    ? await git(exec, resolve(target), ["rev-parse", "--show-toplevel"])
    : undefined;
  if (top === undefined) return fail(deps, `${resolve(target)} is not a git repository`);
  const root = resolve(normalize(top));

  const paths = await readPathsFile(pathsFile(env));
  if (paths.errors.length > 0) return fail(deps, paths.errors.join("; "));
  const known = Object.entries(paths.projects).find(([, p]) => resolve(p.path) === root);
  if (known) {
    deps.write(`${root} is already registered as project ${known[0]}; nothing changed.`);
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
      const remote = await git(exec, root, ["remote", "get-url", "origin"]);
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
  const settingsRead = await readProjectSettings({ repoPath: root, exec });
  if (!settingsRead.ok) {
    deps.write(`warning: project settings not used (${settingsRead.errors.join("; ")})`);
  }
  const settings = settingsRead.ok ? settingsRead.settings : DEFAULT_PROJECT_SETTINGS;
  const resolved = resolveProjectProviders(
    record,
    settings,
    { path: root },
    {
      dataDir: dataDir(env),
      logger: childLogger({ project_id: record.project_id }),
      exec,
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

  const excluded = await addExcludeEntry(exec, root);
  const written = [
    `${join(configRepo, "projects.yaml")} (project record)`,
    `${pathsFile(env)} (path)`,
  ];
  if (excluded) written.push(`${EXCLUDE_ENTRY} added to the git exclude file`);
  const settingsFile = join(root, ".argonyx", "settings.yaml");
  const stack = detectStack(root);
  if (stack !== undefined && !existsSync(settingsFile)) {
    await mkdir(dirname(settingsFile), { recursive: true });
    await writeFile(settingsFile, renderSuggestion(stack), { flag: "wx" });
    written.push(`${settingsFile} (suggested setup and gates for ${stack})`);
  }
  deps.write(`Registered ${name} as project ${record.project_id} (alias ${alias}).`);
  for (const line of written) deps.write(`  wrote ${line}`);
  deps.write("Nothing is committed. Review the files and commit them yourself.");
  if (stack !== undefined) {
    deps.write("Until the gates are committed to the default branch, a run cannot pass QA.");
  }
}

async function projectList(options: { json?: boolean }, deps: ProjectDeps): Promise<void> {
  const env = deps.pathEnv;
  const configRepo = configRepoPath(env);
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
