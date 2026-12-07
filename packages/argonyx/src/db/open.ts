import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { dbPath } from "../paths.js";
import { type Db, openDb } from "./sqlite.js";
import { createReadOnlyStore, createStore, type ReadOnlyStore, type Store } from "./store.js";

const MIGRATIONS_DIR = fileURLToPath(new URL("./migrations/", import.meta.url));

/** Database location; the logic lives in `paths`. */
export function defaultDbPath(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string {
  return dbPath({ env, platform, home });
}

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export function loadMigrations(dir: string = MIGRATIONS_DIR): Migration[] {
  const found = readdirSync(dir)
    .map((file) => /^(\d{4})-(.+)\.sql$/.exec(file))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => ({
      version: Number(m[1]),
      name: m[2] ?? "",
      sql: readFileSync(join(dir, m[0]), "utf8"),
    }))
    .sort((a, b) => a.version - b.version);
  found.forEach((m, i) => {
    if (m.version !== i + 1) throw new Error(`migration numbering has a gap before ${m.version}`);
  });
  return found;
}

function userVersion(db: Db): number {
  return db.get<{ user_version: number }>("PRAGMA user_version")?.user_version ?? 0;
}

/** Applies pending migrations in order, each in its own transaction. Returns the final version. */
export function migrate(db: Db, migrations: Migration[] = loadMigrations()): number {
  const latest = migrations.length;
  if (userVersion(db) > latest) {
    throw new Error(
      `database schema version ${userVersion(db)} is newer than this Argonyx (${latest})`,
    );
  }
  for (const migration of migrations) {
    db.transaction(() => {
      // Re-read inside the write lock: another process may have migrated first.
      if (userVersion(db) >= migration.version) return;
      db.exec(migration.sql);
      db.exec(`PRAGMA user_version = ${migration.version}`);
    });
  }
  return userVersion(db);
}

export interface OpenStoreOptions {
  /** `false` skips the disk sync on each commit. For temporary test stores only. */
  durable?: boolean;
}

/** The per-connection settings of the read-write store; `synchronous` is not persisted. */
export function applyStorePragmas(db: Db, options: OpenStoreOptions = {}): void {
  db.exec("PRAGMA journal_mode = WAL");
  // The sync per commit is slow on Windows runners and a test store is deleted after the test.
  if (options.durable === false) db.exec("PRAGMA synchronous = OFF");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("PRAGMA busy_timeout = 5000");
}

/** Opens (creating if needed) the global store and brings it to the latest schema. */
export function openStore(path: string = defaultDbPath(), options: OpenStoreOptions = {}): Store {
  mkdirSync(dirname(path), { recursive: true });
  const db = openDb(path);
  try {
    applyStorePragmas(db, options);
    migrate(db);
  } catch (error) {
    db.close();
    throw error;
  }
  return createStore(db);
}

/** A second, read-only connection for readers such as `export`. Applies no migrations. */
export function openReadOnlyStore(path: string = defaultDbPath()): ReadOnlyStore {
  const db = openDb(path, { readOnly: true });
  db.exec("PRAGMA busy_timeout = 5000");
  return createReadOnlyStore(db);
}
