import Type from "typebox";
import { absolutePathSchema, resolveProviderDir } from "../file/dir.js";
import type { ProviderModule } from "../registry.js";
import { LocalCodeHost } from "./host.js";

export const localConfigSchema = Type.Object(
  { path: Type.Optional(absolutePathSchema) },
  { additionalProperties: false },
);

export interface LocalConfig {
  path?: string;
}

/**
 * The `local` provider: a `CodeHost` whose review records live in the provider's own storage.
 * With no `path`, it uses the file issue source's `path` when the project's source is `file`.
 */
export const localModule: ProviderModule<LocalConfig> = {
  kind: "local",
  configSchema: localConfigSchema,
  createCodeHost: (ctx, config) => {
    const sourcePath =
      ctx.peer?.kind === "file" && typeof ctx.peer.config.path === "string"
        ? ctx.peer.config.path
        : undefined;
    return new LocalCodeHost({
      repoPath: ctx.repoPath,
      dir: resolveProviderDir(ctx, config.path ?? sourcePath),
      git: ctx.git,
    });
  },
};
