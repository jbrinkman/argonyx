import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Command } from "commander";
import {
  EXPECTED_LIBRARY_SCHEMA_VERSION,
  FsSource,
  GitRefSource,
  type Issue,
  KNOWN_ACTIONS,
  KNOWN_CHECKS,
  KNOWN_GUARDS,
  KNOWN_TOOLS,
  loadDefinitions,
  validateDefinitions,
} from "../definitions/index.js";

export interface ValidateDeps {
  write: (line: string) => void;
  /** The built-in library directory. Default: `library/` inside this Argonyx package. */
  builtInDir?: string;
}

function shippedLibraryDir(): string {
  return fileURLToPath(new URL("../../library/", import.meta.url));
}

function format(kind: "error" | "warning", issue: Issue): string {
  return `${kind} ${issue.code} ${issue.locator}: ${issue.message}`;
}

/** `argonyx validate`: load and validate every definition, report all problems, exit 1 on any error. */
export function registerValidate(program: Command, deps: ValidateDeps): void {
  program
    .command("validate")
    .description("validate the project, user-library, and built-in definitions")
    .option(
      "--project-dir <path>",
      "the project whose .argonyx/ definitions to read (default: the current directory)",
    )
    .option(
      "--user-library <path>",
      "a git repository holding the user library, read from its committed HEAD",
    )
    .option("--json", "print the report as JSON")
    .action(async (options: { projectDir?: string; userLibrary?: string; json?: boolean }) => {
      const projectRoot = resolve(options.projectDir ?? process.cwd());
      const projectDefinitions = join(projectRoot, ".argonyx");
      const loaded = await loadDefinitions({
        ...(existsSync(projectDefinitions) ? { project: new FsSource(projectDefinitions) } : {}),
        ...(options.userLibrary
          ? { user: new GitRefSource({ repoPath: resolve(options.userLibrary), ref: "HEAD" }) }
          : {}),
        builtIn: new FsSource(deps.builtInDir ?? shippedLibraryDir()),
        expectedLibrarySchemaVersion: EXPECTED_LIBRARY_SCHEMA_VERSION,
      });
      const result = validateDefinitions(
        loaded.set,
        {
          knownTools: new Set(KNOWN_TOOLS),
          tiers: new Set(),
          knownActions: new Set(KNOWN_ACTIONS),
          knownGuards: new Set(KNOWN_GUARDS),
          knownChecks: new Set(KNOWN_CHECKS),
          stage: "load",
        },
        loaded.report,
      );
      if (options.json) {
        deps.write(JSON.stringify({ errors: result.errors, warnings: result.warnings }, null, 2));
      } else {
        for (const error of result.errors) deps.write(format("error", error));
        for (const warning of result.warnings) deps.write(format("warning", warning));
        deps.write(`${result.errors.length} error(s), ${result.warnings.length} warning(s)`);
      }
      if (result.errors.length > 0) process.exitCode = 1;
    });
}
