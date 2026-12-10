import type { ProjectEventKind, ProjectRow, ProjectStatus } from "../types.js";
import { type Ctx, jsonOpt } from "./shared.js";

export interface RegisterProjectInput {
  projectId: string;
  alias: string;
  name: string;
  /** A root commit of the repository, kept so a later `project add` can tell the same project from another. */
  rootCommit?: string;
}

/** What the database holds about an alias: the project and the root commit recorded at registration. */
export interface ProjectByAlias {
  project: ProjectRow;
  /** Undefined for a project registered before root commits were recorded. */
  rootCommit: string | undefined;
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

  /** The registered row, with `name` replaced by the latest `renamed` event's name. */
  function getProject(projectId: string): ProjectRow | undefined {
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
        recordProjectEvent(input.projectId, "registered", {
          alias: input.alias,
          name: input.name,
          ...(input.rootCommit === undefined ? {} : { root_commit: input.rootCommit }),
        });
        return { ok: true } as const;
      });
    },

    recordProjectEvent,

    /** The project that owns `alias`, with the root commit its `registered` event recorded. */
    projectByAlias(alias: string): ProjectByAlias | undefined {
      const row = db.get<{ project_id: string }>(
        "SELECT project_id FROM projects WHERE alias = :alias",
        {
          alias,
        },
      );
      const project = row && getProject(row.project_id);
      if (!project) return undefined;
      const registered = db.get<{ detail: string | null }>(
        "SELECT detail FROM project_events WHERE project_id = :projectId AND kind = 'registered' ORDER BY rowid ASC LIMIT 1",
        { projectId: project.project_id },
      );
      // The redactor runs over the JSON text, so a detail can be unreadable (a name such as
      // `password: a"b`). Treat that as no recorded root commit: the operator confirms instead.
      let recorded: unknown;
      try {
        recorded = registered?.detail
          ? (JSON.parse(registered.detail) as { root_commit?: unknown }).root_commit
          : undefined;
      } catch {
        recorded = undefined;
      }
      return { project, rootCommit: typeof recorded === "string" ? recorded : undefined };
    },

    getProject,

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
