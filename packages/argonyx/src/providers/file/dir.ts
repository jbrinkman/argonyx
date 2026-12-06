import { randomBytes } from "node:crypto";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import type { ProviderContext } from "../registry.js";
import type { PreflightResult } from "../types.js";

/** `ctx.localPath` when set, else `<dataDir>/issues/<project_id>`. Shared by the file source and the local host. */
export function resolveProviderDir(
  ctx: Pick<ProviderContext, "dataDir" | "projectId" | "repoPath" | "localPath">,
): string {
  return resolve(ctx.localPath ?? join(ctx.dataDir, "issues", ctx.projectId));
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
