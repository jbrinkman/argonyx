import { randomBytes } from "node:crypto";
import { rename, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

const RETRYABLE = new Set(["EPERM", "EBUSY", "EACCES"]);
const ATTEMPTS = 6;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function errorCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : undefined;
}

/**
 * Writes a temporary file in the same directory and renames it over `path`, so a reader never
 * sees a partial file. On Windows a rename over a file another process has open can fail, so a
 * few short retries are made.
 */
export async function writeFileAtomic(path: string, content: string): Promise<void> {
  const tmp = join(dirname(path), `.${basename(path)}.${randomBytes(6).toString("hex")}.tmp`);
  try {
    await writeFile(tmp, content, "utf8");
    for (let attempt = 1; ; attempt++) {
      try {
        await rename(tmp, path);
        return;
      } catch (error) {
        const code = errorCode(error);
        if (attempt >= ATTEMPTS || code === undefined || !RETRYABLE.has(code)) throw error;
        await sleep(10 * attempt);
      }
    }
  } catch (error) {
    await unlink(tmp).catch(() => undefined);
    throw error;
  }
}
