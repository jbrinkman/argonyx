import type { PlanTask } from "./schemas.js";

/**
 * Tasks in dependency order. Each step picks, among the tasks whose dependencies are all placed,
 * the one that comes first in the plan, so the same plan always yields the same order. Tasks in
 * `completed` are skipped and count as satisfied. Unknown dependencies are ignored. Tasks left in
 * a cycle are appended in plan order so none is dropped; the plan rules reject both problems
 * before a plan is ever accepted.
 */
export function orderTasks(
  tasks: readonly PlanTask[],
  completed: ReadonlySet<string> = new Set(),
): PlanTask[] {
  const known = new Set(tasks.map((t) => t.id));
  const placed = new Set<string>();
  const out: PlanTask[] = [];
  const remaining = [...tasks];
  while (remaining.length > 0) {
    let index = remaining.findIndex((t) =>
      t.dependencies.every((d) => !known.has(d) || placed.has(d) || completed.has(d)),
    );
    if (index < 0) index = 0;
    const [task] = remaining.splice(index, 1) as [PlanTask];
    placed.add(task.id);
    if (!completed.has(task.id)) out.push(task);
  }
  return out;
}
