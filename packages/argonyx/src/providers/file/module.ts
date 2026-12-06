import Type from "typebox";
import type { ProviderModule } from "../registry.js";
import { resolveProviderDir } from "./dir.js";
import { FileIssueSource } from "./source.js";

export const fileConfigSchema = Type.Object({}, { additionalProperties: false });

/** The `file` provider: Markdown issue files in a directory outside every repo and worktree. */
export const fileModule: ProviderModule<Record<string, never>> = {
  kind: "file",
  configSchema: fileConfigSchema,
  createIssueSource: (ctx) =>
    new FileIssueSource({
      dir: resolveProviderDir(ctx),
      repoPath: ctx.repoPath,
      logger: ctx.logger,
    }),
};
