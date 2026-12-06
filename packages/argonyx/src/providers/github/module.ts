import Type, { type TObject } from "typebox";
import type { ProviderModule } from "../registry.js";
import { MARKERS } from "../types.js";
import { GithubCodeHost } from "./host.js";
import { labelConflict } from "./labels.js";
import { GithubIssueSource } from "./source.js";

/**
 * A GitHub owner or repository name, safe in an argument and a REST path: no leading "-" (it could
 * read as a flag) and not "." or ".." (path segments). A leading "." stays valid for `.github`.
 */
const NAME = "^(?!\\.{1,2}$)[A-Za-z0-9_.][A-Za-z0-9_.-]*$";
/** Non-empty, no leading "-" or space (it could read as a flag), and no "," (`gh` splits on it). */
const LABEL = "^[^-\\s,][^,]*$";

const configObject = Type.Object(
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

/** The object schema plus the cross-field check that no two markers share a label. */
export const githubConfigSchema = Type.Refine(
  configObject,
  (config) => labelConflict(config.labels) === undefined,
  (config) => labelConflict(config.labels) ?? "labels clash",
);

export interface GithubConfig {
  owner: string;
  repo: string;
  labels?: Partial<Record<(typeof MARKERS)[number], string>>;
}

/** The `github` provider: an `IssueSource` and a `CodeHost` over the `gh` CLI only. */
export const githubModule: ProviderModule<GithubConfig> = {
  kind: "github",
  // A refined object schema is still an object schema; typebox's `TRefine` intersection type
  // does not unify with `TObject`'s `required` tuple, so the contract type is applied here.
  configSchema: githubConfigSchema as unknown as TObject,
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
