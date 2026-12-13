import { randomBytes } from "node:crypto";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import Type from "typebox";
import type { ProviderContext } from "../registry.js";
import type { PreflightResult } from "../types.js";

/**
 * An absolute directory by the platform's own rules (`isAbsolute`): `/...` off Windows, a drive
 * path or UNC path on Windows. A pattern cannot tell, and `C:/x` would resolve under the working
 * directory off Windows. A relative value fails with a message naming `path`.
 */
export const absolutePathSchema = Type.Refine(
  Type.String({ minLength: 1 }),
  (value) => isAbsolute(value),
  () => "must be an absolute path",
);

/** `path` when set, else `<dataDir>/issues/<project_id>`. Shared by the file source and the local host. */
export function resolveProviderDir(
  ctx: Pick<ProviderContext, "dataDir" | "projectId" | "repoPath">,
  path?: string,
): string {
  return resolve(path ?? join(ctx.dataDir, "issues", ctx.projectId));
}

export function isInside(parent: string, child: string): boolean {
  const rel = relative(resolve(parent), resolve(child));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** Creates the directory if needed and checks it is writable and outside the checkout. Never throws. */
export async function checkProviderDir(dir: string, repoPath?: string): Promise<PreflightResult> {
  if (repoPath !== undefined && isInside(repoPath, dir))
    return { ok: false, reason: `provider directory ${dir} is inside the registered checkout` };
  try {
    await mkdir(dir, { recursive: true });
    const probe = join(dir, `.probe-${randomBytes(4).toString("hex")}`);
    await writeFile(probe, "");
    await unlink(probe);
    return { ok: true };
  } catch (error) {
    const code = (error as { code?: string }).code ?? "error";
    return { ok: false, reason: `provider directory ${dir} is not usable (${code})` };
  }
}
