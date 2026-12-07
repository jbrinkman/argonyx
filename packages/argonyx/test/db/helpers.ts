import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import { openStore } from "../../src/db/open.js";
import type { Store } from "../../src/db/store.js";

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()?.();
});

export function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "argonyx-db-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export function tempStore(): { store: Store; path: string } {
  const path = join(tempDir(), "argonyx.db");
  const store = openStore(path, { durable: false });
  cleanups.push(() => store.close());
  return { store, path };
}

/** A store with one project and one running run on issue "1". */
export function seeded(issueRef = "1") {
  const { store, path } = tempStore();
  store.registerProject({ projectId: "p1", alias: "arg", name: "Argonyx" });
  const created = store.createRun({
    projectId: "p1",
    issueProvider: "file",
    issueRef,
    workflow: "default",
  });
  if (!created.ok) throw new Error("seed failed");
  return { store, path, runId: created.runId };
}
