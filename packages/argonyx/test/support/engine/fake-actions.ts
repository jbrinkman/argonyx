import type {
  ActionOutcome,
  ActionRegistry,
  CheckFn,
  CheckRegistry,
  EngineAction,
  StepHandler,
  StepHandlerRegistry,
} from "../../../src/engine/registries.js";
import type { RunContext } from "../../../src/engine/types.js";

export interface FakeActions extends ActionRegistry {
  /** Every call: the action name, its args, and whether it ran for `on_failure`. */
  calls: Array<{ name: string; args: Record<string, unknown>; failure?: unknown }>;
}

export function fakeActions(
  script: Record<string, ActionOutcome | ((ctx: RunContext) => ActionOutcome)>,
): FakeActions {
  const calls: FakeActions["calls"] = [];
  return {
    calls,
    resolve(name): EngineAction | undefined {
      const entry = script[name];
      if (!entry) return undefined;
      return {
        name,
        async run(ctx, _deps, args, info) {
          calls.push({ name, args, ...(info?.failure ? { failure: info.failure } : {}) });
          return typeof entry === "function" ? entry(ctx) : entry;
        },
      };
    },
  };
}

export function fakeChecks(script: Record<string, CheckFn>): CheckRegistry {
  return { resolve: (name) => script[name] };
}

export function fakeHandlers(
  script: Partial<Record<"plan" | "execute_plan", StepHandler>>,
): StepHandlerRegistry {
  return { resolve: (kind) => script[kind] };
}
