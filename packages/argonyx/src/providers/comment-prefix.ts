/**
 * The prefix on the first line of every comment Argonyx posts through an `IssueSource`, so a reader
 * can tell that the logged-in user did not write it. Providers add it in `postComment`, the one
 * place every comment passes through, so no comment builder can forget it.
 */
export const AI_PREFIX = "[AI] ";

/**
 * Adds `AI_PREFIX` to the start of the body (its first line). A body that already starts with the
 * prefix is returned unchanged, so it is never prefixed twice. Nothing else in the body changes,
 * including the `argonyx-run:` and `argonyx-admission:` trailer lines.
 */
export function withAiPrefix(body: string): string {
  return body.startsWith(AI_PREFIX) ? body : `${AI_PREFIX}${body}`;
}
