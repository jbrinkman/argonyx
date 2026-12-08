/**
 * Keeps a project's `concurrency.per_project` override in step with its settings. The settings
 * are read again on every poll, so an override that a later commit removes must be removed here
 * too, or the old cap would apply until the watcher restarts.
 */
export function updateProjectCap(
  caps: Map<string, number>,
  projectId: string,
  cap: number | undefined,
): void {
  if (cap === undefined) caps.delete(projectId);
  else caps.set(projectId, cap);
}

/**
 * The cap the scheduler applies to a project: its own override, never above the user's
 * `concurrency.per_project` (a project may only lower it), and whose settings supplied it. The
 * scheduler also clamps against the global cap.
 */
export function resolveProjectCap(
  caps: ReadonlyMap<string, number>,
  projectId: string,
  userPerProject: number,
): { value: number; source: "user_settings" | "project_settings" } {
  const override = caps.get(projectId);
  if (override !== undefined && override < userPerProject) {
    return { value: override, source: "project_settings" };
  }
  return { value: userPerProject, source: "user_settings" };
}
