import { join } from "node:path";
import {
  type DefinitionSet,
  type DefinitionSource,
  EXPECTED_LIBRARY_SCHEMA_VERSION,
  FsSource,
  type LoadReport,
  loadDefinitions,
} from "../definitions/index.js";

/** The definitions one project uses, read once when the watcher starts (vibe-arg-18 D3). */
export interface LoadedLibrary {
  set: DefinitionSet;
  report: LoadReport;
}

/**
 * Loads the layers for one project: its overrides in `projects/<alias>/`, then the user library
 * in the config folder, then the built-ins. Everything is read from disk in the config folder;
 * nothing comes from the project repository or from git.
 */
export function loadLibrary(options: {
  configDir: string;
  alias: string;
  builtIn: DefinitionSource;
}): Promise<LoadedLibrary> {
  return loadDefinitions({
    project: new FsSource(join(options.configDir, "projects", options.alias)),
    user: new FsSource(options.configDir),
    builtIn: options.builtIn,
    expectedLibrarySchemaVersion: EXPECTED_LIBRARY_SCHEMA_VERSION,
  });
}
