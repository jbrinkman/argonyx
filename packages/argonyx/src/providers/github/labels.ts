import { MARKERS, type Marker } from "../types.js";

export type LabelMap = Readonly<Record<Marker, string>>;

/** The default marker-to-label mapping. */
export const DEFAULT_LABELS: LabelMap = {
  trigger: "argonyx",
  running: "argonyx:running",
  "needs-human": "argonyx:needs-human",
  failed: "argonyx:failed",
  done: "argonyx:done",
};

export interface LabelStyle {
  color: string;
  description: string;
}

export const LABEL_STYLES: Readonly<Record<Marker, LabelStyle>> = {
  trigger: {
    color: "5319E7",
    description: "Managed by Argonyx: ask Argonyx to work on this issue",
  },
  running: { color: "FBCA04", description: "Managed by Argonyx: a run is in progress" },
  "needs-human": {
    color: "D93F0B",
    description: "Managed by Argonyx: the run is paused for a person",
  },
  failed: { color: "B60205", description: "Managed by Argonyx: the last run failed" },
  done: { color: "0E8A16", description: "Managed by Argonyx: the run delivered a pull request" },
};

/**
 * The first pair of markers that would share a label once `overrides` are applied over the
 * defaults, or `undefined`. GitHub label names are case-insensitive, so names compare lowercased.
 */
export function labelConflict(
  overrides: Partial<Record<Marker, string>> | undefined,
): string | undefined {
  const merged = { ...DEFAULT_LABELS, ...overrides };
  const seen = new Map<string, Marker>();
  for (const marker of MARKERS) {
    const name = merged[marker];
    const other = seen.get(name.toLowerCase());
    if (other !== undefined)
      return `github provider labels: "${marker}" and "${other}" both map to "${name}"`;
    seen.set(name.toLowerCase(), marker);
  }
  return undefined;
}

/**
 * Applies per-project overrides to the defaults. Two markers may not share a label name. Config
 * validation reports a clash as a typed error first, so a throw here is a programmer error.
 */
export function resolveLabels(overrides: Partial<Record<Marker, string>> | undefined): LabelMap {
  const conflict = labelConflict(overrides);
  if (conflict !== undefined) throw new Error(conflict);
  return { ...DEFAULT_LABELS, ...overrides };
}

/** The markers whose labels are present in `names`. */
export function markersOf(names: readonly string[], labels: LabelMap): Set<Marker> {
  const present = new Set(names);
  return new Set(MARKERS.filter((marker) => present.has(labels[marker])));
}

/** The names that are not marker labels. */
export function attributeLabels(names: readonly string[], labels: LabelMap): string[] {
  const managed = new Set<string>(MARKERS.map((marker) => labels[marker]));
  return names.filter((name) => !managed.has(name));
}

/** The marker a label name stands for, if any. */
export function markerForLabel(name: string, labels: LabelMap): Marker | undefined {
  return MARKERS.find((marker) => labels[marker] === name);
}
