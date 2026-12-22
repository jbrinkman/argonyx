import type { Machine } from "../core/machine.js";
import type { Guard, GuardEntry, GuardRegistry } from "../engine/guards.js";
import type { Git } from "../git/types.js";
import {
  commandGuard,
  gateListGuard,
  gatesRunGuard,
  gatesVerifyGuard,
  isGateListName,
} from "./gate-guards.js";
import { noBinariesGuard } from "./no-binaries.js";
import { pauseOnReplanGuard } from "./pause-on-replan.js";
import { prChangesGuard } from "./pr-changes.js";
import { schemaGuard } from "./schema.js";
import { scopeGuard } from "./scope.js";

export interface GuardRegistryOptions {
  git: Git;
  /** The environment and process runner gate commands run with. */
  machine: Machine;
  /** Guards other specs add by name (spec 11 adds `issue_body`). */
  extra?: Readonly<Record<string, Guard>>;
}

/** Resolves the MVP guard names and command objects; anything else is `undefined`. */
export function createGuardRegistry(options: GuardRegistryOptions): GuardRegistry {
  const { git } = options;
  const { machine } = options;
  const extra = options.extra ?? {};
  return {
    resolve(entry: GuardEntry): Guard | undefined {
      if (typeof entry !== "string") return commandGuard(entry.command, git, machine);
      switch (entry) {
        case "schema":
          return schemaGuard;
        case "scope":
          return scopeGuard();
        case "no_binaries":
          return noBinariesGuard();
        case "pr_changes":
          return prChangesGuard(git);
        case "gates.after_each_task":
          return gateListGuard("after_each_task", git, machine);
        case "gates.final":
          return gateListGuard("final", git, machine);
      }
      for (const [prefix, make] of [
        ["gates_run:", (l: Parameters<typeof gatesRunGuard>[0]) => gatesRunGuard(l, git, machine)],
        ["gates_verify:", gatesVerifyGuard],
      ] as const) {
        if (entry.startsWith(prefix)) {
          const list = entry.slice(prefix.length);
          return isGateListName(list) ? make(list) : undefined;
        }
      }
      const pause = "pause_on_replan:";
      if (entry.startsWith(pause) && entry.length > pause.length) {
        return pauseOnReplanGuard(entry.slice(pause.length));
      }
      return Object.hasOwn(extra, entry) ? extra[entry] : undefined;
    },
  };
}
