import Type from "typebox";
import { resolveProviderDir } from "../file/dir.js";
import type { ProviderModule } from "../registry.js";
import { LocalCodeHost } from "./host.js";

export const localConfigSchema = Type.Object({}, { additionalProperties: false });

/** The `local` provider: a `CodeHost` whose review records live in the provider's own storage. */
export const localModule: ProviderModule<Record<string, never>> = {
  kind: "local",
  configSchema: localConfigSchema,
  createCodeHost: (ctx) =>
    new LocalCodeHost({
      repoPath: ctx.repoPath,
      dir: resolveProviderDir(ctx),
      exec: ctx.exec,
      logger: ctx.logger,
    }),
};
