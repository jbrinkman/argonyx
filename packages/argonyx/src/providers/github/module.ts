import Type from "typebox";
import type { ProviderModule } from "../registry.js";
import { MARKERS } from "../types.js";
import { GithubCodeHost } from "./host.js";
import { GithubIssueSource } from "./source.js";

/**
 * A GitHub owner or repository name, safe in an argument and a REST path: no leading "-" (it could
 * read as a flag) and not "." or ".." (path segments). A leading "." stays valid for `.github`.
 */
const NAME = "^(?!\\.{1,2}$)[A-Za-z0-9_.][A-Za-z0-9_.-]*$";
/** Non-empty, and not starting with "-" so it can never read as a flag. */
const LABEL = "^[^-\\s]";

export const githubConfigSchema = Type.Object(
  {
    owner: Type.String({ pattern: NAME }),
    repo: Type.String({ pattern: NAME }),
    labels: Type.Optional(
      Type.Object(
        Object.fromEntries(
          MARKERS.map((marker) => [marker, Type.Optional(Type.String({ pattern: LABEL }))]),
        ),
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);

export interface GithubConfig {
  owner: string;
  repo: string;
  labels?: Partial<Record<(typeof MARKERS)[number], string>>;
}

/** The `github` provider: an `IssueSource` and a `CodeHost` over the `gh` CLI only. */
export const githubModule: ProviderModule<GithubConfig> = {
  kind: "github",
  configSchema: githubConfigSchema,
  createIssueSource: (ctx, config) =>
    new GithubIssueSource({
      exec: ctx.exec,
      logger: ctx.logger,
      owner: config.owner,
      repo: config.repo,
      labels: config.labels,
    }),
  createCodeHost: (ctx, config) =>
    new GithubCodeHost({
      exec: ctx.exec,
      logger: ctx.logger,
      owner: config.owner,
      repo: config.repo,
    }),
};
