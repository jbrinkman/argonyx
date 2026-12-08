import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import lockfile from "proper-lockfile";

export const WATCH_LOCK_FILE = "watch.lock";
/** A lock not refreshed for this long belongs to a dead process and is taken over. */
const STALE_MS = 10_000;

export type WatchLock = { ok: true; release(): Promise<void> } | { ok: false; message: string };

interface LockInfo {
  pid: number;
  started_at: string;
}

function defaultOnCompromised(error: Error): never {
  throw error;
}

/** One watcher per installation (spec 14, D12): a lock file in the data directory. */
export async function acquireWatchLock(
  dataDir: string,
  options: {
    now?: () => Date;
    staleMs?: number;
    /** How often the holder refreshes the lock. Default: half of `staleMs`. */
    updateMs?: number;
    pid?: number;
    /**
     * Called when the lock is lost while held (it could not be refreshed, or was removed).
     * proper-lockfile's default throws from a timer, which would skip every cleanup.
     */
    onCompromised?: (error: Error) => void;
  } = {},
): Promise<WatchLock> {
  const file = join(dataDir, WATCH_LOCK_FILE);
  await mkdir(dirname(file), { recursive: true });
  const existing = await readFile(file, "utf8").catch(() => undefined);
  if (existing === undefined) await writeFile(file, "{}\n", { flag: "a" });
  let release: () => Promise<void>;
  try {
    release = await lockfile.lock(file, {
      stale: options.staleMs ?? STALE_MS,
      ...(options.updateMs !== undefined ? { update: options.updateMs } : {}),
      realpath: false,
      retries: 0,
      onCompromised: options.onCompromised ?? defaultOnCompromised,
    });
  } catch (error) {
    if ((error as { code?: string }).code !== "ELOCKED") throw error;
    let holder = "another process";
    try {
      const info = JSON.parse((await readFile(file, "utf8")) || "{}") as Partial<LockInfo>;
      if (info.pid !== undefined)
        holder = `process ${info.pid} (started ${info.started_at ?? "unknown"})`;
    } catch {
      // The holder has not written its details yet.
    }
    return { ok: false, message: `argonyx watch is already running: ${holder} holds ${file}` };
  }
  const info: LockInfo = {
    pid: options.pid ?? process.pid,
    started_at: (options.now?.() ?? new Date()).toISOString(),
  };
  await writeFile(file, `${JSON.stringify(info)}\n`);
  return {
    ok: true,
    async release() {
      // A lock that was lost has nothing left to release.
      await release().catch(() => {});
    },
  };
}
