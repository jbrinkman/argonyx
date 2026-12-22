import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { makeRig, waitFor } from "./rig.js";

/**
 * Every table the run writes, read back as plain values. The rig's database is closed by the
 * store's own cleanup; this opens a read-only handle to inspect the rows.
 */
function allRows(path: string): Array<{ table: string; row: Record<string, unknown> }> {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all() as Array<{ name: string }>;
    return tables.flatMap(({ name }) =>
      (db.prepare(`SELECT * FROM "${name}"`).all() as Record<string, unknown>[]).map((row) => ({
        table: name,
        row,
      })),
    );
  } finally {
    db.close();
  }
}

test("[host-path] after a run against a fake provider, no run, step or event row contains the repository path", async () => {
  const rig = await makeRig({ script: { worker: [{ ok: { status: "pass" } }] } });
  const result = await rig.manager.start(rig.project, await rig.admission());
  if (!result.ok) throw new Error(`start failed: ${result.reason} ${result.detail ?? ""}`);
  await waitFor(() => rig.settled.length > 0, "the run to settle");
  expect(rig.settled[0]?.outcome).toBe("success");

  const rows = allRows(rig.dbPath);
  // The run really wrote rows, so the scan below is not vacuous.
  expect(rows.filter((r) => r.table === "runs")).toHaveLength(1);
  expect(rows.filter((r) => r.table === "steps").length).toBeGreaterThan(0);
  expect(rows.filter((r) => r.table === "step_events").length).toBeGreaterThan(0);

  const leaks = rows.flatMap(({ table, row }) =>
    Object.entries(row)
      .filter(([, value]) => typeof value === "string" && value.includes(rig.repo))
      .map(([column]) => `${table}.${column}`),
  );
  expect(leaks).toEqual([]);
}, 30_000);
