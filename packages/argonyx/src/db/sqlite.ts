// The only module that imports node:sqlite. Everything else talks to `Db`.
import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite";

export type Param = SQLInputValue | undefined;
export type Params = Record<string, Param>;

export interface RunResult {
  changes: number;
  lastInsertRowid: number | bigint;
}

export interface Db {
  exec(sql: string): void;
  run(sql: string, params?: Params): RunResult;
  get<T>(sql: string, params?: Params): T | undefined;
  all<T>(sql: string, params?: Params): T[];
  /** Runs `fn` in one write transaction. Nested calls join the outer transaction. */
  transaction<T>(fn: () => T): T;
  /**
   * Runs `fn` in one deferred transaction, so every read sees the same snapshot (WAL). It takes no
   * write lock and works on a read-only connection. Nested calls join the outer transaction.
   */
  readTransaction<T>(fn: () => T): T;
  close(): void;
}

function bind(params: Params | undefined): Record<string, SQLInputValue> {
  const out: Record<string, SQLInputValue> = {};
  for (const [key, value] of Object.entries(params ?? {})) out[key] = value ?? null;
  return out;
}

export interface OpenOptions {
  readOnly?: boolean;
}

export function openDb(path: string, options: OpenOptions = {}): Db {
  const raw = new DatabaseSync(path, { readOnly: options.readOnly === true });
  const cache = new Map<string, StatementSync>();
  let depth = 0;

  const statement = (sql: string): StatementSync => {
    let stmt = cache.get(sql);
    if (!stmt) {
      stmt = raw.prepare(sql);
      cache.set(sql, stmt);
    }
    return stmt;
  };

  const inTransaction = <T>(begin: string, fn: () => T): T => {
    if (depth > 0) return fn();
    raw.exec(begin);
    depth++;
    try {
      const result = fn();
      raw.exec("COMMIT");
      return result;
    } catch (error) {
      raw.exec("ROLLBACK");
      throw error;
    } finally {
      depth--;
    }
  };

  return {
    exec: (sql) => raw.exec(sql),
    run: (sql, params) => {
      const r = statement(sql).run(bind(params));
      return { changes: Number(r.changes), lastInsertRowid: r.lastInsertRowid };
    },
    get: <T>(sql: string, params?: Params) => {
      const row = statement(sql).get(bind(params));
      return row === undefined ? undefined : ({ ...row } as T);
    },
    all: <T>(sql: string, params?: Params) =>
      statement(sql)
        .all(bind(params))
        .map((row) => ({ ...row }) as T),
    transaction: <T>(fn: () => T): T => inTransaction("BEGIN IMMEDIATE", fn),
    readTransaction: <T>(fn: () => T): T => inTransaction("BEGIN", fn),
    close: () => {
      if (raw.isOpen) raw.close();
    },
  };
}
