/**
 * A small structural validator for settings files. Unknown keys become warnings (spec 08 D8),
 * wrong types become errors, and the cleaned value keeps only known keys.
 */
export type Shape =
  | { t: "int"; min?: number }
  | { t: "str" }
  | { t: "bool" }
  | { t: "strlist" }
  | { t: "any" }
  | { t: "obj"; keys: Record<string, Shape> }
  | { t: "map"; value: Shape }
  | { t: "list"; item: Shape };

export interface ShapeReport {
  errors: string[];
  warnings: string[];
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const OMIT = Symbol("omit");

function walk(raw: unknown, shape: Shape, at: string, report: ShapeReport): unknown {
  const where = at === "" ? "settings" : at;
  switch (shape.t) {
    case "any":
      return raw;
    case "str":
      if (typeof raw === "string") return raw;
      report.errors.push(`${where}: must be a string`);
      return OMIT;
    case "bool":
      if (typeof raw === "boolean") return raw;
      report.errors.push(`${where}: must be a boolean`);
      return OMIT;
    case "int":
      if (typeof raw === "number" && Number.isInteger(raw)) {
        if (shape.min !== undefined && raw < shape.min) {
          report.errors.push(`${where}: must be an integer of at least ${shape.min}`);
          return OMIT;
        }
        return raw;
      }
      report.errors.push(
        `${where}: must be an integer${shape.min === undefined ? "" : ` of at least ${shape.min}`}`,
      );
      return OMIT;
    case "strlist":
      if (Array.isArray(raw) && raw.every((v) => typeof v === "string")) return [...raw];
      report.errors.push(`${where}: must be a list of strings`);
      return OMIT;
    case "list": {
      if (!Array.isArray(raw)) {
        report.errors.push(`${where}: must be a list`);
        return OMIT;
      }
      const out: unknown[] = [];
      raw.forEach((item, i) => {
        const v = walk(item, shape.item, `${at}[${i}]`, report);
        if (v !== OMIT) out.push(v);
      });
      return out;
    }
    case "map": {
      if (!isRecord(raw)) {
        report.errors.push(`${where}: must be a mapping`);
        return OMIT;
      }
      const out: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(raw)) {
        const v = walk(value, shape.value, at === "" ? key : `${at}.${key}`, report);
        if (v !== OMIT) out[key] = v;
      }
      return out;
    }
    case "obj": {
      if (!isRecord(raw)) {
        report.errors.push(`${where}: must be a mapping`);
        return OMIT;
      }
      const out: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(raw)) {
        const child = Object.hasOwn(shape.keys, key) ? shape.keys[key] : undefined;
        const path = at === "" ? key : `${at}.${key}`;
        if (!child) {
          report.warnings.push(`${path}: unknown key`);
          continue;
        }
        const v = walk(value, child, path, report);
        if (v !== OMIT) out[key] = v;
      }
      return out;
    }
  }
}

/** Returns the cleaned value (known keys only, wrongly typed values dropped) and records problems. */
export function checkShape(
  raw: unknown,
  shape: Shape,
  report: ShapeReport,
): Record<string, unknown> {
  const value = walk(raw, shape, "", report);
  return value === OMIT ? {} : (value as Record<string, unknown>);
}

/** Deep-merges plain mappings; arrays and scalars in `over` replace those in `base`. */
export function deepMerge<T>(base: T, over: unknown): T {
  if (!isRecord(base) || !isRecord(over)) return (over === undefined ? base : over) as T;
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(over)) {
    out[key] = key in base ? deepMerge((base as Record<string, unknown>)[key], value) : value;
  }
  return out as T;
}
