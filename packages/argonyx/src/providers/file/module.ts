import Type from "typebox";
import type { ProviderModule } from "../registry.js";
import { absolutePathSchema, resolveProviderDir } from "./dir.js";
import { FileIssueSource } from "./source.js";

export const fileConfigSchema = Type.Object(
  { path: Type.Optional(absolutePathSchema) },
  { additionalProperties: false },
);

export interface FileConfig {
  path?: string;
}

/** The `file` provider: Markdown issue files in a directory outside every repo and worktree. */
export const fileModule: ProviderModule<FileConfig> = {
  kind: "file",
  configSchema: fileConfigSchema,
  createIssueSource: (ctx, config) =>
    new FileIssueSource({
      dir: resolveProviderDir(ctx, config.path),
      repoPath: ctx.repoPath,
      logger: ctx.logger,
    }),
};
