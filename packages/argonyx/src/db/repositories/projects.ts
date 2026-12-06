import type { ProjectEventKind, ProjectRow, ProjectStatus } from "../types.js";
import { type Ctx, jsonOpt } from "./shared.js";

export interface RegisterProjectInput {
  projectId: string;
  alias: string;
  name: string;
}

export type RegisterProjectResult =
  | { ok: true }
  | { ok: false; reason: "project_exists" | "alias_taken" };

export function projectsRepo(ctx: Ctx) {
  const { db } = ctx;

  function recordProjectEvent(projectId: string, kind: ProjectEventKind, detail?: unknown): void {
    db.run(
      "INSERT INTO project_events (project_id, kind, detail) VALUES (:projectId, :kind, :detail)",
      {
        projectId,
        kind,
        detail: jsonOpt(ctx, detail),
      },
    );
  }

  return {
    registerProject(input: RegisterProjectInput): RegisterProjectResult {
      return db.transaction(() => {
        if (db.get("SELECT 1 FROM projects WHERE project_id = :id", { id: input.projectId })) {
          return { ok: false, reason: "project_exists" } as const;
        }
        if (db.get("SELECT 1 FROM projects WHERE alias = :alias", { alias: input.alias })) {
          return { ok: false, reason: "alias_taken" } as const;
        }
        db.run(
          "INSERT INTO projects (project_id, alias, name, created_at) VALUES (:projectId, :alias, :name, :now)",
          {
            projectId: input.projectId,
            alias: input.alias,
            name: ctx.redact(input.name),
            now: ctx.now(),
          },
        );
        recordProjectEvent(input.projectId, "registered", { alias: input.alias, name: input.name });
        return { ok: true } as const;
      });
    },

    recordProjectEvent,

    /** The registered row, with `name` replaced by the latest `renamed` event's name. */
    getProject(projectId: string): ProjectRow | undefined {
      const row = db.get<ProjectRow>(
        "SELECT project_id, alias, name, created_at FROM projects WHERE project_id = :projectId",
        {
          projectId,
        },
      );
      if (!row) return undefined;
      const renamed = db.get<{ detail: string | null }>(
        "SELECT detail FROM project_events WHERE project_id = :projectId AND kind = 'renamed' ORDER BY rowid DESC LIMIT 1",
        { projectId },
      );
      if (renamed?.detail) {
        const name = (JSON.parse(renamed.detail) as { name?: unknown }).name;
        if (typeof name === "string") row.name = name;
      }
      return row;
    },

    /** The `reason` of the latest `unavailable` event, when the project is currently unavailable. */
    projectUnavailableReason(projectId: string): string | undefined {
      const latest = db.get<{ kind: ProjectEventKind; detail: string | null }>(
        `SELECT kind, detail FROM project_events
         WHERE project_id = :projectId AND kind IN ('registered','available','unavailable','removed')
         ORDER BY rowid DESC LIMIT 1`,
        { projectId },
      );
      if (latest?.kind !== "unavailable" || !latest.detail) return undefined;
      const reason = (JSON.parse(latest.detail) as { reason?: unknown }).reason;
      return typeof reason === "string" ? reason : undefined;
    },

    /** Derived from the latest availability event; undefined for an unknown project. */
    projectStatus(projectId: string): ProjectStatus | undefined {
      const latest = db.get<{ kind: ProjectEventKind }>(
        `SELECT kind FROM project_events
         WHERE project_id = :projectId AND kind IN ('registered','available','unavailable','removed')
         ORDER BY rowid DESC LIMIT 1`,
        { projectId },
      );
      if (!latest) return undefined;
      return latest.kind === "unavailable" || latest.kind === "removed" ? latest.kind : "available";
    },
  };
}
