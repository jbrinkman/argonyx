import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Command } from "commander";
import { missingTiers, resolveProfile } from "../config/profiles.js";
import { projectSettingsPath, readProjectSettings } from "../config/project-settings-reader.js";
import { readProjectList } from "../config/registry.js";
import { loadUserSettings, type UserSettings } from "../config/user-settings.js";
import {
  EXPECTED_LIBRARY_SCHEMA_VERSION,
  FsSource,
  type Issue,
  KNOWN_ACTIONS,
  KNOWN_CHECKS,
  KNOWN_GUARDS,
  KNOWN_TOOLS,
  loadDefinitions,
  validateDefinitions,
  type WorkflowRuleId,
  type WorkflowSeverity,
} from "../definitions/index.js";
import type { DefinitionSet } from "../definitions/resolve.js";
import type { PathEnv } from "../paths.js";
import { workflowIssues } from "../runs/engine-wiring.js";
import { requireConfigFolder, shippedLibraryDir } from "./config-folder.js";

export interface ValidateDeps {
  write: (line: string) => void;
  /** The built-in library directory. Default: `library/` inside this Argonyx package. */
  builtInDir?: string;
  /** Default the user library to the config folder, and read project overrides from it. */
  useConfigRepo?: boolean;
  pathEnv?: PathEnv;
}

function format(kind: "error" | "warning", issue: Issue): string {
  return `${kind} ${issue.code} ${issue.locator}: ${issue.message}`;
}

/** Reported once, in place of the per-agent `tiers_unchecked` warnings, when there is no config folder. */
const NO_CONFIG_NOTICE: Issue = {
  code: "tiers_not_checked",
  locator: "config folder",
  message: "tiers were not checked because there is no config folder, so no profile is active",
};

interface TierCheck {
  /** Present when a profile resolved: the tiers the agents use that it maps, and its name. */
  context?: { tiers: Set<string>; profile: string };
  errors: Issue[];
}

/**
 * The active profile (`ARGONYX_PROFILE`, else `active_profile`) and the tiers the agents use that it
 * maps. A profile that does not resolve is an error, and the agents' tiers are then not checked.
 */
function tierCheck(set: DefinitionSet, user: UserSettings, env: NodeJS.ProcessEnv): TierCheck {
  const resolved = resolveProfile(user, { env: env.ARGONYX_PROFILE });
  if (!resolved.ok) {
    const none =
      Object.keys(user.profiles).length === 0 ? "; no profiles are defined in settings.yaml" : "";
    return {
      errors: [
        { code: "unknown_profile", locator: "settings.yaml", message: `${resolved.error}${none}` },
      ],
    };
  }
  const used = [...set.agents.values()].flatMap((agent) =>
    agent.model === undefined && agent.tier !== undefined ? [agent.tier] : [],
  );
  const unmapped = new Set(missingTiers(resolved.profile, used));
  return {
    context: {
      profile: resolved.profile.name,
      tiers: new Set(used.filter((tier) => !unmapped.has(tier))),
    },
    errors: [],
  };
}

/**
 * Problems in `settings.yaml` and in each project's `projects/<alias>/settings.yaml`: the project
 * named by `--project`, else every registered project. The messages already name their file.
 */
async function settingsIssues(
  configDir: string,
  only: string | undefined,
): Promise<{
  errors: Issue[];
  warnings: Issue[];
  user: UserSettings;
  /** The `workflow_rules` of the project named by `--project`; empty otherwise. */
  workflowRules: Partial<Record<WorkflowRuleId, WorkflowSeverity>>;
}> {
  const errors: Issue[] = [];
  const warnings: Issue[] = [];
  const add = (file: string, found: { errors: string[]; warnings: string[] }): void => {
    for (const message of found.errors)
      errors.push({ code: "settings_invalid", locator: file, message });
    for (const message of found.warnings) {
      warnings.push({ code: "settings_warning", locator: file, message });
    }
  };
  const user = await loadUserSettings(configDir);
  add("settings.yaml", user);
  let aliases: string[];
  if (only !== undefined) aliases = [only];
  else {
    const list = await readProjectList(configDir);
    for (const message of list.errors) {
      errors.push({ code: "settings_invalid", locator: "projects.yaml", message });
    }
    aliases = list.projects.map((p) => p.alias);
  }
  let workflowRules: Partial<Record<WorkflowRuleId, WorkflowSeverity>> = {};
  for (const alias of aliases) {
    const file = projectSettingsPath(alias);
    const read = await readProjectSettings({ configDir, alias });
    add(file, read.ok ? { errors: [], warnings: read.warnings } : read);
    if (read.ok && alias === only) workflowRules = read.settings.workflow_rules;
  }
  return { errors, warnings, user: user.settings, workflowRules };
}

/** `argonyx validate`: load and validate every definition, report all problems, exit 1 on any error. */
export function registerValidate(program: Command, deps: ValidateDeps): void {
  program
    .command("validate")
    .description(
      "validate the settings, the project overrides, the user library, and the built-in definitions",
    )
    .option("--project <alias>", "the project whose overrides in the config folder to read")
    .option(
      "--user-library <path>",
      "a folder holding agents/, skills/ and workflows/ (default: the config folder)",
    )
    .option("--json", "print the report as JSON")
    .action(async (options: { project?: string; userLibrary?: string; json?: boolean }) => {
      let configDir: string | undefined;
      if (deps.useConfigRepo) {
        configDir = requireConfigFolder(deps);
        if (configDir === undefined) return;
      }
      const userDir = options.userLibrary ? resolve(options.userLibrary) : configDir;
      const projectDir =
        options.project !== undefined && configDir !== undefined
          ? join(configDir, "projects", options.project)
          : undefined;
      // A source the operator asked for by name must exist: skipping it would report a pass that
      // never read it. Only the implicit config folder may be absent.
      if (options.userLibrary !== undefined && userDir !== undefined && !existsSync(userDir)) {
        deps.write(`error: --user-library ${userDir} does not exist`);
        process.exitCode = 1;
        return;
      }
      if (options.project !== undefined && projectDir !== undefined && !existsSync(projectDir)) {
        deps.write(`error: no overrides for project "${options.project}" at ${projectDir}`);
        process.exitCode = 1;
        return;
      }
      let loaded: Awaited<ReturnType<typeof loadDefinitions>>;
      try {
        loaded = await loadDefinitions({
          ...(projectDir && existsSync(projectDir) ? { project: new FsSource(projectDir) } : {}),
          ...(userDir && existsSync(userDir) ? { user: new FsSource(userDir) } : {}),
          builtIn: new FsSource(deps.builtInDir ?? shippedLibraryDir()),
          expectedLibrarySchemaVersion: EXPECTED_LIBRARY_SCHEMA_VERSION,
        });
      } catch (error) {
        // Unexpected I/O (an unreadable file): one line, exit 1.
        const reason = (error instanceof Error ? error.message : String(error)).split("\n")[0];
        deps.write(`error: cannot read definitions: ${reason}`);
        process.exitCode = 1;
        return;
      }
      // Settings are part of what `validate` promises to check: the user file and each project's.
      const settings =
        configDir !== undefined && existsSync(configDir)
          ? await settingsIssues(configDir, options.project)
          : undefined;
      const tier = settings
        ? tierCheck(loaded.set, settings.user, deps.pathEnv?.env ?? process.env)
        : undefined;
      const result = validateDefinitions(
        loaded.set,
        {
          knownTools: new Set(KNOWN_TOOLS),
          tiers: tier?.context?.tiers ?? new Set(),
          ...(tier?.context ? { profile: tier.context.profile } : {}),
          knownActions: new Set(KNOWN_ACTIONS),
          knownGuards: new Set(KNOWN_GUARDS),
          knownChecks: new Set(KNOWN_CHECKS),
          stage: "load",
        },
        loaded.report,
      );
      // The validator's per-agent `tiers_unchecked` is replaced by the one notice below.
      const warnings = result.warnings.filter((w) => w.code !== "tiers_unchecked");
      if (settings === undefined) warnings.push(NO_CONFIG_NOTICE);
      // Workflow rules run with the project's severities, so a project can raise a finding to error.
      const rules = workflowIssues(loaded.set, settings?.workflowRules);
      warnings.push(...rules.warnings);
      const errors = [
        ...result.errors,
        ...rules.errors,
        ...(tier?.errors ?? []),
        ...(settings?.errors ?? []),
      ];
      warnings.push(...(settings?.warnings ?? []));
      if (options.json) {
        deps.write(JSON.stringify({ errors, warnings }, null, 2));
      } else {
        for (const error of errors) deps.write(format("error", error));
        for (const warning of warnings) deps.write(format("warning", warning));
        deps.write(`${errors.length} error(s), ${warnings.length} warning(s)`);
      }
      if (errors.length > 0) process.exitCode = 1;
    });
}
