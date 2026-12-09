import { existsSync } from "node:fs";
import type { Command } from "commander";
import { readPathsFile, readProjectList } from "../config/registry.js";
import { openStore } from "../db/open.js";
import type { Store } from "../db/store.js";
import type { Git } from "../git/types.js";
import { dbPath, type PathEnv, pathsFile } from "../paths.js";
import { type PruneAction, pruneRuns } from "../runs/sweep.js";
import { requireConfigFolder } from "./config-folder.js";

export interface PruneDeps {
  write: (line: string) => void;
  pathEnv?: PathEnv;
  git: Git;
  openStore?: () => Store;
}

interface PruneOptions {
  project?: string;
  dryRun?: boolean;
  includeFailed?: boolean;
}

const LABEL: Record<PruneAction["action"], string> = {
  removed: "removed",
  would_remove: "would remove",
  kept: "kept",
};

function fail(deps: PruneDeps, message: string): void {
  deps.write(`error: ${message}`);
  process.exitCode = 1;
}

async function prune(options: PruneOptions, deps: PruneDeps): Promise<void> {
  const env = deps.pathEnv;
  const configDir = requireConfigFolder(deps);
  if (configDir === undefined) return;
  const { projects, errors } = await readProjectList(configDir);
  if (errors.length > 0) return fail(deps, errors.join("; "));
  const paths = await readPathsFile(pathsFile(env));
  if (paths.errors.length > 0) return fail(deps, paths.errors.join("; "));
  const chosen = projects.filter(
    (p) => options.project === undefined || p.project_id === options.project,
  );
  if (options.project !== undefined && chosen.length === 0) {
    return fail(deps, `no registered project with id ${options.project}`);
  }
  const targets = chosen.flatMap((p) => {
    const repoPath = paths.projects[p.project_id]?.path;
    return repoPath !== undefined && existsSync(repoPath)
      ? [{ projectId: p.project_id, repoPath }]
      : [];
  });
  const store = (deps.openStore ?? (() => openStore(dbPath(env))))();
  try {
    const actions = await pruneRuns({
      store,
      git: deps.git,
      projects: targets,
      dryRun: options.dryRun === true,
      includeFailed: options.includeFailed === true,
      now: () => new Date(),
    });
    if (actions.length === 0) deps.write("Nothing to prune.");
    for (const a of actions) deps.write(`${LABEL[a.action]}  ${a.path}  (run ${a.runId})`);
  } finally {
    store.close();
  }
}

/** `argonyx prune`: removes the worktrees of finished runs. */
export function registerPrune(program: Command, deps: PruneDeps): void {
  program
    .command("prune")
    .description("remove the worktrees of finished runs")
    .option("--project <id>", "only this project")
    .option("--dry-run", "list what would be removed without removing it")
    .option(
      "--include-failed",
      "also remove failed and cancelled runs' worktrees (otherwise only those older than 7 days)",
    )
    .action((options: PruneOptions) => prune(options, deps));
}
