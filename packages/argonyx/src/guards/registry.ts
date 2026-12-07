import type { Guard, GuardEntry, GuardRegistry } from "../engine/guards.js";
import { nodeGit } from "../git/node-git.js";
import type { Git } from "../git/types.js";
import {
  commandGuard,
  gateListGuard,
  gatesRunGuard,
  gatesVerifyGuard,
  isGateListName,
} from "./gate-guards.js";
import { noBinariesGuard } from "./no-binaries.js";
import { schemaGuard } from "./schema.js";
import { scopeGuard } from "./scope.js";

export interface GuardRegistryOptions {
  git?: Git;
  /** Guards other specs add by name (spec 11 adds `issue_body`). */
  extra?: Readonly<Record<string, Guard>>;
}

/** Resolves the MVP guard names and command objects; anything else is `undefined`. */
export function createGuardRegistry(options: GuardRegistryOptions = {}): GuardRegistry {
  const git = options.git ?? nodeGit();
  const extra = options.extra ?? {};
  return {
    resolve(entry: GuardEntry): Guard | undefined {
      if (typeof entry !== "string") return commandGuard(entry.command, git);
      switch (entry) {
        case "schema":
          return schemaGuard;
        case "scope":
          return scopeGuard();
        case "no_binaries":
          return noBinariesGuard();
        case "gates.after_each_task":
          return gateListGuard("after_each_task", git);
        case "gates.final":
          return gateListGuard("final", git);
      }
      for (const [prefix, make] of [
        ["gates_run:", (l: Parameters<typeof gatesRunGuard>[0]) => gatesRunGuard(l, git)],
        ["gates_verify:", gatesVerifyGuard],
      ] as const) {
        if (entry.startsWith(prefix)) {
          const list = entry.slice(prefix.length);
          return isGateListName(list) ? make(list) : undefined;
        }
      }
      return Object.hasOwn(extra, entry) ? extra[entry] : undefined;
    },
  };
}
