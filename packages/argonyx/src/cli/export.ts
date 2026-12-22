import { existsSync } from "node:fs";
import type { Command } from "commander";
import { openReadOnlyStore } from "../db/open.js";
import { redactDeep } from "../db/redact.js";
import { dbPath, type PathEnv } from "../paths.js";

export interface ExportDeps {
  write: (line: string) => void;
  pathEnv: PathEnv;
}

/** `argonyx export run <run-id>`: a read-only JSON dump of one run's records. */
export function registerExport(program: Command, deps: ExportDeps): void {
  const group = program.command("export").description("export audit records as JSON (read-only)");
  group
    .command("run")
    .argument("<run-id>", "the run to export")
    .option("--with-payloads", "include payload bodies (redacted) for referenced hashes")
    .option("--db <path>", "database file (default: the user data directory)")
    .description("print one run's records as JSON")
    .action((runId: string, options: { withPayloads?: boolean; db?: string }) => {
      const path = options.db ?? dbPath(deps.pathEnv);
      if (!existsSync(path)) {
        console.error(`no database at ${path}`);
        process.exitCode = 1;
        return;
      }
      const store = openReadOnlyStore(path);
      try {
        const exported = store.exportRun(runId, { withPayloads: options.withPayloads === true });
        if (!exported) {
          console.error(`run not found: ${runId}`);
          process.exitCode = 1;
          return;
        }
        deps.write(JSON.stringify(redactDeep(exported), null, 2));
      } finally {
        store.close();
      }
    });
}
