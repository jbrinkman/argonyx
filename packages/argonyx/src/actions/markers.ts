import type { EngineAction } from "../engine/registries.js";
import { MARKERS, type Marker } from "../providers/types.js";
import { clearMarkerIntent, setMarkerIntent } from "../runs/projection.js";
import type { ActionEnv } from "./types.js";
import { failure } from "./types.js";

/**
 * `running` and `needs-human` toggle across pauses and resumes, so the manager gives each toggle
 * a new epoch; a workflow action writes with the same epoch the manager would, so the two are one
 * intent. Every other marker is written once per run (epoch 0).
 */
function epochFor(count: number, marker: Marker): number {
  return marker === "running" || marker === "needs-human" ? count : 0;
}

function markerAction(env: ActionEnv, verb: "set" | "clear"): EngineAction {
  return {
    name: verb === "set" ? "set_marker" : "clear_marker",
    async run(ctx, deps, args) {
      const marker = args.marker;
      if (typeof marker !== "string" || !MARKERS.includes(marker as Marker)) {
        return failure("invalid_marker", { marker });
      }
      const call = verb === "set" ? setMarkerIntent : clearMarkerIntent;
      await call({
        store: deps.store,
        runId: ctx.runId,
        source: env.source,
        issueKey: env.issueKey,
        marker: marker as Marker,
        epoch: epochFor(
          deps.store.countRunEvents(ctx.runId, ["paused", "resumed"]),
          marker as Marker,
        ),
      });
      return { ok: true, detail: { marker } };
    },
  };
}

export const setMarkerAction = (env: ActionEnv): EngineAction => markerAction(env, "set");
export const clearMarkerAction = (env: ActionEnv): EngineAction => markerAction(env, "clear");
