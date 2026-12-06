import type { Logger } from "../../logger.js";
import { isProviderError, ProviderError } from "../errors.js";
import type { ExecFn, ExecResult } from "../registry.js";
import type { PreflightResult } from "../types.js";
import { ghError } from "./errors.js";

export const DEFAULT_GH_TIMEOUT_MS = 60_000;
/** Large enough for a 100-comment GraphQL page, which can exceed Node's 1 MiB default. */
export const GH_MAX_BUFFER = 16 * 1024 * 1024;

export interface GhContext {
  exec: ExecFn;
  logger: Logger;
}

export interface RunGhOptions {
  stdin?: string;
  timeoutMs?: number;
}

function inheritedEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined) env[name] = value;
  }
  return env;
}

/**
 * The subcommand for logs: the first word and, for `api graphql` or `issue edit`, the second.
 * Paths, numbers, flags, and every later argument are left out.
 */
export function subcommandOf(args: readonly string[]): string {
  const [first, second] = args;
  if (first === undefined) return "";
  if (
    second === undefined ||
    second.startsWith("-") ||
    second.includes("/") ||
    /^\d+$/.test(second)
  )
    return first;
  return `${first} ${second}`;
}

/**
 * Runs `gh` through the injected `ExecFn` with an argument array and no shell. The inherited
 * environment passes through unchanged; this module never reads or logs token variables.
 * A missing binary becomes `ProviderError("unavailable")`.
 */
export async function runGh(
  ctx: GhContext,
  args: readonly string[],
  options: RunGhOptions = {},
): Promise<ExecResult> {
  const subcommand = subcommandOf(args);
  let result: ExecResult;
  try {
    result = await ctx.exec("gh", args, {
      ...(options.stdin === undefined ? {} : { input: options.stdin }),
      timeoutMs: options.timeoutMs ?? DEFAULT_GH_TIMEOUT_MS,
      maxBuffer: GH_MAX_BUFFER,
      env: { ...inheritedEnv(), GH_PROMPT_DISABLED: "1", NO_COLOR: "1" },
    });
  } catch (error) {
    if ((error as { code?: unknown }).code === "ENOENT") {
      throw new ProviderError("unavailable", "gh is not installed or not on PATH");
    }
    ctx.logger.debug({ subcommand, code: null }, "gh call did not complete");
    throw new ProviderError("transient", `gh ${subcommand} did not complete`);
  }
  ctx.logger.debug({ subcommand, code: result.code }, "gh call");
  return result;
}

const WRITE_PERMISSIONS = new Set(["WRITE", "MAINTAIN", "ADMIN"]);

/**
 * Checks that the active `gh` account can reach and write to the repository. Never throws: a
 * classified failure becomes a secret-free reason.
 */
export async function preflightRepo(
  ctx: GhContext,
  owner: string,
  repo: string,
): Promise<PreflightResult> {
  const args = [
    "repo",
    "view",
    `${owner}/${repo}`,
    "--json",
    "name,defaultBranchRef,viewerPermission",
  ];
  try {
    const result = await runGh(ctx, args);
    if (result.code !== 0) {
      throw ghError("preflight", { code: result.code, stderr: result.stderr, args });
    }
    let permission: unknown;
    try {
      permission = (JSON.parse(result.stdout) as { viewerPermission?: unknown }).viewerPermission;
    } catch {
      return { ok: false, reason: "gh returned an unexpected response for the repository" };
    }
    if (typeof permission === "string" && WRITE_PERMISSIONS.has(permission)) return { ok: true };
    return { ok: false, reason: `the active gh account cannot write to ${owner}/${repo}` };
  } catch (error) {
    if (isProviderError(error)) return { ok: false, reason: error.message };
    throw error;
  }
}
