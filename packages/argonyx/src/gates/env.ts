/**
 * The child environment of a gate, setup command, or hook-running commit: the parent environment
 * unchanged, real HOME included, plus two non-interactive defaults when they are not already set.
 * There is no allowlist and no filtering (accepted risk, see docs/guards-and-gates.md). The parent
 * is required: this module never reads the process environment itself.
 */
export function gateEnv(
  parent: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(parent)) if (value !== undefined) env[key] = value;
  env.CI ??= "1";
  env.GIT_TERMINAL_PROMPT ??= "0";
  return env;
}
