import { fileURLToPath } from "node:url";
import {
  type DefinitionSet,
  EXPECTED_LIBRARY_SCHEMA_VERSION,
  FsSource,
  KNOWN_ACTIONS,
  KNOWN_CHECKS,
  KNOWN_GUARDS,
  KNOWN_TOOLS,
  loadDefinitions,
  validateDefinitions,
} from "../../src/definitions/index.js";

export const LIBRARY_DIR = fileURLToPath(new URL("../../library/", import.meta.url));

export const AGENT_NAMES = [
  "architect",
  "builder",
  "delivery-title",
  "documenter",
  "intake",
  "validator",
];

export async function loadLibrary() {
  return loadDefinitions({
    builtIn: new FsSource(LIBRARY_DIR),
    expectedLibrarySchemaVersion: EXPECTED_LIBRARY_SCHEMA_VERSION,
  });
}

/** Validates a set with the real name sets and a profile that maps `reasoning` and `build`. */
export function validateWithRealNames(
  loaded: Awaited<ReturnType<typeof loadLibrary>>,
  set: DefinitionSet = loaded.set,
) {
  return validateDefinitions(
    set,
    {
      knownTools: new Set(KNOWN_TOOLS),
      tiers: new Set(["reasoning", "build"]),
      knownActions: new Set(KNOWN_ACTIONS),
      knownGuards: new Set(KNOWN_GUARDS),
      knownChecks: new Set(KNOWN_CHECKS),
      stage: "run",
    },
    loaded.report,
  );
}
