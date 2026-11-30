import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { defaultDbPath, loadMigrations, migrate, openStore } from "../../src/db/open.js";
import { openDb } from "../../src/db/sqlite.js";
import { tempDir, tempStore } from "./helpers.js";

describe("openStore", () => {
  it("creates the DB at the latest user_version, in WAL mode", () => {
    const { store, path } = tempStore();
    store.close();
    const raw = new DatabaseSync(path);
    expect(raw.prepare("PRAGMA user_version").get()).toEqual({
      user_version: loadMigrations().length,
    });
    expect(raw.prepare("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
    raw.close();
  });

  it("applies no migration twice on reopen", () => {
    const path = join(tempDir(), "nested", "a.db");
    openStore(path).close();
    const db = openDb(path);
    const before = db.get<{ c: number }>("SELECT COUNT(*) c FROM sqlite_master")?.c;
    expect(migrate(db)).toBe(loadMigrations().length);
    expect(db.get<{ c: number }>("SELECT COUNT(*) c FROM sqlite_master")?.c).toBe(before);
    db.close();
    openStore(path).close();
  });

  it("refuses a database newer than this build", () => {
    const path = join(tempDir(), "new.db");
    const raw = new DatabaseSync(path);
    raw.exec("PRAGMA user_version = 999");
    raw.close();
    expect(() => openStore(path)).toThrow(/newer/);
  });

  it("rolls back a failing migration and keeps the version", () => {
    const db = openDb(join(tempDir(), "m.db"));
    const migrations = [
      { version: 1, name: "ok", sql: "CREATE TABLE a (x TEXT) STRICT;" },
      { version: 2, name: "bad", sql: "CREATE TABLE b (x TEXT) STRICT; SELECT nope FROM missing;" },
    ];
    expect(() => migrate(db, migrations)).toThrow();
    expect(db.get<{ user_version: number }>("PRAGMA user_version")?.user_version).toBe(1);
    expect(db.get("SELECT 1 FROM sqlite_master WHERE name = 'b'")).toBeUndefined();
    db.close();
  });

  it("picks the platform data directory", () => {
    expect(defaultDbPath({ XDG_DATA_HOME: "/x" }, "linux", "/h")).toBe("/x/argonyx/argonyx.db");
    expect(defaultDbPath({}, "darwin", "/h")).toBe("/h/.local/share/argonyx/argonyx.db");
    expect(defaultDbPath({ LOCALAPPDATA: "C:\\L" }, "win32", "C:\\h")).toBe(
      "C:\\L\\argonyx\\argonyx.db",
    );
    expect(defaultDbPath({}, "win32", "C:\\h")).toBe("C:\\h\\AppData\\Local\\argonyx\\argonyx.db");
  });
});
