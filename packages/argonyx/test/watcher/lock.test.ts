import { mkdir, utimes } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { acquireWatchLock } from "../../src/watcher/lock.js";
import { makeTempDir, removeDir } from "../support/providers/file-support.js";

test("a second watcher exits with a message while the first holds the lock", async () => {
  const dir = await makeTempDir("argonyx-lock-");
  try {
    const first = await acquireWatchLock(dir, { pid: 4242 });
    expect(first.ok).toBe(true);
    const second = await acquireWatchLock(dir);
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.message).toContain("4242");
    if (first.ok) await first.release();
    const third = await acquireWatchLock(dir);
    expect(third.ok).toBe(true);
    if (third.ok) await third.release();
  } finally {
    await removeDir(dir);
  }
});

test("a stale lock from a dead process is taken over", async () => {
  const dir = await makeTempDir("argonyx-lock-");
  try {
    // A lock directory nobody has refreshed for an hour: its owner is gone.
    const stale = join(dir, "watch.lock.lock");
    await mkdir(stale, { recursive: true });
    const old = new Date(Date.now() - 3_600_000);
    await utimes(stale, old, old);
    const lock = await acquireWatchLock(dir);
    expect(lock.ok).toBe(true);
    if (lock.ok) await lock.release();
  } finally {
    await removeDir(dir);
  }
});
